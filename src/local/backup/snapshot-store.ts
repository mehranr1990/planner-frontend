import Dexie from "dexie";
import { BackupError, readBlob } from "./codec";

/*
 * Pre-restore safety snapshots live in their own IndexedDB database (`planexa-backup-snapshot-<profile>`), so a restore
 * that dies half way (or a profile database that is damaged) can still be rolled back. Bytes are stored as ArrayBuffer
 * (Blob-in-IndexedDB is unreliable on some Safari versions). The last KEEP snapshots are kept.
 */
export const SNAPSHOT_DB_PREFIX = "planexa-backup-snapshot-";
const KEEP = 2;

export interface SnapshotRecord {
  id: string;
  restoreId: string;
  createdAt: number;
  size: number;
  bytes: ArrayBuffer;
}
export const snapshotDbName = (profile: string) => `${SNAPSHOT_DB_PREFIX}${profile}`;

const openHandles = new Set<Dexie>();

async function withDb<T>(profile: string, fn: (db: Dexie) => Promise<T>): Promise<T> {
  const db = new Dexie(snapshotDbName(profile));
  db.version(1).stores({ snapshots: "id, createdAt" });
  openHandles.add(db);
  try {
    await db.open();
    return await fn(db);
  } finally {
    db.close();
    openHandles.delete(db);
  }
}

export async function putSnapshot(profile: string, rec: { id: string; restoreId: string; createdAt: number; blob: Blob }): Promise<void> {
  const bytes = (await readBlob(rec.blob)).slice().buffer;
  await withDb(profile, async (db) => {
    const t = db.table<SnapshotRecord, string>("snapshots");
    await t.put({ id: rec.id, restoreId: rec.restoreId, createdAt: rec.createdAt, size: bytes.byteLength, bytes });
    const all = await t.orderBy("createdAt").primaryKeys();
    for (const id of all.slice(0, Math.max(0, all.length - KEEP))) await t.delete(id);
  });
}

export async function getSnapshot(profile: string, id: string): Promise<Blob | undefined> {
  return withDb(profile, async (db) => {
    const rec = await db.table<SnapshotRecord, string>("snapshots").get(id);
    return rec ? new Blob([rec.bytes], { type: "application/zip" }) : undefined;
  });
}

export async function listSnapshots(profile: string): Promise<Array<{ id: string; restoreId: string; createdAt: number; size: number }>> {
  return withDb(profile, async (db) =>
    (await db.table<SnapshotRecord, string>("snapshots").orderBy("createdAt").toArray()).map(({ id, restoreId, createdAt, size }) => ({ id, restoreId, createdAt, size })),
  );
}

export async function discardSnapshot(profile: string, id: string): Promise<void> {
  await withDb(profile, (db) => db.table("snapshots").delete(id));
}

/** For "remove this device's data": the snapshots are full private copies of the profile and must go with it. */
export async function deleteSnapshots(profile: string): Promise<void> {
  const name = snapshotDbName(profile);
  // Short-lived handles of this module are always closed in withDb; close any we still know about, then delete.
  for (const db of [...openHandles]) if (db.name === name) db.close();
  await new Promise<void>((resolve, reject) => {
    let blocked = false;
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(new BackupError("snapshot-delete-failed", `The restore snapshots could not be deleted: ${String(req.error)}`));
    req.onblocked = () => {
      // Another tab still has the database open. The delete stays queued, but we must not claim success.
      blocked = true;
      setTimeout(() => blocked && reject(new BackupError("snapshot-delete-blocked", "The restore snapshots are in use by another tab. Close other Planexa tabs and try again.")), 1500);
    };
    req.addEventListener("success", () => (blocked = false));
  });
  if (await Dexie.exists(name)) throw new BackupError("snapshot-delete-failed", "The restore snapshots are still present after deletion.");
}
