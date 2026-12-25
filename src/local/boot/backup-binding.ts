// Binds the P16 Backup/Restore library (src/local/backup) to the UI's small BackupApi (src/local/device/backup-api.ts).
// Coordinator-owned adapter: closes over the profile database and its id. No network, no sync, no account linkage.
import type { BackupApi, BackupIssueKind, InspectionView, PlanView, RestoreMode as UiMode, RestoreResultView } from "../device";
import {
  BackupError,
  BACKUP_MAX_BYTES,
  BACKUP_WARN_BYTES,
  createBackup,
  estimateBackup,
  executeRestore,
  getRestoreState,
  inspectBackup,
  planRestore,
  recoverInterruptedRestore,
  RestoreFailedError,
  type BackupInspection,
  type RestoreMode,
  type RestorePlan,
  type TableCounts,
} from "../backup";
import { BACKUP_EXTENSION } from "../backup";
import type { LocalDb } from "../db";
import type { ProfileMode } from "../db";

const MODE: Record<UiMode, RestoreMode> = { empty: "empty-profile", merge: "merge", "import-new": "import-as-new", replace: "replace" };

function issueKind(code: string): BackupIssueKind {
  if (code === "format-too-new" || code === "schema-too-new") return "newer";
  if (code === "format-unsupported" || code === "unknown-table") return "unsupported";
  if (/missing|count|dangling|orphan/.test(code)) return "incomplete";
  if (/zip|crc|sha|truncat|manifest|corrupt|bad-|duplicate|unreadable|unsafe|encrypted|compressed/.test(code)) return "corrupt";
  return "unknown";
}

const sum = (tables: Record<string, TableCounts>, key: keyof TableCounts): number => Object.values(tables).reduce((n, t) => n + t[key], 0);

export function createBackupApi(db: LocalDb, profileId: string, mode: ProfileMode): BackupApi {
  return {
    supportedModes: ["empty", "merge", "import-new", "replace"],
    async estimate(options) {
      const e = await estimateBackup(db, { includeSyncedFiles: options?.includeSyncedFiles ?? true });
      const kinds = new Set(e.excluded.filter((x) => x.kind === "table").map((x) => (x.table === "drafts" ? "drafts" : "device-local")));
      return {
        counts: Object.entries(e.counts).map(([label, count]) => ({ label, count })),
        fileCount: e.blobCount,
        fileBytes: e.blobBytes,
        estimatedBytes: e.estimatedBytes,
        level: e.level,
        warnBytes: BACKUP_WARN_BYTES,
        maxBytes: BACKUP_MAX_BYTES,
        excluded: [
          ...[...kinds].map((kind) => ({ kind }) as { kind: "drafts" | "device-local" }),
          { kind: "secrets" as const },
          ...(e.blobsOmitted ? [{ kind: "synced-files" as const, count: e.blobsOmitted, bytes: e.blobBytesOmitted }] : []),
        ],
      };
    },
    async createBackup(options) {
      const created = await createBackup(db, { id: profileId, mode }, { includeSyncedFiles: options?.includeSyncedFiles ?? true });
      const { report, manifest } = created;
      const stamp = new Date(manifest.createdAt).toISOString().slice(0, 10);
      return {
        blob: created.blob,
        filename: `planexa-${stamp}${BACKUP_EXTENSION.startsWith(".") ? BACKUP_EXTENSION : `.${BACKUP_EXTENSION}`}`,
        summary: {
          counts: Object.entries(report.counts).filter(([, n]) => n > 0).map(([label, count]) => ({ label, count })),
          fileCount: report.blobsIncluded,
          fileBytes: report.blobBytesIncluded,
          unsyncedCount: manifest.outboxCount,
          missing: [
            ...report.missing.map((m) => `${m.kind}: ${m.reason}`),
            ...(report.blobsOmitted > 0 ? [`${report.blobsOmitted} synced file(s) left out by choice`] : []),
            ...report.warnings,
          ],
        },
      };
    },
    async inspect(file): Promise<InspectionView> {
      const inspection = await inspectBackup(file);
      if (inspection.fatal) return { ok: false, kind: issueKind(inspection.fatal.code), detail: inspection.fatal.message };
      const bad = inspection.issues.find((i) => i.severity === "error");
      if (!inspection.ok || bad) return { ok: false, kind: issueKind(bad?.code ?? "unknown"), detail: bad?.message };
      const m = inspection.manifest!;
      return {
        ok: true,
        handle: inspection,
        createdAt: m.createdAt,
        itemCount: Object.values(inspection.counts).reduce((a, b) => a + b, 0),
        fileCount: m.blobs?.length ?? 0,
        bytes: file.size,
      };
    },
    async plan(inspection, uiMode): Promise<PlanView> {
      const plan = await planRestore(db, inspection.handle as BackupInspection, MODE[uiMode]);
      return {
        handle: plan,
        mode: uiMode,
        willAdd: sum(plan.tables, "insert"),
        willMerge: sum(plan.tables, "update") + sum(plan.tables, "delete"),
        willSkip: sum(plan.tables, "noop") + sum(plan.tables, "skipped"),
        collisions: sum(plan.tables, "rejected") + plan.rejected.length,
        conflicts: sum(plan.tables, "conflict") + plan.conflicts.length,
        snapshot: true,
        ...(plan.blockers.length ? { blockedReason: plan.blockers.map((b) => b.message).join(" ") } : {}),
      };
    },
    async execute(plan, { onProgress }): Promise<RestoreResultView> {
      const real = plan.handle as RestorePlan;
      try {
        const result = await executeRestore(db, real, {
          confirmDestructive: real.mode === "replace" ? "REPLACE" : undefined,
          profile: { mode },
          onProgress: (p) => onProgress?.({ done: p.batch, total: p.total }),
        });
        const t = result.applied;
        return { ok: true, added: sum(t, "insert"), merged: sum(t, "update") + sum(t, "delete"), skipped: sum(t, "noop") + sum(t, "skipped") + result.changedSincePlan.length, conflicts: result.conflicts.length };
      } catch (error) {
        const rolledBack = error instanceof RestoreFailedError ? error.rolledBack : undefined;
        return { ok: false, added: 0, merged: 0, skipped: 0, conflicts: 0, rolledBack, error };
      }
    },
    async getRestoreState() {
      return { interrupted: (await getRestoreState(db)).state === "needs-recovery" };
    },
    async recoverInterrupted() {
      const r = await recoverInterruptedRestore(db, { force: true });
      const ok = r.action !== "unrecoverable";
      return { ok, added: 0, merged: 0, skipped: 0, conflicts: 0, rolledBack: r.action === "rolled-back", ...(ok ? {} : { error: new BackupError("unrecoverable", r.message ?? "Recovery failed") }) };
    },
  };
}
