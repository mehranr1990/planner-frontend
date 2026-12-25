import type { ProjectTask } from "@/data/project-domain";
import type { LocalDb } from "../../../db";
import { commentRows, depRows, detailRows, taskRows, toProjectTask, type ProjectTaskRow, type TaskDerived } from "./rows";

/** blockedBy / subtasks / commentCount are derived on read from the detail, comment and dependency rows (they never touch the task revision). */
export async function deriveFor(db: LocalDb, projectId: string): Promise<(row: ProjectTaskRow) => TaskDerived> {
  const [liveIds, deps, details, comments] = await Promise.all([
    taskRows(db).where("projectId").equals(projectId).primaryKeys(),
    depRows(db).where("projectId").equals(projectId).toArray(),
    detailRows(db).where("projectId").equals(projectId).toArray(),
    commentRows(db).where("projectId").equals(projectId).toArray(),
  ]);
  const live = new Set(liveIds as string[]);
  const blocked = new Map<string, string[]>();
  for (const dep of deps) {
    // Links to deleted tasks (kept for Undo) and to milestones are not "blocked by a task".
    if (!live.has(dep.predecessorId) || !live.has(dep.successorId)) continue;
    blocked.set(dep.successorId, [...(blocked.get(dep.successorId) ?? []), dep.predecessorId]);
  }
  const subtasks = new Map(details.map((detail) => [detail.id, { done: detail.subtasks.filter((item) => item.done).length, total: detail.subtasks.length }]));
  const counts = new Map<string, number>();
  for (const comment of comments) counts.set(comment.taskId, (counts.get(comment.taskId) ?? 0) + 1);
  return (row) => ({ blockedBy: blocked.get(row.id) ?? [], subtasks: subtasks.get(row.id) ?? { done: 0, total: 0 }, commentCount: counts.get(row.id) ?? 0 });
}

export const WRITABLE_CAN: NonNullable<ProjectTask["can"]> = { edit: true, status: true, assign: false, delete: true };
export const READONLY_CAN: NonNullable<ProjectTask["can"]> = { edit: false, status: false, assign: false, delete: false };

export async function toTasks(db: LocalDb, projectId: string, rows: readonly ProjectTaskRow[], writable: boolean): Promise<ProjectTask[]> {
  const derive = await deriveFor(db, projectId);
  return rows.map((row) => toProjectTask(row, derive(row), writable ? WRITABLE_CAN : READONLY_CAN));
}

export const EMPTY_DERIVED: TaskDerived = { blockedBy: [], subtasks: { done: 0, total: 0 }, commentCount: 0 };
