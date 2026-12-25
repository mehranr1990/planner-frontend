import type { LocalDb } from "../db/types";

/*
 * Durable marks written by merge / import-as-new restores (outbox rows are not restored there): one row per restored
 * entity whose backup outbox still held unconfirmed (pending / sending / failed) work. P18 reads this to find unsent
 * work; it holds ids, revisions and op identities only, never payload text.
 */
export interface DirtyCarryRow {
  /** `${table}:${entityId}` (entityId = the id in THIS profile; the new id after import-as-new). */
  id: string;
  table: string;
  entityId: string;
  originalId: string;
  backupId: string;
  restoreId: string;
  mode: string;
  backupRev: number | null;
  outboxOpIds: Array<{ opId: string; entityType: string; op: string; status: string; baseRev?: number }>;
  at: number;
}

export function listDirtyCarry(db: LocalDb): Promise<DirtyCarryRow[]> {
  return db.table<DirtyCarryRow, string>("backupDirtyCarry").toArray();
}

/** For the sync phase: forget marks once the work was created in the outbox / uploaded. */
export async function clearDirtyCarry(db: LocalDb, ids: string[]): Promise<void> {
  await db.table("backupDirtyCarry").bulkDelete(ids);
}
