/*
 * A subtask is a title and a done mark inside its parent's detail row here, and a Project task with a parent on the
 * server. It is carried by the PROJECT_TASK adapter; whatever else the server holds for it is left as it is.
 */
import { detailRows, taskRows, taskTombstones, type ProjectTaskDetailRow } from "../../repos/projects/tasks/rows";
import type { AdapterCtx, LocalRecord } from "../types";
import { gate, record } from "./projects-shared";
import type { TaskFields } from "./projects-work";

type Item = { id: string; title: string; done: boolean };
type Detail = ProjectTaskDetailRow;

export async function findSubtask(ctx: AdapterCtx, id: string): Promise<{ detail: Detail; item: Item; index: number } | null> {
  for (const detail of await detailRows(ctx.db).toArray()) {
    const index = detail.subtasks.findIndex((item) => item.id === id);
    if (index >= 0) return { detail, item: detail.subtasks[index]!, index };
  }
  return null;
}

export const subtaskIds = async (ctx: AdapterCtx) => (await detailRows(ctx.db).toArray()).flatMap((detail) => detail.subtasks.map((item) => item.id));

export async function readSubtask(ctx: AdapterCtx, id: string): Promise<LocalRecord<TaskFields> | null | undefined> {
  const found = await findSubtask(ctx, id);
  const base = (await record(ctx, "PROJECT_TASK", id))?.base as TaskFields | null | undefined;
  if (!found) return base?.parentId ? goneSubtask(ctx, base) : undefined;
  const { detail, item, index } = found;
  // Its detail row outlives a deleted parent: the subtask went with it.
  if (!(await taskRows(ctx.db).get(detail.id)) && (await taskTombstones(ctx.db).get(detail.id))?.reason === "task") return base?.parentId ? goneSubtask(ctx, base) : null;
  const stop = await gate<TaskFields>(ctx, detail.projectId);
  if (stop !== undefined) return stop;
  const status = item.done ? "DONE" : base && base.status !== "DONE" ? base.status : "OPEN";
  return {
    fields: {
      ...(base ?? { description: null, priority: "NONE", estimatedMinutes: null, phaseId: null, milestoneId: null, due: null, start: null, date: null, time: null }),
      title: item.title.trim(),
      status,
      position: index,
      parentId: await ctx.serverId("PROJECT_TASK", detail.id),
    },
    projectLocalId: detail.projectId,
    // An Undo restores the parent first: the server refuses a subtask under a deleted one.
    requires: [{ type: "PROJECT_TASK", localId: detail.id }, ...((await record(ctx, "PROJECT_TASK", detail.id))?.deleted ? [{ type: "BUSY", localId: id }] : [])],
  };
}

/**
 * No detail row lists it. That is a deletion only when the person took it off a parent that is still here, or deleted
 * the parent task itself; rows purged, or gone with their Project, read as the server has them.
 */
async function goneSubtask(ctx: AdapterCtx, base: TaskFields): Promise<LocalRecord<TaskFields>> {
  const parentId = await ctx.localId("PROJECT_TASK", base.parentId!);
  const parent = await taskRows(ctx.db).get(parentId);
  const gone = parent ? undefined : await taskTombstones(ctx.db).get(parentId);
  const projectId = parent?.projectId ?? gone?.projectId;
  if (!projectId) return { fields: base };
  const stop = await gate<TaskFields>(ctx, projectId);
  if (stop) return stop;
  const deleted = parent ? !!(await detailRows(ctx.db).get(parentId)) : gone!.reason === "task";
  return stop === null || !deleted ? { fields: base } : { fields: null, projectLocalId: projectId };
}

export async function writeSubtask(ctx: AdapterCtx, localId: string, fields: TaskFields, projectId: string, parentLocalId: string): Promise<void> {
  const stored = await detailRows(ctx.db).get(parentLocalId);
  const item = { id: localId, title: fields.title, done: fields.status === "DONE" };
  const subtasks = [...(stored?.subtasks ?? [])];
  const at = subtasks.findIndex((other) => other.id === localId);
  if (at >= 0) subtasks.splice(at, 1);
  subtasks.splice(Math.min(fields.position, subtasks.length), 0, item);
  await detailRows(ctx.db).put({
    ...(stored ?? { id: parentLocalId, projectId, showInCalendar: true }),
    subtasks,
    rev: (stored?.rev ?? 0) + 1,
    updatedAt: ctx.now(),
  } as Detail);
}

export async function removeSubtask(ctx: AdapterCtx, id: string): Promise<void> {
  const found = await findSubtask(ctx, id);
  if (!found) return;
  const { detail } = found;
  await detailRows(ctx.db).put({ ...detail, subtasks: detail.subtasks.filter((item) => item.id !== id), rev: detail.rev + 1, updatedAt: ctx.now() });
}
