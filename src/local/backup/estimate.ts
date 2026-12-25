import type { LocalDb } from "../db/types";
import type { FileTableForBackup } from "../files/backup-description";
import { encodeRows } from "./codec";
import { bytesTablesOf, defaultIsSynced, type SyncedPredicate } from "./files-adapter";
import { excludedTables, includedTables, TABLE_POLICY } from "./policy";

const MiB = 1024 * 1024;
/** Above this the UI warns before building the file. */
export const BACKUP_WARN_BYTES = 100 * MiB;
/**
 * Above this createBackup refuses (BackupError "too-large") instead of risking a crashed tab: the archive is built in
 * memory (rows read, encoded, copied into the Blob; peak is about 3x the file size) and mobile browsers die somewhere
 * between 1 and 2 GiB of tab memory, so 500 MiB of archive is the highest ceiling that still leaves a safe margin.
 */
export const BACKUP_MAX_BYTES = 500 * MiB;
const SAMPLE_ROWS = 50;

export interface EstimateOptions {
  includeSyncedFiles?: boolean;
  fileTables?: readonly FileTableForBackup[];
  isSyncedFile?: SyncedPredicate;
  warnBytes?: number;
  maxBytes?: number;
}

export interface BackupEstimate {
  /** Rows per table (only tables that have rows). */
  counts: Record<string, number>;
  /** Rows per family (personal tasks, finance, projects, files, ...). */
  families: Record<string, number>;
  rowBytes: number;
  blobCount: number;
  blobBytes: number;
  blobsOmitted: number;
  blobBytesOmitted: number;
  /** Approximate size of the file. */
  estimatedBytes: number;
  level: "ok" | "warn" | "blocked";
  /** Precise user-facing text when level is warn or blocked. */
  message?: string;
  /** What the backup will NOT contain, and why. */
  excluded: Array<{ kind: "table" | "secrets" | "synced-file-bytes"; table?: string; reason: string; count?: number; bytes?: number }>;
  memoryNote: string;
}

const mb = (n: number) => `${(n / MiB).toFixed(n >= 10 * MiB ? 0 : 1)} MB`;

/** Read-only estimate (no writes, rows are sampled, only blob sizes are walked). */
export async function estimateBackup(db: LocalDb, options: EstimateOptions = {}): Promise<BackupEstimate> {
  const warnAt = options.warnBytes ?? BACKUP_WARN_BYTES;
  const maxAt = options.maxBytes ?? BACKUP_MAX_BYTES;
  const live = new Set(db.tables.map((t) => t.name));
  const specs = new Map(bytesTablesOf(options.fileTables).map((s) => [s.table, s]));
  const isSynced = options.isSyncedFile ?? defaultIsSynced;
  const tables = includedTables().filter((t) => live.has(t));
  const counts: Record<string, number> = {};
  const families: Record<string, number> = {};
  let rowBytes = 0;
  let blobCount = 0;
  let blobBytes = 0;
  let omittedCount = 0;
  let omittedBytes = 0;

  const files = live.has("localFiles") ? ((await db.table("localFiles").toArray()) as Array<Record<string, unknown>>) : [];
  const fileById = new Map(files.map((f) => [String(f.id), f]));

  for (const name of tables) {
    const t = db.table(name);
    const n = await t.count();
    if (n === 0) continue;
    counts[name] = n;
    const family = TABLE_POLICY[name]!.family;
    families[family] = (families[family] ?? 0) + n;
    const spec = specs.get(name);
    if (spec) {
      await t.each((row: Record<string, unknown>) => {
        const raw = row[spec.bytesField];
        const size = raw instanceof Blob ? raw.size : ((raw as { byteLength?: number } | undefined)?.byteLength ?? 0);
        const owner = fileById.get(String(row[spec.fileRef ?? "fileId"]));
        if (owner && isSynced(owner) && !options.includeSyncedFiles) {
          omittedCount++;
          omittedBytes += size;
        } else {
          blobCount++;
          blobBytes += size;
        }
        const { [spec.bytesField]: _b, ...rest } = row;
        void _b;
        rowBytes += encodeRows([rest]).length;
      });
      continue;
    }
    const sample = (await t.limit(SAMPLE_ROWS).toArray()) as unknown[];
    const avg = sample.length ? encodeRows(sample).length / sample.length : 0;
    rowBytes += Math.round(avg * n);
  }

  const excluded: BackupEstimate["excluded"] = [
    ...excludedTables().filter((e) => live.has(e.table)).map((e) => ({ kind: "table" as const, table: e.table, reason: e.reason })),
    { kind: "secrets", reason: "Credentials, tokens, auth sessions and push subscriptions are never exported." },
  ];
  if (omittedCount) excluded.push({ kind: "synced-file-bytes", reason: "Bytes of synced files are left out (the option is off); they can be downloaded again from the cloud.", count: omittedCount, bytes: omittedBytes });

  // The container adds ~100 bytes per entry; the ndjson tags make rows a little larger than their JSON.
  const estimatedBytes = rowBytes + blobBytes + 100 * (tables.length + blobCount);
  let level: BackupEstimate["level"] = "ok";
  let message: string | undefined;
  if (estimatedBytes > maxAt) {
    level = "blocked";
    message = `This backup would be about ${mb(estimatedBytes)}, above the ${mb(maxAt)} limit this version can build in memory (the browser needs roughly 3 times the file size while it is built). ${options.includeSyncedFiles ? "Turn off \"include synced files\" if some files are already in the cloud, or " : ""}remove large files you no longer need, then try again.`;
  } else if (estimatedBytes > warnAt) {
    level = "warn";
    message = `This backup will be about ${mb(estimatedBytes)}. It is built in memory, so it may be slow and needs free memory (about ${mb(estimatedBytes * 3)}) and free storage to save. Close other tabs first.`;
  }
  return {
    counts,
    families,
    rowBytes,
    blobCount,
    blobBytes,
    blobsOmitted: omittedCount,
    blobBytesOmitted: omittedBytes,
    estimatedBytes,
    level,
    ...(message ? { message } : {}),
    excluded,
    memoryNote: `The archive is built in memory as a single file: warning above ${mb(warnAt)}, refused above ${mb(maxAt)}.`,
  };
}
