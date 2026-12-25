import type { Table } from "dexie";
import type { Task } from "@/data/domain";
import type { EmitOp, LocalDb, OutboxOp } from "../../db";

/*
 * FROZEN (P14 coordinator). The stored shape of a task and the three primitives every lane uses when its
 * write must change a task in the SAME transaction (block follow, goal link, inbox conversion, focus link).
 * Fields may be added to TaskRow; none may be removed or change meaning. These helpers are the only way
 * outside src/local/repos/tasks* to write the `tasks` table.
 */

/** A stored task: the domain Task plus the sync bookkeeping the UI never sees. */
export interface TaskRow extends Task {
  rev: number;
  /** Epoch ms of the last local write. */
  updatedAt: number;
  /** Indexed mirror of status === "done" (booleans are not valid IndexedDB keys). */
  done: 0 | 1;
}

export interface TombstoneRow {
  id: string;
  entityType: "task";
  deletedAt: number;
  updatedAt: number;
  /** The row's rev when it was deleted; a restore continues from here. */
  rev: number;
}

export function toTask(row: TaskRow): Task {
  const { rev: _rev, updatedAt: _updatedAt, done: _done, ...task } = structuredClone(row);
  return task;
}

export const tasksTable = (db: LocalDb): Table<TaskRow, string> => db.table("tasks");
export const taskTombstonesTable = (db: LocalDb): Table<TombstoneRow, string> => db.table("tombstones");

/** A deleted task stays recoverable (Undo / "Recently deleted") for 7 days; after that its attachments are released (files sweep). */
export const TASK_RECOVERY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Inside a writeAtomic transaction: stores `next` (rev + 1, updatedAt, done mirror) over `before` and emits
 * one `update` op with baseRev = before.rev. Throws when the row changed since `before` was read in this
 * transaction (the caller replans). Returns the stored row.
 */
export async function putTaskUpdate(db: LocalDb, before: TaskRow, next: Task, now: number, emit: EmitOp): Promise<TaskRow> {
  const current = await tasksTable(db).get(before.id);
  if (!current || current.rev !== before.rev) throw new StaleTaskRow(before.id);
  const row: TaskRow = { ...structuredClone(next), rev: current.rev + 1, updatedAt: now, done: next.status === "done" ? 1 : 0 };
  await tasksTable(db).put(row);
  emit({ entityType: "task", entityId: row.id, op: "update", baseRev: current.rev, payload: toTask(row) } satisfies OutboxOp);
  return row;
}

/** Inside a transaction: inserts a brand-new task (rev 1) and emits a `create` op. */
export async function putTaskCreate(db: LocalDb, task: Task, now: number, emit: EmitOp): Promise<TaskRow> {
  const row: TaskRow = { ...structuredClone(task), rev: 1, updatedAt: now, done: task.status === "done" ? 1 : 0 };
  await tasksTable(db).add(row);
  emit({ entityType: "task", entityId: row.id, op: "create", payload: toTask(row) });
  return row;
}

/**
 * Inside a transaction listing `tasks` + `tombstones`: deletes the task row, writes its tombstone (`rev` = the row's rev, so a restore
 * continues from it) and emits one `delete` op with baseRev = the row's rev. Throws StaleTaskRow when the row moved or vanished since
 * `before` was read (the caller replans). The single implementation behind repos/tasks `remove` and the Project projection delete.
 */
export async function putTaskDelete(db: LocalDb, before: TaskRow, now: number, emit: EmitOp): Promise<void> {
  const current = await tasksTable(db).get(before.id);
  if (!current || current.rev !== before.rev) throw new StaleTaskRow(before.id);
  await tasksTable(db).delete(current.id);
  await taskTombstonesTable(db).put({ id: current.id, entityType: "task", deletedAt: now, updatedAt: now, rev: current.rev });
  emit({ entityType: "task", entityId: current.id, op: "delete", baseRev: current.rev, payload: { id: current.id } } satisfies OutboxOp);
}

/**
 * Inside the same kind of transaction: brings a deleted task back with its old id. The rev continues from the tombstone read HERE
 * (history stays monotonic even when another connection deleted/restored in between), the tombstone is cleared and one `create` op
 * is emitted. Throws StaleTaskRow when a row with this id exists again (the caller skips or replans). Returns the stored row.
 */
export async function putTaskRestore(db: LocalDb, task: Task, now: number, emit: EmitOp): Promise<TaskRow> {
  if (await tasksTable(db).get(task.id)) throw new StaleTaskRow(task.id);
  const tombstone = await taskTombstonesTable(db).get(task.id);
  const row: TaskRow = { ...structuredClone(task), rev: (tombstone?.rev ?? 0) + 1, updatedAt: now, done: task.status === "done" ? 1 : 0 };
  await tasksTable(db).add(row);
  if (tombstone) await taskTombstonesTable(db).delete(task.id);
  emit({ entityType: "task", entityId: row.id, op: "create", payload: toTask(row) } satisfies OutboxOp);
  return row;
}

/** Thrown by putTaskUpdate / putTaskDelete / putTaskRestore when the stored row moved: replan from a fresh read (max 4 attempts, then RepositoryError "conflict"). */
export class StaleTaskRow extends Error {
  constructor(readonly taskId: string) {
    super(`Task ${taskId} changed concurrently`);
    this.name = "StaleTaskRow";
  }
}
