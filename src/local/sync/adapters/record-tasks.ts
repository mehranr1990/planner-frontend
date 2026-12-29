/*
 * The CLIENT_RECORD kinds of a Personal task: TASK (area, project name, manual order, own creation and completion
 * instants), TASK_NOTE, TASK_ACTIVITY and TASK_LINK. Personal copies of Project tasks are not covered here.
 */
import type { Task, TaskActivity, TaskLink, TaskNote } from "@/data/domain";
import type { LocalDb, OutboxRecord } from "../../db";
import { tasksTable, type TaskRow } from "../../repos/shared/task-rows";
import type { AdapterCtx, Fields, Ref } from "../types";
import { knownSlots, type RecordKind } from "./client-record";
import { WAIT, isProjectTask, putSyncedTask, recordOf } from "./task-links";

const TABLES = ["tasks", "tombstones", "projectTasks", "projectTaskTombstones"];
const task = {
  tables: TABLES,
  key: (ctx: AdapterCtx, target: string) => ctx.serverId("TASK", target),
  target: (ctx: AdapterCtx, key: string) => ctx.localId("TASK", key),
};
const outbox = (ids: (row: TaskRow) => string[]) => ({
  task: async (op: OutboxRecord, db: LocalDb) => {
    const row = await tasksTable(db).get(op.entityId);
    return !row || (await isProjectTask(db, row.id, row)) ? [] : ids(row);
  },
});
const personalRows = async (ctx: AdapterCtx) => {
  const out: TaskRow[] = [];
  for (const row of await tasksTable(ctx.db).toArray()) if (!(await isProjectTask(ctx.db, row.id, row))) out.push(row);
  return out;
};
const requiresTask = (target: string): Ref[] => [{ type: "TASK", localId: target }];
/** The task row is not here: deleted (nothing to write) or not arrived yet (wait). */
const absent = async (ctx: AdapterCtx, target: string) => !!(await recordOf(ctx.db, "TASK", target))?.deleted || !!(await ctx.db.table("tombstones").get(target));

type ServerTask = { createdAt?: string; completedAt?: string | null } | null;
async function serverTask(ctx: AdapterCtx, target: string): Promise<ServerTask> {
  const record = await recordOf(ctx.db, "TASK", target);
  return (record?.shadow && !record.shadow.deleted ? record.shadow.data : record?.baseData) as ServerTask;
}

const SHAPE = ["area", "project", "order", "createdAt", "completedAt", "serverCompletedAt"] as const;

export const taskRecordKind: RecordKind = {
  ...task,
  kind: "TASK",
  shape: SHAPE,
  important: ["area", "project", "order", "completedAt"],
  outbox: outbox((row) => [row.id]),
  keys: async (ctx) => (await personalRows(ctx)).map((row) => row.id),
  async read(ctx, { target, base }) {
    const row = await tasksTable(ctx.db).get(target);
    if (!row) return base ? { fields: base } : null;
    if (await isProjectTask(ctx.db, target, row)) return null;
    const server = await serverTask(ctx, target);
    const requires = requiresTask(target);
    const fields: Fields = {
      area: row.area ? JSON.stringify([row.area.id, row.area.name]) : null,
      project: row.project ?? null,
      order: row.order ?? null,
      // Only a stamp that differs from the server's own is this device's to tell.
      createdAt: row.createdAt && row.createdAt !== server?.createdAt ? row.createdAt : null,
      completedAt: null,
      serverCompletedAt: null,
    };
    const done = row.status === "done" ? row.completedAt : undefined;
    // Reopened and completed again elsewhere: the old refinement is over.
    const stale = !!done && base?.completedAt === done && !!base.serverCompletedAt && !!server?.completedAt && base.serverCompletedAt !== server.completedAt;
    if (done && done !== server?.completedAt && !stale) {
      fields.completedAt = done;
      fields.serverCompletedAt = server?.completedAt ?? null;
      // Sent once the server has the completion it refines.
      if (!server?.completedAt) requires.push(WAIT(target));
    }
    return { fields, requires };
  },
  async write(ctx, { target }, fields) {
    const stored = await tasksTable(ctx.db).get(target);
    if (!stored) return absent(ctx, target);
    const next = structuredClone(stored);
    if (typeof fields.area === "string") {
      const [id, name] = JSON.parse(fields.area) as [string, string];
      next.area = { id, name };
    } else delete next.area;
    if (typeof fields.project === "string") next.project = fields.project;
    else delete next.project;
    if (typeof fields.order === "number") next.order = fields.order;
    else delete next.order;
    if (typeof fields.createdAt === "string") next.createdAt = fields.createdAt;
    if (typeof fields.completedAt === "string") {
      const server = await serverTask(ctx, target);
      // The completion itself has not arrived yet.
      if (next.status !== "done" && server?.completedAt) return false;
      if (next.status === "done" && (!fields.serverCompletedAt || fields.serverCompletedAt === server?.completedAt)) next.completedAt = fields.completedAt;
    }
    await putSyncedTask(ctx, stored, next);
  },
};

/** One list kind over an array of the task row. */
function listKind<T extends { id: string }>(input: {
  kind: string;
  important: readonly string[];
  shape: readonly string[];
  items: (row: TaskRow) => T[] | undefined;
  set: (row: Task, items: T[]) => void;
  toFields: (ctx: AdapterCtx, item: T) => Promise<{ fields: Fields; requires?: Ref[] }>;
  toItem: (ctx: AdapterCtx, slot: string, fields: Fields) => Promise<T>;
  /** Puts a new item where the app would have. */
  insert: (items: T[], item: T) => T[];
}): RecordKind {
  const change = async (ctx: AdapterCtx, target: string, next: (items: T[]) => T[]) => {
    const stored = await tasksTable(ctx.db).get(target);
    if (!stored) return absent(ctx, target);
    const row = structuredClone(stored);
    input.set(row, next(input.items(row) ?? []));
    await putSyncedTask(ctx, stored, row);
    return true;
  };
  return {
    ...task,
    kind: input.kind,
    list: true,
    shape: input.shape,
    important: input.important,
    outbox: {
      task: async (op, db) => {
        const row = await tasksTable(db).get(op.entityId);
        if (!row || (await isProjectTask(db, row.id, row))) return [];
        const slots = new Set([...(input.items(row) ?? []).map((item) => item.id), ...(await knownSlots(db, input.kind, row.id))]);
        return [...slots].map((slot) => `${row.id}/${slot}`);
      },
    },
    async keys(ctx) {
      return (await personalRows(ctx)).flatMap((row) => (input.items(row) ?? []).map((item) => `${row.id}/${item.id}`));
    },
    async read(ctx, { target, slot, base }) {
      const row = await tasksTable(ctx.db).get(target);
      if (!row) return base ? { fields: base } : null;
      if (await isProjectTask(ctx.db, target, row)) return null;
      const item = input.items(row)?.find((entry) => entry.id === slot);
      if (!item) return base ? { fields: null } : null;
      const out = await input.toFields(ctx, item);
      return { fields: out.fields, requires: [...requiresTask(target), ...(out.requires ?? [])] };
    },
    async write(ctx, { target, slot }, fields) {
      const item = await input.toItem(ctx, slot, fields);
      return change(ctx, target, (items) => (items.some((entry) => entry.id === slot) ? items.map((entry) => (entry.id === slot ? item : entry)) : input.insert(items, item)));
    },
    async remove(ctx, { target, slot }) {
      await change(ctx, target, (items) => items.filter((entry) => entry.id !== slot));
    },
  };
}
const setOrDelete = <K extends "notes" | "activity" | "links">(row: Task, key: K, items: NonNullable<Task[K]>) => {
  if (items.length) row[key] = items;
  else delete row[key];
};

export const taskNoteKind = listKind<TaskNote>({
  kind: "TASK_NOTE",
  important: ["body"],
  shape: ["body", "createdAt"],
  items: (row) => row.notes,
  set: (row, items) => setOrDelete(row, "notes", items),
  toFields: async (_ctx, note) => ({ fields: { body: note.body, createdAt: note.createdAt } }),
  toItem: async (_ctx, id, fields) => ({ id, body: fields.body as string, createdAt: fields.createdAt as string }),
  // Oldest first, as the repository appends.
  insert: (items, item) => [...items, item].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
});

const ACTIVITY = ["kind", "at", "source", "time", "title", "priority", "fields"] as const;

export const taskActivityKind = listKind<TaskActivity>({
  kind: "TASK_ACTIVITY",
  important: [],
  shape: ACTIVITY,
  items: (row) => row.activity,
  set: (row, items) => setOrDelete(row, "activity", items),
  toFields: async (_ctx, entry) => ({ fields: Object.fromEntries(ACTIVITY.map((key) => [key, (entry as Fields)[key] ?? null])) }),
  toItem: async (_ctx, id, fields) => ({ id, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null && v !== undefined)) }) as TaskActivity,
  // Newest first (a later one also wins a tie of instants).
  insert: (items, item) => [item, ...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
});

const LINK = ["kind", "taskId", "title", "done", "date", "name", "sizeBytes", "label", "url"] as const;

export const taskLinkKind = listKind<TaskLink>({
  kind: "TASK_LINK",
  important: ["url", "label", "name", "taskId"],
  shape: LINK,
  items: (row) => row.links,
  set: (row, items) => setOrDelete(row, "links", items),
  async toFields(ctx, link) {
    const fields: Fields = Object.fromEntries(LINK.map((key) => [key, (link as Fields)[key] ?? null]));
    if (link.kind !== "blockedBy" && link.kind !== "blocks") return { fields };
    const other = await tasksTable(ctx.db).get(link.taskId);
    const project = await isProjectTask(ctx.db, link.taskId, other);
    const type = project ? "PROJECT_TASK" : "TASK";
    fields.taskId = await ctx.serverId(type, (other as { projectTaskId?: string } | undefined)?.projectTaskId ?? link.taskId);
    // No copy of a Project task's title: it would outlive the reader's access.
    if (project) fields.title = null;
    return { fields, requires: other && !project ? [{ type: "TASK", localId: link.taskId }] : [] };
  },
  async toItem(ctx, id, fields) {
    const item = { id, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null && v !== undefined)) } as Record<string, unknown>;
    if (item.kind === "blockedBy" || item.kind === "blocks") {
      const serverId = item.taskId as string;
      const own = await ctx.localId("TASK", serverId);
      const local = (await tasksTable(ctx.db).get(own)) ? own : await ctx.localId("PROJECT_TASK", serverId);
      item.taskId = local;
      item.title ??= ((await ctx.db.table("projectTasks").get(local)) as { title?: string } | undefined)?.title ?? "";
      if (fields.date === null) delete item.date;
    }
    return item as TaskLink;
  },
  // One order on every device: links carry no instant or position of their own (stays.ts names a list in another order).
  insert: (items, item) => [...items, item].sort((a, b) => a.id.localeCompare(b.id)),
});

export const taskRecordKinds: readonly RecordKind[] = [taskRecordKind, taskNoteKind, taskActivityKind, taskLinkKind];
