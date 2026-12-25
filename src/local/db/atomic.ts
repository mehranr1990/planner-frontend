import type { Table, Transaction } from "dexie";
import { announceLocalChange } from "./change-bus";
import { classifyStorageError, LocalStorageError } from "./errors";
import { isConnectionClosed } from "./local-db";
import type { LocalDb, OutboxOp, OutboxRecord, OutboxStatus } from "./types";

/** Queues one more outbox op from inside `work` (ops that depend on what the transaction read). */
export type EmitOp = (op: OutboxOp) => void;

/**
 * Entity writes (`work`) and outbox rows commit in ONE rw transaction. Any throw (work, outbox add,
 * abort, quota) rolls back both. Don't await non-Dexie promises inside `work`.
 * `ops` are known up front; `work` may add more through `emit` (same transaction, same rollback).
 * After the commit the written tables are announced on the change bus (cross-tab refresh).
 */
export async function writeAtomic<T>(
  db: LocalDb,
  tables: Table[],
  work: (tx: Transaction, emit: EmitOp) => Promise<T>,
  ops: OutboxOp[] = [],
): Promise<T> {
  if (isConnectionClosed(db)) {
    throw new LocalStorageError("closed", "Local database connection is closed; reload required.");
  }
  // Generate ids/timestamps outside the transaction so nothing async happens inside it.
  const createdAt = Date.now();
  const toRow = (o: OutboxOp): OutboxRecord => {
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
  };
  const all = [...new Set<Table>([...tables, db.outbox])];
  let result: T;
  try {
    result = await db.transaction("rw", all, async (tx) => {
      const late: OutboxOp[] = [];
      const value = await work(tx, (op) => late.push(op));
      for (const op of [...ops, ...late]) await db.outbox.add(toRow(op));
      return value;
    });
  } catch (e) {
    throw classifyStorageError(e);
  }
  // Committed. Tell this tab's and other tabs' caches which tables changed (names only).
  announceLocalChange(db.name, all.map((t) => t.name));
  return result;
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
