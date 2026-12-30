/*
 * LABEL and CHECKLIST, plus the small helpers every adapter that depends on a TASK shares.
 *
 * Labels: the visible truth on a task is its `labels` names. A name without a label row ("free text") is offered to the
 * server as a label under the local id "name:<lowercase>"; a row is created only when the server's state is written.
 *
 * Checklist: the server item's revision is the TASK revision and every checklist command bumps it, so only one command
 * per task is sent per round (`taskBusy`). Local id = "<taskId>/<itemId>".
 */
import Dexie from "dexie";
import type { Subtask, Task } from "@/data/domain";
import type { LocalDb } from "../../db";
import { tasksTable, type TaskRow } from "../../repos/shared/task-rows";
import type { LabelRow } from "../../repos/tasks/labels-repo";
import { UUID, joinKey } from "../ctx";
import { idsTable, opsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields, Ref } from "../types";

/** An id the server deleted stays used: something brought back on this device is created under a new one. */
export const freshIfDeleted = (serverDeleted: boolean) => (serverDeleted ? { resourceId: crypto.randomUUID() } : {});

/**
 * A natural key (a week, a label name) taken again after a deletion arrives under a new server id at revision 1. The
 * deleted record's higher revision would make that look old, so it is forgotten first.
 */
export async function forgetDeleted(db: LocalDb, type: string, localId: string): Promise<void> {
  const record = await recordOf(db, type, localId);
  if (!record?.deleted || record.shadow) return;
  await recordsTable(db).delete(record.key);
  await idsTable(db).delete(record.localKey);
}

/**
 * The record of a queued create that chose `serverId` itself (something brought back after a deletion): a pull that
 * runs before the lost answer is resent must find it, not make a second row.
 */
export async function queuedLocalId(db: LocalDb, type: string, serverId: string): Promise<string | null> {
  const op = (await opsTable(db).toArray()).find((o) => o.type === type && (JSON.parse(o.bytes || "{}") as { resourceId?: string }).resourceId === serverId);
  return op ? ((await recordsTable(db).get(op.recordKey))?.localId ?? null) : null;
}

/** A `requires` entry that is never on the server: the command is built in a later round or cycle. */
export const WAIT = (localId: string): Ref => ({ type: "WAIT", localId });

export const recordOf = (db: LocalDb, type: string, localId: string) => recordsTable(db).where("localKey").equals(joinKey(type, localId)).first();
export const recordsUnder = (db: LocalDb, type: string, prefix: string) => recordsTable(db).where("localKey").startsWith(joinKey(type, prefix)).toArray();

export async function isProjectTask(db: LocalDb, id: string, row: TaskRow | undefined): Promise<boolean> {
  if ((row as { projectTaskId?: string } | undefined)?.projectTaskId) return true;
  return !!(await db.table("projectTasks").get(id)) || !!(await db.table("projectTaskTombstones").get(id));
}

/** The newest server revision known for a task (checklist results carry it before the TASK is pulled again). */
export async function taskRev(db: LocalDb, taskId: string): Promise<number> {
  const own = (await recordOf(db, "TASK", taskId))?.rev ?? 0;
  return Math.max(own, ...(await recordsUnder(db, "CHECKLIST", `${taskId}/`)).map((r) => r.rev));
}

/**
 * The server holds this task as the master of a repeating series: it takes changes only through TASK_MASTER_*
 * commands. `serverData` = the newest TASK state, when the caller has it.
 */
export async function isSeriesMaster(ctx: AdapterCtx, taskId: string, serverData?: unknown): Promise<boolean> {
  const record = serverData === undefined ? await recordOf(ctx.db, "TASK", taskId) : undefined;
  const data = (serverData ?? record?.shadow?.data ?? record?.baseData) as { recurrence?: { role?: string } | null } | null | undefined;
  if (data?.recurrence?.role === "MASTER") return true;
  for (const own of await ctx.db.table<{ id: string }, string>("taskRecurrences").where("taskId").equals(taskId).toArray()) if ((await ctx.rev("RECURRENCE", own.id)) > 0) return true;
  return false;
}

/** A request that changes this task's revision is queued and not answered yet. */
export async function taskBusy(db: LocalDb, taskId: string): Promise<boolean> {
  const keys = [await recordOf(db, "TASK", taskId), ...(await recordsUnder(db, "CHECKLIST", `${taskId}/`))].flatMap((r) => (r ? [r.key] : []));
  if (!keys.length) return false;
  return (await opsTable(db).where("recordKey").anyOf(keys).filter((op) => op.state === "pending").count()) > 0;
}

/** What a command that names a task at its revision must wait for. */
export async function taskRequires(db: LocalDb, taskId: string): Promise<Ref[]> {
  return [{ type: "TASK", localId: taskId }, ...((await taskBusy(db, taskId)) ? [WAIT(taskId)] : [])];
}

/** Stores a task changed by sync; the local revision moves only when something the person sees changed. */
export async function putSyncedTask(ctx: AdapterCtx, stored: TaskRow, next: TaskRow): Promise<void> {
  if (JSON.stringify(stored) === JSON.stringify(next)) return;
  next.rev = stored.rev + 1;
  next.updatedAt = ctx.now();
  next.done = next.status === "done" ? 1 : 0;
  await tasksTable(ctx.db).put(next);
}

// ── labels ─────────────────────────────────────────────────────────────────────────────────────────────────────

const labels = (db: LocalDb) => db.table<LabelRow, string>("taskLabels");
const labelTombstones = (db: LocalDb) => db.table<{ id: string; entityType: "taskLabel"; deletedAt: number; updatedAt: number; rev: number }, string>("taskLabelTombstones");
const lower = (name: string) => name.trim().toLocaleLowerCase("en");
const NAME = "name:";

const rowByName = async (db: LocalDb, name: string) => (await labels(db).toArray()).find((row) => lower(row.name) === lower(name));
const carriers = async (db: LocalDb, name: string) => (await tasksTable(db).toArray()).filter((task) => task.labels?.some((label) => lower(label) === lower(name)));

/** Adapter local id of the label a task calls `name`. */
export async function labelLocalId(db: LocalDb, name: string): Promise<string> {
  const row = await rowByName(db, name);
  if (!row) return NAME + lower(name);
  const mapped = await idsTable(db).where("server").equals(joinKey("LABEL", row.id)).first();
  return mapped ? mapped.key.slice("LABEL|".length) : row.id;
}

/**
 * Tasks the server holds under this label row. A change of the label can leave a task with only the old name as text
 * (the local repository renames a task's label only when it has the details), so those tasks are compared again.
 */
export async function tasksUnderLabel(db: LocalDb, rowId: string): Promise<string[]> {
  const mapped = await idsTable(db).get(joinKey("LABEL", rowId));
  const serverId = mapped ? mapped.server.slice("LABEL|".length) : rowId;
  return (await recordsTable(db).where("type").equals("TASK").toArray())
    .filter((r) => (r.base as { labelIds?: string[] } | null)?.labelIds?.includes(serverId))
    .map((r) => r.localId);
}

export async function labelServerId(ctx: AdapterCtx, localId: string): Promise<string> {
  // A preview reads inside a read-only transaction: nothing can be allocated there (and nothing can match anyway).
  if (localId.startsWith(NAME) && Dexie.currentTransaction?.mode === "readonly" && !(await idsTable(ctx.db).get(joinKey("LABEL", localId)))) return localId;
  return ctx.serverId("LABEL", localId);
}

/** The `labels` / `labelDetails` of a task holding exactly these server labels; null = a label is not here yet. */
export async function labelsOfTask(ctx: AdapterCtx, serverIds: string[], stored: TaskRow | undefined): Promise<{ names: string[]; details: NonNullable<Task["labelDetails"]> } | null> {
  const wanted = new Map<string, { name: string; row?: LabelRow }>();
  for (const serverId of serverIds) {
    const localId = await ctx.localId("LABEL", serverId);
    const row = await labels(ctx.db).get(localId.startsWith(NAME) ? serverId : localId);
    if (!row && !localId.startsWith(NAME)) return null;
    const name = row?.name ?? stored?.labels?.find((label) => lower(label) === localId.slice(NAME.length)) ?? localId.slice(NAME.length);
    wanted.set(lower(name), { name, ...(row ? { row } : {}) });
  }
  // The device's own order and spelling stay.
  const names = (stored?.labels ?? []).filter((label) => wanted.has(lower(label)));
  for (const [key, value] of wanted) if (!names.some((label) => lower(label) === key)) names.push(value.name);
  const details = names.flatMap((label) => {
    const row = wanted.get(lower(label))!.row;
    return row ? [{ id: row.id, name: row.name, color: row.color, archivedAt: row.archivedAt }] : [];
  });
  return { names, details };
}

/** Rewrites every task that shows `oldName` (renamed, recoloured or, with null, removed). */
async function relabelTasks(ctx: AdapterCtx, oldName: string, row: LabelRow | null): Promise<void> {
  for (const stored of await carriers(ctx.db, oldName)) {
    const next = structuredClone(stored);
    const names = (next.labels ?? []).flatMap((label) => (lower(label) !== lower(oldName) ? [label] : row ? [row.name] : []));
    const details = (next.labelDetails ?? []).filter((d) => lower(d.name) !== lower(oldName) && d.id !== row?.id);
    if (row) details.push({ id: row.id, name: row.name, color: row.color, archivedAt: row.archivedAt });
    if (names.length) next.labels = [...new Set(names)];
    else delete next.labels;
    if (details.length) next.labelDetails = details;
    else delete next.labelDetails;
    await putSyncedTask(ctx, stored, next);
  }
}

type LabelFields = { name: string; color: string | null; archived: boolean };

export const labelAdapter: EntityAdapter<LabelFields> = {
  type: "LABEL",
  order: 25,
  space: "personal",
  tables: ["taskLabels", "taskLabelTombstones", "tasks", "projectTasks", "projectTaskTombstones"],
  important: ["name", "color", "archived"],
  text: [],
  outbox: {
    taskLabel: async (op, db) => {
      const mapped = await idsTable(db).where("server").equals(joinKey("LABEL", op.entityId)).first();
      const names = (await tasksTable(db).bulkGet(await tasksUnderLabel(db, op.entityId))).flatMap((task) => task?.labels ?? []);
      return [mapped ? mapped.key.slice("LABEL|".length) : op.entityId, ...(await Promise.all(names.map((name) => labelLocalId(db, name))))];
    },
    // A label named on a task may exist nowhere else yet.
    task: async (op, db) => {
      const task = await tasksTable(db).get(op.entityId);
      if (!task) return [];
      return Promise.all((task.labels ?? []).map((name) => labelLocalId(db, name)));
    },
  },
  async listLocal(ctx) {
    const ids = new Set<string>();
    for (const row of await labels(ctx.db).toArray()) ids.add(await labelLocalId(ctx.db, row.name));
    for (const task of await tasksTable(ctx.db).toArray()) {
      for (const name of task.labels ?? []) ids.add(await labelLocalId(ctx.db, name));
    }
    return [...ids];
  },
  async read(ctx, localId) {
    const virtual = localId.startsWith(NAME);
    const rowId = virtual ? (await idsTable(ctx.db).get(joinKey("LABEL", localId)))?.server.slice("LABEL|".length) : localId;
    const row = rowId ? await labels(ctx.db).get(rowId) : undefined;
    const record = await recordOf(ctx.db, "LABEL", localId);
    const base = record?.base as LabelFields | null | undefined;
    if (!row) {
      if (rowId && (await labelTombstones(ctx.db).get(rowId))) return { fields: null };
      if (!virtual) return null;
      // A name that no task shows any more is not a deletion of the label.
      if (base) return { fields: base };
      const name = (await carriers(ctx.db, localId.slice(NAME.length)))[0]?.labels?.find((label) => lower(label) === localId.slice(NAME.length));
      return name ? { fields: { name: name.trim(), color: null, archived: false } } : null;
    }
    const fields = { name: row.name.trim(), color: row.color, archived: row.archivedAt !== null };
    const requires: Ref[] = [];
    // The server refuses to put an archived label on a task: assignments go first.
    if (fields.archived && record?.rev && base && !base.archived) {
      for (const task of await carriers(ctx.db, row.name)) {
        const assigned = ((await recordOf(ctx.db, "TASK", task.id))?.base as { labelIds?: string[] } | null | undefined)?.labelIds;
        if (!assigned?.includes(record.id) && !(await isProjectTask(ctx.db, task.id, task))) requires.push(WAIT(localId));
      }
    }
    return { fields, requires };
  },
  async localIdOf(ctx, serverId, data) {
    const value = data as { name: string } | null;
    if (!value || (await labels(ctx.db).get(serverId)) || (await ctx.localId("LABEL", serverId)) !== serverId) return null;
    const localId = await labelLocalId(ctx.db, value.name);
    await forgetDeleted(ctx.db, "LABEL", localId);
    if (localId.startsWith(NAME)) return (await carriers(ctx.db, value.name)).length ? localId : null;
    return (await ctx.rev("LABEL", localId)) ? null : localId;
  },
  // Two local ids of one server label. When the other one is only a name, the row the person made moves under it.
  async merge(ctx, from, into) {
    if (from.startsWith(NAME)) return;
    const row = await labels(ctx.db).get(from);
    if (!row) return;
    await labels(ctx.db).delete(from);
    if (!into.startsWith(NAME)) return;
    const id = await ctx.serverId("LABEL", into);
    if (!(await labels(ctx.db).get(id))) await labels(ctx.db).put({ ...row, id });
    for (const stored of await carriers(ctx.db, row.name)) {
      const task = structuredClone(stored);
      task.labelDetails = task.labelDetails?.map((d) => (d.id === from ? { ...d, id } : d));
      if (task.labelDetails) await putSyncedTask(ctx, stored, task);
    }
  },
  toFields(_ctx, data) {
    const label = data as { name: string; color: string | null; archivedAt: string | null };
    return { name: label.name, color: label.color ? label.color.toLowerCase() : null, archived: label.archivedAt !== null };
  },
  command(_ctx, { desired, server, serverDeleted }): Command | null {
    if (!desired) return server ? { operation: "LABEL_DELETE", body: {} } : null;
    if (!server) return { operation: "LABEL_CREATE", ...freshIfDeleted(serverDeleted), baseRevision: 0, body: { name: desired.name, color: desired.color } };
    const body: Fields = {};
    for (const key of ["name", "color", "archived"] as const) if (desired[key] !== server[key]) body[key] = desired[key];
    return Object.keys(body).length ? { operation: "LABEL_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const value = data as { createdAt: string; archivedAt: string | null; revision: number };
    const rowId = localId.startsWith(NAME) ? await ctx.serverId("LABEL", localId) : localId;
    const stored = await labels(ctx.db).get(rowId);
    const row: LabelRow = {
      createdAt: value.createdAt,
      ...stored,
      id: rowId,
      name: fields.name,
      color: fields.color,
      archivedAt: fields.archived ? (stored?.archivedAt ?? value.archivedAt) : null,
      revision: (stored?.rev ?? 0) + 1,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    };
    await labels(ctx.db).put(row);
    await labelTombstones(ctx.db).delete(rowId);
    await relabelTasks(ctx, stored?.name ?? (localId.startsWith(NAME) ? localId.slice(NAME.length) : row.name), row);
  },
  async remove(ctx, localId, removed) {
    const rowId = localId.startsWith(NAME) ? await ctx.serverId("LABEL", localId) : localId;
    const row = await labels(ctx.db).get(rowId);
    await relabelTasks(ctx, row?.name ?? localId.slice(NAME.length), null);
    if (!row) return;
    await labels(ctx.db).delete(rowId);
    if (!removed) await labelTombstones(ctx.db).put({ id: rowId, entityType: "taskLabel", deletedAt: ctx.now(), updatedAt: ctx.now(), rev: row.rev });
  },
};

// ── checklist ──────────────────────────────────────────────────────────────────────────────────────────────────

type ItemFields = { taskId: string; title: string; done: boolean; position: number };

export const splitItem = (localId: string) => {
  const at = localId.indexOf("/");
  return { taskId: localId.slice(0, at), itemId: localId.slice(at + 1) };
};
const COPIED = /:c(\d+)$/;

/** Positions for the local list: the server's stay while they still increase, so one removal does not move the rest. */
async function positions(db: LocalDb, taskId: string, list: Subtask[]): Promise<number[]> {
  const known = new Map<string, number>();
  for (const record of await recordsUnder(db, "CHECKLIST", `${taskId}/`)) {
    const state = record.base as ItemFields | null;
    if (state) known.set(splitItem(record.localId).itemId, state.position);
  }
  const out: number[] = [];
  let last = -1;
  for (const item of list) {
    const own = known.get(item.id);
    last = own !== undefined && own > last ? own : last + 1;
    out.push(last);
  }
  return out;
}

function setChecklist(task: TaskRow, list: Subtask[]): void {
  if (list.length) {
    task.checklist = list;
    task.subtasks = { done: list.filter((i) => i.done).length, total: list.length };
  } else {
    delete task.checklist;
    delete task.subtasks;
  }
}

/** The checklist of a task that sync creates on this device, from the items already received. */
export async function receivedChecklist(db: LocalDb, taskId: string): Promise<Subtask[]> {
  return (await recordsUnder(db, "CHECKLIST", `${taskId}/`))
    .flatMap((r) => (r.base && !r.deleted ? [{ id: splitItem(r.localId).itemId, ...(r.base as ItemFields) }] : []))
    .sort((a, b) => a.position - b.position)
    .map((i) => ({ id: i.id, title: i.title, done: i.done }));
}

export const checklistAdapter: EntityAdapter<ItemFields> = {
  type: "CHECKLIST",
  // A series master's items were not sent before.
  version: 2,
  order: 35,
  space: "personal",
  tables: ["tasks", "projectTasks", "projectTaskTombstones", "taskRecurrences", "syncOps"],
  important: ["title", "done"],
  text: [],
  outbox: {
    task: async (op, db) => {
      const task = await tasksTable(db).get(op.entityId);
      // A deleted task keeps its items on the server (it can be restored).
      if (!task || (await isProjectTask(db, task.id, task))) return [];
      const ids = new Set((task.checklist ?? []).map((item) => `${task.id}/${item.id}`));
      for (const record of await recordsUnder(db, "CHECKLIST", `${task.id}/`)) ids.add(record.localId);
      return [...ids];
    },
  },
  async listLocal(ctx) {
    const ids: string[] = [];
    for (const task of await tasksTable(ctx.db).toArray())
      if (!(await isProjectTask(ctx.db, task.id, task))) for (const item of task.checklist ?? []) ids.push(`${task.id}/${item.id}`);
    return ids;
  },
  async read(ctx, localId) {
    const { taskId, itemId } = splitItem(localId);
    const task = await tasksTable(ctx.db).get(taskId);
    const base = (await recordOf(ctx.db, "CHECKLIST", localId))?.base as ItemFields | null | undefined;
    if (!task) return base ? { fields: base } : null;
    if (await isProjectTask(ctx.db, taskId, task)) return null;
    const list = task.checklist ?? [];
    const index = list.findIndex((item) => item.id === itemId);
    const requires = await taskRequires(ctx.db, taskId);
    if (index < 0) return base ? { fields: null, requires } : null;
    const item = list[index]!;
    return {
      fields: { taskId: await ctx.serverId("TASK", taskId), title: item.title.trim(), done: item.done, position: (await positions(ctx.db, taskId, list))[index]! },
      requires,
    };
  },
  async localIdOf(ctx, serverId, data) {
    const value = data as { taskId: string; position: number; title: string } | null;
    if (!value) return null;
    const queued = await queuedLocalId(ctx.db, "CHECKLIST", serverId);
    if (queued) return queued;
    const taskId = await ctx.localId("TASK", value.taskId);
    // The server's copy of a repeating task's item is the one this device made at the same place. Positions differ once
    // an item of the series was removed, so the title alone decides then (among the copies no server item took yet).
    const list = (await tasksTable(ctx.db).get(taskId))?.checklist ?? [];
    let own = list.find((item) => item.id === serverId);
    if (!own) {
      const free: Subtask[] = [];
      for (const item of list) {
        if (!COPIED.test(item.id) || item.title.trim() !== value.title) continue;
        const record = await recordOf(ctx.db, "CHECKLIST", `${taskId}/${item.id}`);
        if (!record || (!record.rev && !record.shadow)) free.push(item);
      }
      own = free.find((item) => Number(COPIED.exec(item.id)![1]) === value.position) ?? free[0];
    }
    if (own && own.id !== serverId && (await ctx.rev("CHECKLIST", `${taskId}/${own.id}`))) return `${taskId}/${serverId}`;
    return `${taskId}/${own?.id ?? serverId}`;
  },
  /** An untouched copy takes the server's state on first contact. */
  async pristine(ctx, localId) {
    const { taskId, itemId } = splitItem(localId);
    const item = (await tasksTable(ctx.db).get(taskId))?.checklist?.find((i) => i.id === itemId);
    return !!item && COPIED.test(itemId) && !item.done;
  },
  toFields(_ctx, data) {
    const item = data as { taskId: string; title: string; completed: boolean; position: number };
    return { taskId: item.taskId, title: item.title, done: item.completed, position: item.position };
  },
  async command(ctx, { localId, desired, server, serverDeleted }): Promise<Command | null> {
    const { taskId, itemId } = splitItem(localId);
    if (!desired && !server) return null;
    const parentId = (desired ?? server)!.taskId;
    const baseRevision = await taskRev(ctx.db, taskId);
    const master = (await isSeriesMaster(ctx, taskId)) ? "TASK_MASTER_" : "";
    if (!desired) return { operation: `${master}CHECKLIST_DELETE`, parentId, baseRevision, body: {} };
    if (!server) {
      // Items of a repeating task's occurrence are created by the server from the series; they arrive by pull.
      if (COPIED.test(itemId)) return null;
      const resourceId = serverDeleted ? crypto.randomUUID() : UUID.test(itemId) ? itemId.toLowerCase() : await ctx.serverId("CHECKLIST_ITEM", itemId);
      return { operation: `${master}CHECKLIST_CREATE`, parentId, resourceId, baseRevision, body: { title: desired.title, position: desired.position } };
    }
    const body: Fields = {};
    if (desired.title !== server.title) body.title = desired.title;
    if (desired.done !== server.done) body.completed = desired.done;
    if (desired.position !== server.position) body.position = desired.position;
    return Object.keys(body).length ? { operation: `${master}CHECKLIST_PATCH`, parentId, baseRevision, body } : null;
  },
  async write(ctx, { localId, fields }) {
    const { taskId, itemId } = splitItem(localId);
    const stored = await tasksTable(ctx.db).get(taskId);
    // No such task here (deleted): the record keeps the item for a restore.
    if (!stored) return;
    const list = [...(stored.checklist ?? [])];
    const at = await positions(ctx.db, taskId, list);
    const rows = list.map((item, index) => ({ item, position: at[index]! })).filter((r) => r.item.id !== itemId);
    const next = { id: itemId, title: fields.title, done: fields.done };
    const old = list.findIndex((item) => item.id === itemId);
    // In place when the position is unchanged; otherwise where the server's position says.
    const index = old >= 0 && at[old] === fields.position ? old : rows.findIndex((r) => r.position >= fields.position);
    rows.splice(index < 0 ? rows.length : index, 0, { item: next, position: fields.position });
    const task = structuredClone(stored);
    setChecklist(task, rows.map((r) => r.item));
    await putSyncedTask(ctx, stored, task);
  },
  async remove(ctx, localId) {
    const { taskId, itemId } = splitItem(localId);
    const stored = await tasksTable(ctx.db).get(taskId);
    if (!stored?.checklist) return;
    const task = structuredClone(stored);
    setChecklist(task, task.checklist!.filter((item) => item.id !== itemId));
    await putSyncedTask(ctx, stored, task);
  },
};
