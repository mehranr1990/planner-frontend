import type { Table, Transaction } from "dexie";
import { classifyStorageError, LocalStorageError } from "./errors";
import { isConnectionClosed } from "./local-db";
import type { LocalDb, OutboxOp, OutboxRecord, OutboxStatus } from "./types";

/**
 * Entity writes (`work`) and outbox rows commit in ONE rw transaction. Any throw (work, outbox add,
 * abort, quota) rolls back both. Don't await non-Dexie promises inside `work`.
 */
export async function writeAtomic<T>(
  db: LocalDb,
  tables: Table[],
  work: (tx: Transaction) => Promise<T>,
  ops: OutboxOp[] = [],
): Promise<T> {
  if (isConnectionClosed(db)) {
    throw new LocalStorageError("closed", "Local database connection is closed; reload required.");
  }
  // Generate ids/timestamps outside the transaction so nothing async happens inside it.
  const createdAt = Date.now();
  const rows: OutboxRecord[] = ops.map((o) => {
    const row: OutboxRecord = {
      opId: o.opId ?? crypto.randomUUID(),
      entityType: o.entityType,
      entityId: o.entityId,
      op: o.op,
      payload: o.payload,
      status: "pending",
      createdAt,
      attempts: 0,
    };
    if (o.baseRev !== undefined) row.baseRev = o.baseRev;
    return row;
  });
  const all = [...new Set<Table>([...tables, db.outbox])];
  try {
    return await db.transaction("rw", all, async (tx) => {
      const result = await work(tx);
      for (const row of rows) await db.outbox.add(row);
      return result;
    });
  } catch (e) {
    throw classifyStorageError(e);
  }
}

export async function listOutbox(
  db: LocalDb,
  filter?: { status?: OutboxStatus },
): Promise<OutboxRecord[]> {
  try {
    if (filter?.status) return await db.outbox.where("status").equals(filter.status).sortBy("seq");
    return await db.outbox.orderBy("seq").toArray();
  } catch (e) {
    throw classifyStorageError(e);
  }
}

export async function countPending(db: LocalDb): Promise<number> {
  try {
    return await db.outbox.where("status").equals("pending").count();
  } catch (e) {
    throw classifyStorageError(e);
  }
}

/** For later sync phases; returns how many rows changed (0 when opId is unknown). */
export async function markOutbox(db: LocalDb, opId: string, status: OutboxStatus): Promise<number> {
  try {
    return await db.outbox
      .where("opId")
      .equals(opId)
      .modify((r) => {
        r.status = status;
        if (status === "sending" || status === "failed") r.attempts += 1;
      });
  } catch (e) {
    throw classifyStorageError(e);
  }
}
