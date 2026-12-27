import { resetSyncLink } from "../sync/reset";
import type { LocalDb, OutboxOp } from "../db/types";
import { writeAtomic } from "../db/atomic";
import { BackupError } from "./codec";
import { createBackup, profileOfDb, type BackupProfileInfo } from "./create";
import { bytesTablesOf, joinBytes, type BytesTableSpec } from "./files-adapter";
import { inspectBackup, type BackupInspection, type Row } from "./inspect";
import { fingerprint, type PlanAction, type PlanStep, type RestorePlan, type TableCounts } from "./plan";
import { getSnapshot, putSnapshot } from "./snapshot-store";
import { TABLE_POLICY } from "./policy";

export type RestoreJournalState = "snapshotting" | "applying" | "rolling-back" | "rolled-back" | "completed" | "aborted" | "needs-recovery";

export interface RestoreJournalRow {
  id: string;
  kind: "restore";
  startedAt: number;
  updatedAt: number;
  mode: string;
  backupId?: string;
  state: RestoreJournalState;
  snapshotId?: string;
  touched: string[];
  batchesDone: number;
  batchesTotal: number;
  error?: string;
}

/** Thrown by a test hook to simulate the process dying: the restore stops WITHOUT rolling back (as if the tab was killed). */
export class SimulatedCrash extends Error {
  constructor() {
    super("simulated crash");
    this.name = "SimulatedCrash";
  }
}

/** Another tab/call took the restore over (recovery rolled it back): this one stops WITHOUT touching anything more. */
export class RestoreTakenOverError extends BackupError {
  constructor() {
    super("restore-taken-over", "Another tab took this restore over (it was rolled back); stopping.");
    this.name = "RestoreTakenOverError";
  }
}
const causedBy = (e: unknown, ctor: new (...a: never[]) => Error): boolean => {
  for (let x: unknown = e, i = 0; x && i < 4; x = (x as { cause?: unknown }).cause, i++) if (x instanceof ctor) return true;
  return false;
};

export interface FaultInjection {
  /** Before batch `index` opens its transaction (may be async). */
  beforeBatch?(index: number, step: PlanStep): void | Promise<void>;
  /** Inside batch `index`'s transaction after its writes (sync: any throw aborts the batch). */
  afterBatchWrites?(index: number, step: PlanStep): void;
}

export interface ExecuteOptions {
  /** Required for mode "replace". */
  confirmDestructive?: "REPLACE";
  now?: () => number;
  newId?: () => string;
  profile?: Pick<BackupProfileInfo, "mode">;
  /** Sync phase hook: build outbox ops for rows imported in merge/import-as-new (never called for empty-profile/replace). */
  emitOutbox?: (info: { table: string; row: Row; kind: "insert" | "update"; carriedPending: boolean }) => OutboxOp | null;
  faultInjection?: FaultInjection;
  onProgress?: (p: { batch: number; total: number; table: string }) => void;
}

export interface RestoreResult {
  restoreId: string;
  mode: RestorePlan["mode"];
  applied: Record<string, TableCounts>;
  /** Actions skipped at execution because the local row changed after the plan was made (reported, never overwritten). */
  changedSincePlan: Array<{ table: string; id: string }>;
  conflicts: RestorePlan["conflicts"];
  snapshot: { id: string; createdAt: number; blob: Blob };
}

export class RestoreFailedError extends BackupError {
  readonly rolledBack: boolean;
  constructor(message: string, rolledBack: boolean, cause: unknown) {
    super("restore-failed", message, { cause });
    this.name = "RestoreFailedError";
    this.rolledBack = rolledBack;
  }
}

const journalOf = (db: LocalDb) => db.table<RestoreJournalRow, string>("backupJournal");
const OPEN_STATES: RestoreJournalState[] = ["snapshotting", "applying", "rolling-back", "needs-recovery"];
/** A journal heartbeat younger than this counts as a restore still running in another tab. */
const LIVE_MS = 30_000;
const active = new Set<string>();

export interface RestoreState {
  state: "idle" | "in-progress" | "needs-recovery";
  journal?: RestoreJournalRow;
}

/** The UI must treat anything but "idle" as "do not write; offer recovery". */
export async function getRestoreState(db: LocalDb, staleAfterMs = LIVE_MS): Promise<RestoreState> {
  const rows = (await journalOf(db).where("kind").equals("restore").toArray()).sort((a, b) => b.startedAt - a.startedAt);
  const open = rows.find((r) => OPEN_STATES.includes(r.state));
  if (!open) return { state: "idle", ...(rows[0] ? { journal: rows[0] } : {}) };
  if (active.has(`${db.name}:${open.id}`)) return { state: "in-progress", journal: open };
  if (open.state !== "needs-recovery" && Date.now() - open.updatedAt < staleAfterMs) return { state: "in-progress", journal: open };
  return { state: "needs-recovery", journal: open };
}

/** Compare-and-set on the journal state (one transaction): returns the new row, or undefined when the state was not in `from`. */
async function casJournal(db: LocalDb, id: string, from: RestoreJournalState[], patch: Partial<RestoreJournalRow>, now: () => number): Promise<RestoreJournalRow | undefined> {
  return db.transaction("rw", journalOf(db), async () => {
    const row = await journalOf(db).get(id);
    if (!row || !from.includes(row.state)) return undefined;
    const next = { ...row, ...patch, updatedAt: now() };
    await journalOf(db).put(next);
    return next;
  });
}

async function setJournal(db: LocalDb, id: string, patch: Partial<RestoreJournalRow>, now: () => number): Promise<void> {
  await journalOf(db).update(id, { ...patch, updatedAt: now() });
}

function emptyCounts(): TableCounts {
  return { insert: 0, update: 0, delete: 0, noop: 0, skipped: 0, conflict: 0, rejected: 0 };
}

export async function executeRestore(db: LocalDb, plan: RestorePlan, options: ExecuteOptions = {}): Promise<RestoreResult> {
  const now = options.now ?? Date.now;
  if (!plan.executable || plan.blockers.length) throw new BackupError("plan-blocked", `The restore plan has blockers: ${plan.blockers.map((b) => b.code).join(", ")}.`);
  if (plan.targetProfile !== profileOfDb(db)) throw new BackupError("wrong-profile", "The plan was made for a different profile.");
  if (plan.mode === "replace" && options.confirmDestructive !== "REPLACE") throw new BackupError("needs-confirmation", 'Replace needs confirmDestructive: "REPLACE".');
  const state = await getRestoreState(db);
  if (state.state !== "idle") throw new BackupError("restore-not-idle", `Another restore is ${state.state}; recover it first.`);

  // Restored rows may be older than the last synced server state: the link is dropped before anything changes.
  await resetSyncLink(db);
  const profile = profileOfDb(db);
  const restoreId = options.newId ? options.newId() : crypto.randomUUID();
  const lock = `${db.name}:${restoreId}`;
  active.add(lock);
  const journal = journalOf(db);
  const specs = new Map(bytesTablesOf().map((s) => [s.table, s]));
  try {
    await journal.add({
      id: restoreId,
      kind: "restore",
      startedAt: now(),
      updatedAt: now(),
      mode: plan.mode,
      ...(plan.backupId ? { backupId: plan.backupId } : {}),
      state: "snapshotting",
      touched: [],
      batchesDone: 0,
      batchesTotal: plan.steps.length,
    });

    // 1. Safety snapshot of the CURRENT profile: kept in a separate database and returned to the caller. No data written yet.
    let snapshotBlob: Blob;
    const snapshotId = `snap-${restoreId}`;
    const snapshotAt = now();
    try {
      const snap = await createBackup(db, { id: profile, mode: options.profile?.mode ?? "no-account" }, { includeSyncedFiles: true, now, ...(options.newId ? { newId: options.newId } : {}) });
      snapshotBlob = snap.blob;
      await putSnapshot(profile, { id: snapshotId, restoreId, createdAt: snapshotAt, blob: snapshotBlob });
    } catch (e) {
      await setJournal(db, restoreId, { state: "aborted", error: `snapshot failed: ${String(e)}` }, now);
      throw new RestoreFailedError("The safety snapshot could not be created; nothing was changed.", true, e);
    }
    if (!(await casJournal(db, restoreId, ["snapshotting"], { state: "applying", snapshotId }, now))) throw new RestoreTakenOverError();

    // 2. Batches
    const applied: Record<string, TableCounts> = {};
    const changed: RestoreResult["changedSincePlan"] = [];
    try {
      for (let i = 0; i < plan.steps.length; i++) {
        const step = plan.steps[i]!;
        await options.faultInjection?.beforeBatch?.(i, step);
        await applyBatch(db, plan, step, i, restoreId, specs, options, applied, changed, now);
        options.onProgress?.({ batch: i + 1, total: plan.steps.length, table: step.table });
      }
    } catch (e) {
      if (causedBy(e, SimulatedCrash)) throw e; // process "died": the next call to recoverInterruptedRestore repairs it
      if (causedBy(e, RestoreTakenOverError)) throw new RestoreTakenOverError(); // someone else owns the rollback now
      let rolledBack = false;
      try {
        await rollbackFromSnapshot(db, restoreId, now);
        rolledBack = true;
      } catch {
        await setJournal(db, restoreId, { state: "needs-recovery", error: `restore failed (${String(e)}) and the rollback did not finish` }, now).catch(() => {});
      }
      throw new RestoreFailedError(rolledBack ? "The restore failed and every change was rolled back." : "The restore failed and the rollback is incomplete: run recoverInterruptedRestore.", rolledBack, e);
    }
    if (!(await casJournal(db, restoreId, ["applying"], { state: "completed" }, now))) throw new RestoreTakenOverError();
    return { restoreId, mode: plan.mode, applied, changedSincePlan: changed, conflicts: plan.conflicts, snapshot: { id: snapshotId, createdAt: snapshotAt, blob: snapshotBlob } };
  } finally {
    active.delete(lock);
  }
}

const isBytesPut = (a: PlanAction): a is Extract<PlanAction, { kind: "put" }> & { blobId: string } => a.kind === "put" && typeof a.blobId === "string";

async function applyBatch(
  db: LocalDb,
  plan: RestorePlan,
  step: PlanStep,
  index: number,
  restoreId: string,
  specs: Map<string, BytesTableSpec>,
  options: ExecuteOptions,
  applied: Record<string, TableCounts>,
  changed: RestoreResult["changedSincePlan"],
  now: () => number,
): Promise<void> {
  const table = db.table(step.table);
  const spec = specs.get(step.table);
  const counts = (applied[step.table] ??= emptyCounts());
  const guarded = plan.mode === "merge" || plan.mode === "import-as-new";

  // Bytes are read (and sha256 re-verified) BEFORE the transaction: nothing but Dexie may be awaited inside it.
  const rows = new Map<string | number, Row>();
  for (const a of step.actions) {
    if (a.kind === "put") {
      if (spec && isBytesPut(a)) rows.set(a.key, joinBytes(spec, a.row, await plan.inspection.readBlob(a.blobId)));
      else rows.set(a.key, a.row);
    }
  }

  // Ops for rows imported by merge/import-as-new (sync phase hook).
  const ops: OutboxOp[] = [];
  if (guarded && options.emitOutbox)
    for (const a of step.actions)
      if (a.kind === "put") {
        const op = options.emitOutbox({ table: step.table, row: a.row, kind: a.expect === null ? "insert" : "update", carriedPending: !!a.carried });
        if (op) ops.push(op);
      }

  const hasCarry = step.actions.some((a) => a.kind === "put" && a.carry);
  const tables = [table, db.table("backupJournal"), ...(hasCarry ? [db.table("backupDirtyCarry")] : [])];
  await writeAtomic(
    db,
    tables,
    async () => {
      const j = await journalOf(db).get(restoreId);
      if (!j) throw new BackupError("journal-missing", "The restore journal row disappeared.");
      if (j.state !== "applying") throw new RestoreTakenOverError(); // recovery flipped the state: write nothing more
      // Same transaction as the batch: `touched` is exactly the set of tables that may differ from the snapshot.
      await journalOf(db).update(restoreId, { touched: [...new Set([...j.touched, step.table, ...(hasCarry ? ["backupDirtyCarry"] : [])])], batchesDone: index + 1, updatedAt: now() });
      for (const a of step.actions) {
        if (a.kind === "clear") {
          await table.clear();
          continue;
        }
        if (a.kind === "addOutbox") {
          // Explicit seq keeps the original order; opId is unique, so a repeated restore cannot duplicate work.
          if (a.row.opId !== undefined && (await db.outbox.where("opId").equals(String(a.row.opId)).count()) > 0) {
            counts.noop++;
            continue;
          }
          await db.outbox.add(a.row as never);
          counts.insert++;
          continue;
        }
        const current = (await table.get(a.key as never)) as Row | undefined;
        if (guarded || a.expect !== null || a.kind === "delete") {
          let mine: Row | undefined = current;
          if (mine && spec) {
            const { [spec.bytesField]: _b, ...rest } = mine;
            void _b;
            mine = rest;
          }
          const fp = mine ? fingerprint(mine) : null;
          if (plan.mode !== "replace" && fp !== a.expect) {
            changed.push({ table: step.table, id: String(a.key) });
            counts.skipped++;
            continue;
          }
          if (guarded && current && (await db.outbox.where("entityId").equals(String(a.key)).filter((o) => ["pending", "sending", "failed"].includes(String(o.status))).count()) > 0) {
            changed.push({ table: step.table, id: String(a.key) });
            counts.skipped++;
            continue; // became dirty after the plan: never overwritten
          }
        }
        if (a.kind === "delete") {
          await table.delete(a.key as never);
          counts.delete++;
        } else {
          await table.put(rows.get(a.key)!);
          if (current) counts.update++;
          else counts.insert++;
          if (a.carry && !(await db.table("backupDirtyCarry").get(a.carry.id as string))) {
            // Same transaction as the entity: the mark exists exactly when the restored row does.
            await db.table("backupDirtyCarry").add({ ...a.carry, restoreId, at: now() });
            (applied.backupDirtyCarry ??= emptyCounts()).insert++;
          }
        }
      }
      options.faultInjection?.afterBatchWrites?.(index, step);
    },
    ops,
  );
}

/** Puts one table back exactly as the snapshot had it (rows, bytes and outbox `seq`). */
async function restoreTableFromSnapshot(db: LocalDb, inspection: BackupInspection, name: string, specs: Map<string, BytesTableSpec>): Promise<void> {
  const spec = specs.get(name);
  const rows: Row[] = [];
  for (const r of inspection.rows[name] ?? []) {
    if (spec) rows.push(joinBytes(spec, r, await inspection.readBlob(String(r[spec.key]))));
    else rows.push(r);
  }
  await writeAtomic(db, [db.table(name)], async () => {
    await db.table(name).clear();
    if (rows.length) await db.table(name).bulkPut(rows as never[]);
  });
}

async function rollbackFromSnapshot(db: LocalDb, restoreId: string, now: () => number): Promise<void> {
  // One transaction flips the state and reads `touched`: a batch of the (possibly still running) restore either committed
  // before this point or sees "rolling-back" and stops, so `touched` is complete.
  const j = await casJournal(db, restoreId, OPEN_STATES, { state: "rolling-back" }, now);
  if (!j) {
    const row = await journalOf(db).get(restoreId);
    if (!row) throw new BackupError("journal-missing", "No journal row for this restore.");
    return; // already rolled back / completed by someone else
  }
  if (j.touched.length) {
    if (!j.snapshotId) throw new BackupError("snapshot-missing", "No safety snapshot is recorded; the profile may be mixed.");
    const blob = await getSnapshot(profileOfDb(db), j.snapshotId);
    if (!blob) throw new BackupError("snapshot-missing", "The safety snapshot is gone; the profile may be mixed.");
    const inspection = await inspectBackup(blob);
    if (!inspection.manifest || inspection.fatal) throw new BackupError("snapshot-invalid", "The safety snapshot cannot be read.");
    const specs = new Map(bytesTablesOf().map((s) => [s.table, s]));
    for (const name of j.touched) {
      if (!TABLE_POLICY[name]) continue;
      await restoreTableFromSnapshot(db, inspection, name, specs);
    }
  }
  await setJournal(db, restoreId, { state: "rolled-back" }, now);
}

export interface RecoveryResult {
  action: "none" | "rolled-back" | "aborted" | "unrecoverable";
  restoreId?: string;
  message?: string;
}

/**
 * Call on startup (and from the "needs recovery" notice). An interrupted restore is rolled back to the pre-restore
 * snapshot; a restore that never wrote anything is just closed. Resuming a half-applied restore is not implemented.
 */
export async function recoverInterruptedRestore(db: LocalDb, options: { force?: boolean; now?: () => number; staleAfterMs?: number } = {}): Promise<RecoveryResult> {
  const now = options.now ?? Date.now;
  const state = await getRestoreState(db, options.staleAfterMs);
  if (state.state === "idle" || !state.journal) return { action: "none" };
  if (state.state === "in-progress" && !options.force) return { action: "none", restoreId: state.journal.id, message: "A restore is still running." };
  const j = state.journal;
  if (!j.touched.length) {
    await setJournal(db, j.id, { state: "aborted" }, now);
    return { action: "aborted", restoreId: j.id };
  }
  try {
    await rollbackFromSnapshot(db, j.id, now);
    return { action: "rolled-back", restoreId: j.id };
  } catch (e) {
    await setJournal(db, j.id, { state: "needs-recovery", error: String(e) }, now).catch(() => {});
    return { action: "unrecoverable", restoreId: j.id, message: e instanceof Error ? e.message : String(e) };
  }
}
