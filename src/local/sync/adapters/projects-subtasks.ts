/*
 * A subtask is a title and a done mark inside its parent's detail row here, and a Project task with a parent on the
 * server. It is carried by the PROJECT_TASK adapter; whatever else the server holds for it is left as it is.
 */
import { detailRows, type ProjectTaskDetailRow } from "../../repos/projects/tasks/rows";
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
  if (!found) return base?.parentId ? { fields: null, projectLocalId: await projectOfParent(ctx, base.parentId) } : undefined;
  const { detail, item, index } = found;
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
    requires: [{ type: "PROJECT_TASK", localId: detail.id }],
  };
}

async function projectOfParent(ctx: AdapterCtx, parentId: string): Promise<string | null> {
  return (await detailRows(ctx.db).get(await ctx.localId("PROJECT_TASK", parentId)))?.projectId ?? null;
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
