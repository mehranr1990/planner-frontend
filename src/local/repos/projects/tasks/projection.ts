import type { Table } from "dexie";
import type { Task, TimeBlock } from "@/data/domain";
import type { TaskSnapshot } from "@/data/repositories";
import type { ProjectWorkflow } from "@/data/project-domain";
import type { EmitOp, LocalDb, OutboxOp } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import type { TaskChange } from "../../shared/coupling";
import { putTaskCreate, putTaskUpdate, tasksTable, toTask, type TaskRow, type TombstoneRow } from "../../shared/task-rows";
import { isDoneStatus, type Kit } from "./kit";
import { taskPayload, taskRows, taskTombstones, type ProjectTaskRow, type ProjectTaskTombstone } from "./rows";

/*
 * The Personal projection of a ProjectTask: one `tasks` row with the SAME id (see INTERFACE.md). Everything that writes
 * both sides goes through this file, inside the caller's transaction, so the pair always commits together.
 * The `tasks` table is written ONLY by putTaskCreate / putTaskUpdate plus the delete / restore pair below, which mirror
 * repos/tasks remove / restore exactly (tombstone, rev continues from the tombstone) so `tasks.restore(snapshot)` and a
 * project-side restore work on the same tombstone. Request to the coordinator: promote them to shared/task-rows.ts.
 */

/** The link fields on the projection row (extra properties of the stored TaskRow; documented in INTERFACE.md). */
export interface ProjectionMarks {
  projectId?: string;
  projectTaskId?: string;
}

export const marksOf = (task: Task | TaskRow | null | undefined): ProjectionMarks => (task ?? {}) as ProjectionMarks;
export const isProjection = (task: Task | TaskRow | null | undefined): boolean => marksOf(task).projectTaskId !== undefined;

const minutes = (hours: number | null): number | null => (hours !== null && hours > 0 ? Math.round(hours * 60) : null);
const tasksOf = (db: LocalDb): Table<TaskRow, string> => tasksTable(db);
const tombstonesOf = (db: LocalDb): Table<TombstoneRow, string> => db.table("tombstones");

/** The projection of a ProjectTask: a Personal Task of scope "project". */
export function buildProjection(row: ProjectTaskRow, projectName: string, workflow: ProjectWorkflow): Task {
  const done = isDoneStatus(workflow, row.statusId);
  const task: Task & ProjectionMarks = {
    id: row.id,
    title: row.title,
    scope: "project",
    priority: row.priority,
    energy: null,
    durationMinutes: minutes(row.estimateHours),
    date: row.due,
    time: null,
    status: done ? "done" : "open",
    createdAt: row.createdAt,
    projectId: row.projectId,
    projectTaskId: row.id,
  };
  if (projectName) task.project = projectName;
  if (row.due) task.deadline = row.due;
  if (done && row.completedAt) task.completedAt = row.completedAt;
  return task;
}

/**
 * The projection as it must look after `before` -> `after` on the project side. Fields the project owns always follow; `date`
 * and `durationMinutes` are the user's Personal planning and follow only while they still equal what the project last set.
 * Returns null when nothing differs (no write, no op).
 */
export function projectedChange(personal: TaskRow, before: ProjectTaskRow, after: ProjectTaskRow, projectName: string, workflow: ProjectWorkflow): Task | null {
  const next: Task & ProjectionMarks = toTask(personal);
  const done = isDoneStatus(workflow, after.statusId);
  next.title = after.title;
  next.priority = after.priority;
  if (projectName) next.project = projectName;
  if (after.due) next.deadline = after.due;
  else delete next.deadline;
  if (personal.date === before.due) next.date = after.due;
  if (personal.durationMinutes === minutes(before.estimateHours)) next.durationMinutes = minutes(after.estimateHours);
  next.status = done ? "done" : "open";
  if (done) {
    if (after.completedAt) next.completedAt = after.completedAt;
  } else delete next.completedAt;
  return JSON.stringify(next) === JSON.stringify(toTask(personal)) ? null : next;
}

export interface ProjectionWrites {
  changes: TaskChange[];
}

/** Creates the projection (project side create / import / restore without a stored snapshot). */
export async function createProjection(kit: Kit, row: ProjectTaskRow, projectName: string, workflow: ProjectWorkflow, now: number, emit: EmitOp, writes: ProjectionWrites): Promise<TaskRow> {
  const created = await putTaskCreate(kit.db, buildProjection(row, projectName, workflow), now, emit);
  writes.changes.push({ before: null, after: created });
  return created;
}

/** Updates the projection for a project-side change; creates it when it is missing (self-heal). */
export async function followProjection(kit: Kit, before: ProjectTaskRow, after: ProjectTaskRow, projectName: string, workflow: ProjectWorkflow, now: number, emit: EmitOp, writes: ProjectionWrites): Promise<void> {
  const personal = await tasksOf(kit.db).get(after.id);
  if (!personal) {
    await createProjection(kit, after, projectName, workflow, now, emit, writes);
    return;
  }
  const next = projectedChange(personal, before, after, projectName, workflow);
  if (!next) return;
  const stored = await putTaskUpdate(kit.db, personal, next, now, emit);
  writes.changes.push({ before: personal, after: stored });
}

/** Runs the OTHER coupling parts (block follow, goals) for the projection rows this transaction changed. */
export async function followOtherParts(kit: Kit, writes: ProjectionWrites, now: number, emit: EmitOp, snapshot?: TaskSnapshot): Promise<void> {
  if (writes.changes.length === 0 || !kit.coupling?.afterTaskWrite) return;
  await kit.coupling.afterTaskWrite({ db: kit.db, changes: writes.changes, now, emit, ...(snapshot ? { snapshot } : {}) });
}

/** Deletes a projection row like repos/tasks remove: row gone, tombstone `{entityType:"task", rev}`, delete op with baseRev. */
export async function deleteProjection(db: LocalDb, personal: TaskRow, now: number, emit: EmitOp): Promise<void> {
  await tasksOf(db).delete(personal.id);
  await tombstonesOf(db).put({ id: personal.id, entityType: "task", deletedAt: now, updatedAt: now, rev: personal.rev });
  emit({ entityType: "task", entityId: personal.id, op: "delete", baseRev: personal.rev, payload: { id: personal.id } } satisfies OutboxOp);
}

/**
 * Brings a projection back with its old id; the rev continues from the tombstone (history stays monotonic). putTaskCreate
 * stores rev 1 and emits the create op; the stored rev is then lifted past the tombstone's, as repos/tasks restore does.
 */
export async function restoreProjection(db: LocalDb, task: Task, now: number, emit: EmitOp): Promise<TaskRow> {
  const tombstone = await tombstonesOf(db).get(task.id);
  const created = await putTaskCreate(db, task, now, emit);
  if (!tombstone) return created;
  const lifted: TaskRow = { ...created, rev: tombstone.rev + 1 };
  await tasksOf(db).put(lifted);
  await tombstonesOf(db).delete(task.id);
  return lifted;
}

// ── project row delete / restore (shared by remove, import undo, Project delete, Personal-side delete) ──

export interface RemovedTask {
  row: ProjectTaskRow;
  personal: TaskRow | undefined;
}

/**
 * Deletes ProjectTasks (and, unless `personalGone`, their projections) with tombstones and delete ops. `blocks` are the
 * timeline blocks that follow the projections, kept in the tombstone for Undo.
 */
export async function deleteTasks(kit: Kit, rows: readonly ProjectTaskRow[], reason: ProjectTaskTombstone["reason"], now: number, emit: EmitOp, opts: { personalGone?: boolean } = {}): Promise<void> {
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  const personals = new Map((await tasksOf(kit.db).bulkGet(ids)).flatMap((row) => (row ? [[row.id, row] as const] : [])));
  const blocks: TimeBlock[] = opts.personalGone ? [] : ((await kit.coupling?.blocksOfTasks?.(kit.db, ids)) ?? []);
  const writes: ProjectionWrites = { changes: [] };
  for (const row of rows) {
    const personal = opts.personalGone ? undefined : personals.get(row.id);
    await taskRows(kit.db).delete(row.id);
    await taskTombstones(kit.db).put({
      id: row.id,
      projectId: row.projectId,
      deletedAt: now,
      updatedAt: now,
      rev: row.rev,
      reason,
      row: structuredClone(row),
      personal: personal ? toTask(personal) : null,
      personalRev: personal?.rev ?? 0,
      blocks: blocks.filter((block) => block.taskId === row.id).map((block) => structuredClone(block)),
    });
    emit({ entityType: "projectTask", entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id } });
    if (personal) {
      await deleteProjection(kit.db, personal, now, emit);
      writes.changes.push({ before: personal, after: null });
    }
  }
  await followOtherParts(kit, writes, now, emit);
}

/** Puts tombstoned ProjectTasks back (rev continues from the tombstone). Returns the restored ids. */
export async function restoreTasks(kit: Kit, tombstones: readonly ProjectTaskTombstone[], projectName: string, workflow: ProjectWorkflow, now: number, emit: EmitOp): Promise<string[]> {
  const restored: string[] = [];
  const writes: ProjectionWrites = { changes: [] };
  const snapshot = { tasks: [] as Task[], blocks: [] as TimeBlock[], positions: [] as number[] };
  for (const tombstone of tombstones) {
    if (await taskRows(kit.db).get(tombstone.id)) continue; // exists again: skipped
    const row: ProjectTaskRow = { ...structuredClone(tombstone.row), rev: tombstone.rev + 1, updatedAt: now };
    await taskRows(kit.db).put(row);
    await taskTombstones(kit.db).delete(tombstone.id);
    emit({ entityType: "projectTask", entityId: row.id, op: "create", payload: taskPayload(row) });
    const existing = await tasksOf(kit.db).get(row.id);
    if (!existing) {
      const personal = tombstone.personal ?? buildProjection(row, projectName, workflow);
      // The project name may have changed while the task was deleted.
      const task: Task = { ...structuredClone(personal), ...(projectName ? { project: projectName } : {}) };
      const stored = await restoreProjection(kit.db, task, now, emit);
      writes.changes.push({ before: null, after: stored });
      snapshot.tasks.push(task);
      snapshot.blocks.push(...tombstone.blocks);
    }
    restored.push(row.id);
  }
  await followOtherParts(kit, writes, now, emit, snapshot);
  return restored;
}

/** Names of a project's projections for rename. */
export async function renameProjectProjectionsInTx(db: LocalDb, ctx: LocalRepoContext, projectId: string, name: string, emit: EmitOp): Promise<number> {
  const rows = await taskRows(db).where("projectId").equals(projectId).toArray();
  let changed = 0;
  for (const row of rows) {
    const personal = await tasksOf(db).get(row.id);
    if (!personal || (personal as Task).project === name) continue;
    const next: Task = { ...toTask(personal), project: name };
    await putTaskUpdate(db, personal, next, ctx.clock(), emit);
    changed += 1;
  }
  return changed;
}
