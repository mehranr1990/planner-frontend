import { listFileTablesForBackup, type FileTableForBackup } from "../files/backup-description";
import { BackupError, readBlob } from "./codec";

/*
 * Bytes tables (local files + voice) are described by lane D (`src/local/files/backup-description.ts`). In a backup the
 * row minus its bytes goes into data/<table>.ndjson and the bytes into blobs/<row key>.
 */
export interface BytesTableSpec {
  table: string;
  key: string;
  bytesField: string;
  sha256Field: string | null;
  fileRef: string | null;
}

export function bytesTablesOf(description: readonly FileTableForBackup[] = listFileTablesForBackup()): BytesTableSpec[] {
  return description
    .filter((t) => t.holdsBytes && t.bytesField)
    .map((t) => ({ table: t.table, key: t.key, bytesField: t.bytesField!, sha256Field: t.sha256Field, fileRef: t.fileRef ?? null }));
}

async function toBytes(value: unknown, where: string): Promise<Uint8Array> {
  if (value instanceof Uint8Array) return value;
  if (Object.prototype.toString.call(value) === "[object Uint8Array]") return value as Uint8Array;
  if (Object.prototype.toString.call(value) === "[object ArrayBuffer]") return new Uint8Array(value as ArrayBuffer);
  if (typeof Blob !== "undefined" && value instanceof Blob) return readBlob(value);
  throw new BackupError("bad-blob", `${where}: bytes field is missing or not a buffer.`);
}

export async function splitBytes(spec: BytesTableSpec, row: Record<string, unknown>): Promise<{ rest: Record<string, unknown>; bytes: Uint8Array }> {
  const { [spec.bytesField]: raw, ...rest } = row;
  return { rest, bytes: await toBytes(raw, `${spec.table}/${String(row[spec.key])}`) };
}

/** Rebuilds the stored row; the bytes come back as a standalone ArrayBuffer (the type lane D stores). */
export function joinBytes(spec: BytesTableSpec, rest: Record<string, unknown>, bytes: Uint8Array): Record<string, unknown> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return { ...rest, [spec.bytesField]: copy.buffer };
}

/** Which blob entries a backup may skip: only bytes of files that the cloud already holds (never voice, never unsynced). */
export type SyncedPredicate = (fileRow: Record<string, unknown>) => boolean;
/**
 * Local files carry no sync marker yet (nothing is uploaded before Sync exists), so by default no file counts as synced
 * and every byte is exported. The P18 sync engine may pass its own predicate; this default also understands a future
 * `syncState: "synced"` / `sync.state === "synced"` marker.
 */
export const defaultIsSynced: SyncedPredicate = (row) => {
  if (row.ownerType === "voice") return false;
  const sync = row.sync as { state?: unknown } | undefined;
  return row.syncState === "synced" || sync?.state === "synced";
};
