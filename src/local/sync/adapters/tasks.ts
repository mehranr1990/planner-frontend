/*
 * Personal TASK, RECURRENCE and TASK_OCCURRENCE. Project projections are excluded (the Project adapter owns them).
 * Labels are part of TASK (`labelIds`); checklist items are their own records (task-links.ts). Not wired: task
 * notes/links/activity, goal link, manual order, area/project (they stay on this device).
 */
import { localInstant, localParts } from "@/data/api/api-tasks-repository";
import type { Task } from "@/data/domain";
import type { LocalDb } from "../../db";
import type { OccurrenceRow, RecurrenceRow } from "../../repos/tasks/recurrence-repo";
import { occurrenceId, parseOccurrenceId } from "../../repos/tasks/recurrence-markers";
import { tasksTable, taskTombstonesTable, type TaskRow } from "../../repos/shared/task-rows";
import { same } from "../merge";
import type { AdapterCtx, Command, EntityAdapter, Ref } from "../types";
import { refillRecords } from "./client-record";
import { changed } from "./goals";
import { taskRecordKinds } from "./record-tasks";
import { WAIT, isProjectTask, isSeriesMaster, labelLocalId, labelServerId, labelsOfTask, receivedChecklist, recordOf, taskBusy, taskRev, tasksUnderLabel } from "./task-links";

const series = (db: LocalDb) => db.table<RecurrenceRow, string>("taskRecurrences");
const occurrences = (db: LocalDb) => db.table<OccurrenceRow, string>("taskRecurrenceOccurrences");

type TaskFields = {
  title: string;
  description: string | null;
  priority: string | null;
  energy: string | null;
  context: string | null;
  parentId: string | null;
  date: string | null;
  time: string | null;
  deadline: string | null;
  estimatedMinutes: number | null;
  category: string | null;
  status: "open" | "done";
  /** Server label ids, sorted. */
  labelIds: string[];
};

/**
 * The server refuses to link or plan a completed task, so a completion waits until the time blocks and day selections
 * made for the task have been sent.
 */
async function hasUnsentPlanning(db: LocalDb, taskId: string): Promise<boolean> {
  for (const block of await db.table<{ id: string }, string>("planBlocks").where("taskId").equals(taskId).toArray()) {
    const record = await recordOf(db, "TIME_BLOCK", block.id);
    if (record && !record.rev && !record.blocked && !record.waiting) return true;
  }
  const serverId = (await recordOf(db, "TASK", taskId))?.id;
  for (const day of await db.table<{ date: string; items: { taskId: string }[] }, string>("planDays").toArray()) {
    if (!day.items.some((item) => item.taskId === taskId)) continue;
    const record = await recordOf(db, "DAILY_PLAN", day.date);
    const sent = (record?.base as { items?: { taskId: string }[] } | null | undefined)?.items;
    if (record && !record.blocked && !record.waiting && !sent?.some((item) => item.taskId === serverId)) return true;
  }
  return false;
}

/** Labels and checklist of a task still to be sent: a series master takes no more of them once the series exists. */
async function masterUnsent(db: LocalDb, taskId: string): Promise<boolean> {
  if (await taskBusy(db, taskId)) return true;
  const task = await tasksTable(db).get(taskId);
  const sent = (await recordOf(db, "TASK", taskId))?.base as { labelIds?: string[] } | null | undefined;
  for (const name of task?.labels ?? []) {
    const label = await recordOf(db, "LABEL", await labelLocalId(db, name));
    if (!label || (!label.blocked && !sent?.labelIds?.includes(label.id))) return true;
  }
  for (const item of task?.checklist ?? []) {
    const record = await recordOf(db, "CHECKLIST", `${taskId}/${item.id}`);
    const state = record?.base as { title: string; done: boolean } | null | undefined;
    if (!record?.blocked && (!state || state.title !== item.title.trim() || state.done !== item.done)) return true;
  }
  return false;
}

/** A repeat made here that the server has not taken yet: it accepts only an open task, so a completion waits for it. */
async function hasUnsentSeries(db: LocalDb, taskId: string): Promise<boolean> {
  for (const own of await series(db).where("taskId").equals(taskId).toArray()) {
    if (own.retiredAt) continue;
    const record = await recordOf(db, "RECURRENCE", own.id);
    if (!record?.rev && !record?.blocked && !record?.keptLocal) return true;
  }
  return false;
}

const DUE_TIME = "23:59";
const MASTER_SCHEDULE = ["parentId", "date", "time", "deadline"];

function taskBody(fields: Partial<TaskFields>, full: TaskFields): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const has = (key: keyof TaskFields) => key in fields;
  if (has("title")) body.title = full.title;
  if (has("description")) body.description = full.description ? { format: "MARKDOWN", version: 1, content: full.description } : null;
  if (has("priority")) body.priority = full.priority ? full.priority.toUpperCase() : "NONE";
  if (has("energy")) body.energy = full.energy ? full.energy.toUpperCase() : null;
  if (has("context")) body.context = full.context;
  if (has("parentId")) body.parentTaskId = full.parentId;
  if (has("date")) body.scheduledDate = full.date;
  if (has("date") || has("time")) body.plannedStartAt = full.date && full.time ? localInstant(full.date, full.time) : null;
  if (has("deadline")) body.dueAt = full.deadline ? localInstant(full.deadline, DUE_TIME) : null;
  if (has("estimatedMinutes")) body.estimatedMinutes = full.estimatedMinutes;
  if (has("category")) body.category = full.category;
  return body;
}

/** A decision the person took about an occurrence; everything else follows its task. */
const decisionOf = (row: Pick<OccurrenceRow, "state" | "reason">): "SKIPPED" | "CANCELED" | null =>
  (row.state === "SKIPPED" || row.state === "CANCELED") && (row.reason === "USER_SKIP" || row.reason === "USER_CANCEL") ? row.state : null;

export const taskAdapter: EntityAdapter<TaskFields> = {
  type: "TASK",
  version: 4,
  order: 30,
  space: "personal",
  tables: ["tasks", "tombstones", "projectTasks", "projectTaskTombstones", "taskRecurrences", "taskRecurrenceOccurrences", "taskLabels", "planBlocks", "planDays", "syncOps"],
  important: ["title", "status", "date", "time", "deadline", "priority", "labelIds"],
  text: ["description"],
  async pristine(ctx, localId) {
    const row = await tasksTable(ctx.db).get(localId);
    if (!row?.recurrenceOccurrenceId || row.status !== "open") return false;
    return (await occurrences(ctx.db).get(row.recurrenceOccurrenceId))?.exception === false;
  },
  async untouchedCopy(ctx, data) {
    const value = data as { recurrence?: { seriesId: string; role: string; occurrenceDate: string | null } | null };
    const mark = value.recurrence;
    if (mark?.role !== "OCCURRENCE" || !mark.occurrenceDate) return false;
    const own = await series(ctx.db).get(await ctx.localId("RECURRENCE", mark.seriesId));
    const master = own && ((await recordOf(ctx.db, "TASK", own.taskId))?.base as TaskFields | null | undefined);
    if (!master) return false;
    // What the server's copy of the master carries; anything else was changed by somebody.
    const copy: TaskFields = { ...master, parentId: null, date: mark.occurrenceDate, deadline: mark.occurrenceDate, time: null, estimatedMinutes: null, category: null, status: "open" };
    return same(await taskAdapter.toFields(ctx, data), copy);
  },
  outbox: {
    task: async (op, db) => ((await isProjectTask(db, op.entityId, await tasksTable(db).get(op.entityId))) ? [] : [op.entityId]),
    taskLabel: (op, db) => tasksUnderLabel(db, op.entityId),
  },
  /**
   * An occurrence's server id is derived from the SERVER series id. When this device already has that occurrence under
   * its own series id it is the same task; found only through the series (never by title).
   */
  async localIdOf(ctx, serverId, data) {
    const mark = (data as { recurrence?: { seriesId: string; role: string; occurrenceDate: string | null } | null } | null)?.recurrence;
    if (!mark || mark.role !== "OCCURRENCE" || !mark.occurrenceDate || (await tasksTable(ctx.db).get(serverId))) return null;
    const own = await occurrences(ctx.db).get(occurrenceId(await ctx.localId("RECURRENCE", mark.seriesId), mark.occurrenceDate));
    return own?.taskId ?? null;
  },
  async listLocal(ctx) {
    const ids: string[] = [];
    for (const row of await tasksTable(ctx.db).toArray()) if (!(await isProjectTask(ctx.db, row.id, row))) ids.push(row.id);
    // Parents first, so a subtask's create finds its parent on the server.
    const parents = new Map((await tasksTable(ctx.db).bulkGet(ids)).map((r) => [r!.id, r!.parentTaskId ?? null]));
    const depth = (id: string, seen = 0): number => (seen < 20 && parents.get(id) ? 1 + depth(parents.get(id)!, seen + 1) : 0);
    return ids.sort((a, b) => depth(a) - depth(b));
  },
  async read(ctx, localId) {
    const row = await tasksTable(ctx.db).get(localId);
    if (await isProjectTask(ctx.db, localId, row)) return null;
    if (!row) {
      // A deletion both sides agreed on, restored elsewhere since: the old tombstone must not argue with it.
      const record = await recordOf(ctx.db, "TASK", localId);
      if (record?.deleted && record.shadow && !record.shadow.deleted) return null;
      return (await taskTombstonesTable(ctx.db).get(localId)) ? { fields: null } : null;
    }
    const requires: Ref[] = [];
    const labelIds: string[] = [];
    const record = await recordOf(ctx.db, "TASK", localId);
    for (const name of row.labels ?? []) {
      const label = await labelLocalId(ctx.db, name);
      labelIds.push(await labelServerId(ctx, label));
      // The create carries no labels, so it never waits for one.
      if (record?.rev) requires.push({ type: "LABEL", localId: label });
    }
    if (record?.rev && row.status === "done" && (record.base as TaskFields | null)?.status === "open" && (await hasUnsentPlanning(ctx.db, localId))) requires.push(WAIT(localId));
    if (record?.rev && row.status === "done" && (record.base as TaskFields | null)?.status === "open" && (await hasUnsentSeries(ctx.db, localId))) requires.push(WAIT(localId));
    if (row.parentTaskId) requires.push({ type: "TASK", localId: row.parentTaskId });
    if (row.recurrenceOccurrenceId) requires.push({ type: "TASK_OCCURRENCE", localId: row.recurrenceOccurrenceId });
    return {
      fields: {
        title: row.title.trim(),
        description: row.description || null,
        priority: row.priority ?? null,
        energy: row.energy ?? null,
        context: row.context ?? null,
        parentId: row.parentTaskId ? await ctx.serverId("TASK", row.parentTaskId) : null,
        date: row.date ?? null,
        time: row.date ? (row.time ?? null) : null,
        deadline: row.deadline ?? null,
        estimatedMinutes: row.durationMinutes ?? null,
        category: row.category ?? null,
        status: row.status,
        labelIds: [...new Set(labelIds)].sort(),
      },
      requires,
    };
  },
  toFields(_ctx, data) {
    const task = data as {
      title: string;
      description: { content: string } | null;
      priority: string;
      energy: string | null;
      context: string | null;
      parentTaskId: string | null;
      scheduledDate: string | null;
      plannedStartAt: string | null;
      dueAt: string | null;
      estimatedMinutes?: number | null;
      category?: string | null;
      status: string;
      labelIds?: string[];
    };
    const planned = task.plannedStartAt ? localParts(task.plannedStartAt) : null;
    const date = task.scheduledDate ?? planned?.day ?? null;
    return {
      title: task.title,
      description: task.description?.content || null,
      priority: task.priority === "NONE" ? null : task.priority.toLowerCase(),
      energy: task.energy ? task.energy.toLowerCase() : null,
      context: task.context ?? null,
      parentId: task.parentTaskId,
      date,
      time: planned && planned.day === date ? planned.time : null,
      deadline: task.dueAt ? localParts(task.dueAt).day : null,
      estimatedMinutes: task.estimatedMinutes ?? null,
      category: task.category ?? null,
      status: task.status === "DONE" ? "done" : "open",
      labelIds: [...(task.labelIds ?? [])].sort(),
    };
  },
  async command(ctx, { localId, desired, server, serverData, serverDeleted }): Promise<Command | null> {
    const row = await tasksTable(ctx.db).get(localId);
    if (!desired) {
      if (!server) return null;
      const mapping = await occurrences(ctx.db).where("taskId").equals(localId).first();
      return mapping && decisionOf(mapping) ? null : { operation: "TASK_DELETE", body: {} };
    }
    if (serverDeleted) return { operation: "TASK_RESTORE", body: {} };
    if (!server) {
      // Occurrence tasks are created by OCCURRENCE_ENSURE, never by TASK_CREATE.
      if (row?.recurrenceOccurrenceId) return null;
      const { status: _status, labelIds: _labels, ...rest } = desired;
      const body = Object.fromEntries(Object.entries(taskBody(rest, desired)).filter(([key, value]) => key === "title" || (value !== null && value !== "NONE")));
      return { operation: "TASK_CREATE", baseRevision: 0, body };
    }
    // A series master takes its changes through its own commands (the server refuses TASK_* with RECURRENCE_MASTER).
    const master = await isSeriesMaster(ctx, localId, serverData);
    const diff = changed(desired, server, ["status", "labelIds"]);
    if (diff && !master) return { operation: "TASK_PATCH", body: taskBody(diff, desired) };
    if (diff) {
      // Content and schedule of a master are two commands; the second goes in the next round.
      const content = Object.entries(diff).filter(([key]) => !MASTER_SCHEDULE.includes(key));
      return { operation: content.length ? "TASK_MASTER_PATCH" : "TASK_MASTER_SCHEDULE_PATCH", body: taskBody(content.length ? Object.fromEntries(content) : diff, desired) };
    }
    const added = desired.labelIds.find((id) => !server.labelIds.includes(id));
    const gone = server.labelIds.find((id) => !desired.labelIds.includes(id));
    const label = added ?? gone;
    // `parentId` only tells two label commands apart for the engine's repeat check.
    if (label) return { operation: master ? "TASK_MASTER_LABEL_SET" : "TASK_LABEL_SET", parentId: label, body: { labelId: label, present: !!added } };
    if (desired.status === server.status) return null;
    const operation = desired.status === "done" ? "COMPLETE" : "REOPEN";
    return { operation: master ? `TASK_MASTER_${operation}` : `TASK_${operation}`, body: {} };
  },
  async write(ctx, { localId, fields, data }) {
    const server = data as {
      createdAt: string;
      completedAt: string | null;
      recurrence?: { seriesId: string; role: "MASTER" | "OCCURRENCE"; occurrenceDate: string | null } | null;
    };
    const stored = await tasksTable(ctx.db).get(localId);
    // A new occurrence task waits for its series: only then is it known whether this device already has it.
    if (!stored && server.recurrence?.role === "OCCURRENCE" && !(await series(ctx.db).get(await ctx.localId("RECURRENCE", server.recurrence.seriesId)))) return false;
    const labels = await labelsOfTask(ctx, fields.labelIds, stored);
    if (!labels) return false;
    const task: TaskRow = stored
      ? structuredClone(stored)
      : { id: localId, title: fields.title, scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", createdAt: server.createdAt, rev: 0, updatedAt: 0, done: 0 };
    Object.assign(task, {
      title: fields.title,
      priority: fields.priority as Task["priority"],
      energy: fields.energy as Task["energy"],
      context: fields.context as Task["context"],
      parentTaskId: fields.parentId ? await ctx.localId("TASK", fields.parentId) : null,
      date: fields.date,
      time: fields.time,
      durationMinutes: fields.estimatedMinutes,
      category: fields.category as Task["category"],
      status: fields.status,
    });
    if (fields.description) task.description = fields.description;
    else delete task.description;
    if (fields.deadline) task.deadline = fields.deadline;
    else delete task.deadline;
    if (labels.names.length) task.labels = labels.names;
    else delete task.labels;
    if (labels.details.length) task.labelDetails = labels.details;
    else delete task.labelDetails;
    if (!stored) {
      const items = await receivedChecklist(ctx.db, localId);
      if (items.length) {
        task.checklist = items;
        task.subtasks = { done: items.filter((i) => i.done).length, total: items.length };
      }
    }
    // A new server stamp means reopened and completed again elsewhere: the old one, refined or not, is over.
    const agreed = (await recordOf(ctx.db, "TASK", localId))?.baseData as { completedAt?: string | null } | null | undefined;
    if (server.completedAt && agreed?.completedAt && agreed.completedAt !== server.completedAt) delete task.completedAt;
    if (fields.status === "done") task.completedAt ??= server.completedAt ?? new Date(ctx.now()).toISOString();
    else delete task.completedAt;
    if (server.recurrence) {
      task.recurrenceSeriesId = await ctx.localId("RECURRENCE", server.recurrence.seriesId);
      task.recurring = true;
      if (server.recurrence.role === "OCCURRENCE" && server.recurrence.occurrenceDate)
        task.recurrenceOccurrenceId = occurrenceId(task.recurrenceSeriesId, server.recurrence.occurrenceDate);
    }
    task.done = fields.status === "done" ? 1 : 0;
    // The local revision moves only for a visible change (plan selections and block links compare it).
    if (!stored || JSON.stringify(stored) !== JSON.stringify(task)) {
      task.rev = (stored?.rev ?? 0) + 1;
      task.updatedAt = ctx.now();
      await tasksTable(ctx.db).put(task);
    }
    // A task's blocks show its completion, as the local block follow does.
    if (stored && stored.status !== task.status) {
      const blocks = ctx.db.table<{ id: string; kind: string; done?: boolean }, string>("planBlocks");
      for (const block of await blocks.where("taskId").equals(localId).toArray()) {
        if (task.status === "done") block.done = true;
        else delete block.done;
        await blocks.put(block);
      }
    }
    await taskTombstonesTable(ctx.db).delete(localId);
    if (!stored) await refillRecords(ctx, taskRecordKinds, localId);
  },
  async remove(ctx, localId, removed) {
    const row = await tasksTable(ctx.db).get(localId);
    if (!row) return;
    // A repeat made here that the server never got, of a task deleted elsewhere: it can not exist there, so the
    // occurrences made here carry on as ordinary tasks (nothing is lost, and they sync like any task).
    for (const own of await series(ctx.db).where("taskId").equals(localId).toArray()) {
      if (await ctx.rev("RECURRENCE", own.id)) continue;
      for (const mapping of await occurrences(ctx.db).where("seriesId").equals(own.id).toArray()) {
        const task = mapping.taskId ? await tasksTable(ctx.db).get(mapping.taskId) : undefined;
        if (task) {
          const plain = { ...task };
          delete plain.recurrenceSeriesId;
          delete plain.recurrenceOccurrenceId;
          delete plain.recurring;
          await tasksTable(ctx.db).put(plain);
        }
        await occurrences(ctx.db).delete(mapping.id);
      }
      await series(ctx.db).delete(own.id);
    }
    await tasksTable(ctx.db).delete(localId);
    if (!removed) await taskTombstonesTable(ctx.db).put({ id: localId, entityType: "task", deletedAt: ctx.now(), updatedAt: ctx.now(), rev: row.rev });
  },
};

type SeriesFields = { taskId: string; definition: unknown; retired: boolean };

export const recurrenceAdapter: EntityAdapter<SeriesFields> = {
  type: "RECURRENCE",
  order: 40,
  space: "personal",
  tables: ["taskRecurrences", "tasks", "syncOps"],
  important: ["definition", "retired"],
  text: [],
  outbox: { taskRecurrence: (op) => [op.entityId] },
  /** The server's series for a task that already repeats here (and was not sent yet) is that same series. */
  async localIdOf(ctx, _serverId, data) {
    const value = data as { masterTaskId: string; retiredAt: string | null } | null;
    if (!value || value.retiredAt) return null;
    const master = await ctx.localId("TASK", value.masterTaskId);
    for (const row of await series(ctx.db).where("taskId").equals(master).toArray())
      if (!row.retiredAt && !(await ctx.rev("RECURRENCE", row.id))) return row.id;
    return null;
  },
  async merge(ctx, from, into) {
    for (const row of await occurrences(ctx.db).where("seriesId").equals(from).toArray()) {
      const twin = await occurrences(ctx.db).get(occurrenceId(into, row.localDate));
      const task = row.taskId ? await tasksTable(ctx.db).get(row.taskId) : undefined;
      if (task && twin?.taskId && !row.exception && task.status === "open") await tasksTable(ctx.db).delete(task.id);
      else if (task) {
        // Touched here: kept as an ordinary task.
        const plain = { ...task };
        delete plain.recurrenceSeriesId;
        delete plain.recurrenceOccurrenceId;
        delete plain.recurring;
        await tasksTable(ctx.db).put(plain);
      }
      await occurrences(ctx.db).delete(row.id);
    }
    await series(ctx.db).delete(from);
  },
  listLocal: async (ctx) => (await series(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await series(ctx.db).get(localId);
    if (!row) return null;
    return {
      fields: { taskId: await ctx.serverId("TASK", row.taskId), definition: row.rule, retired: row.retiredAt !== null },
      requires: [{ type: "TASK", localId: row.taskId }, ...(!(await ctx.rev("RECURRENCE", localId)) && (await masterUnsent(ctx.db, row.taskId)) ? [WAIT(row.taskId)] : [])],
    };
  },
  toFields(_ctx, data) {
    const value = data as { masterTaskId: string; definition: unknown; retiredAt: string | null };
    return { taskId: value.masterTaskId, definition: value.definition, retired: value.retiredAt !== null };
  },
  async command(ctx, { localId, desired, server }): Promise<Command | null> {
    if (!desired) return null;
    if (!server) {
      const row = (await series(ctx.db).get(localId))!;
      const taskRevision = await taskRev(ctx.db, row.taskId);
      return { operation: "RECURRENCE_CREATE", baseRevision: 0, body: { taskId: desired.taskId, taskRevision: Math.max(1, taskRevision), definition: desired.definition } };
    }
    if (server.retired) return null;
    if (!same(desired.definition, server.definition)) return { operation: "RECURRENCE_EDIT", body: { scope: "ENTIRE_SERIES", definition: desired.definition } };
    return desired.retired ? { operation: "RECURRENCE_CANCEL", body: {} } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const value = data as { createdAt: string; retiredAt: string | null };
    const stored = await series(ctx.db).get(localId);
    const rule = fields.definition as RecurrenceRow["rule"];
    await series(ctx.db).put({
      exceptions: {},
      createdAt: Date.parse(value.createdAt),
      ...stored,
      id: localId,
      taskId: await ctx.localId("TASK", fields.taskId),
      rule,
      retiredAt: fields.retired ? (value.retiredAt ?? stored?.retiredAt ?? new Date(ctx.now()).toISOString()) : null,
      retiredReason: fields.retired ? (stored?.retiredReason ?? "canceled") : null,
      scannedThrough: stored && same(stored.rule, rule) ? (stored.scannedThrough ?? null) : null,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  async remove(ctx, localId) {
    await series(ctx.db).delete(localId);
  },
};

type OccurrenceFields = { decision: "SKIPPED" | "CANCELED" | null };

export const occurrenceAdapter: EntityAdapter<OccurrenceFields> = {
  type: "TASK_OCCURRENCE",
  order: 50,
  space: "personal",
  tables: ["taskRecurrenceOccurrences", "taskRecurrences", "tasks", "taskLabels", "syncOps"],
  important: [],
  text: [],
  outbox: { taskRecurrenceOccurrence: (op) => [op.entityId] },
  async pristine(ctx, localId) {
    const row = await occurrences(ctx.db).get(localId);
    return !!row && !row.exception && !decisionOf(row);
  },
  async listLocal(ctx) {
    return (await occurrences(ctx.db).toArray()).filter((row) => row.taskId !== null || decisionOf(row)).map((row) => row.id);
  },
  async read(ctx, localId) {
    const row = await occurrences(ctx.db).get(localId);
    if (!row || (row.taskId === null && !decisionOf(row))) return null;
    const requires: Ref[] = [{ type: "RECURRENCE", localId: row.seriesId }];
    // A new occurrence is copied from the master on the server: the master's own unsent changes go first.
    const taskId = (await series(ctx.db).get(row.seriesId))?.taskId;
    if (taskId && !(await ctx.rev("TASK_OCCURRENCE", localId)) && (await ctx.rev("RECURRENCE", row.seriesId)) && (await masterUnsent(ctx.db, taskId))) requires.push(WAIT(taskId));
    return { fields: { decision: decisionOf(row) }, requires };
  },
  async localIdOf(ctx: AdapterCtx, _serverId, data) {
    const value = data as { seriesId: string; occurrenceDate: string } | null;
    return value ? occurrenceId(await ctx.localId("RECURRENCE", value.seriesId), value.occurrenceDate) : null;
  },
  toFields(_ctx, data) {
    return { decision: decisionOf(data as Pick<OccurrenceRow, "state" | "reason">) };
  },
  async command(ctx, { localId, desired, server, rev }): Promise<Command | null> {
    const key = parseOccurrenceId(localId);
    if (!key || !desired) return null;
    if (server && (!desired.decision || server.decision)) return null;
    const operation = desired.decision === "SKIPPED" ? "OCCURRENCE_SKIP" : desired.decision === "CANCELED" ? "OCCURRENCE_CANCEL" : "OCCURRENCE_ENSURE";
    return { operation, resourceId: null, parentId: await ctx.serverId("RECURRENCE", key.seriesId), localDate: key.localDate, baseRevision: server ? rev : 0, body: {} };
  },
  async write(ctx, { localId, data }) {
    const value = data as {
      seriesId: string;
      taskId: string | null;
      occurrenceDate: string;
      localTime: string;
      timezone: string;
      scheduledAt: string | null;
      state: OccurrenceRow["state"];
      reason: OccurrenceRow["reason"];
      exception: boolean;
      createdAt: string;
    };
    const stored = await occurrences(ctx.db).get(localId);
    await occurrences(ctx.db).put({
      createdAt: Date.parse(value.createdAt),
      ...stored,
      id: localId,
      seriesId: await ctx.localId("RECURRENCE", value.seriesId),
      localDate: value.occurrenceDate,
      localTime: value.localTime,
      timezone: value.timezone,
      taskId: value.taskId ? await ctx.localId("TASK", value.taskId) : (stored?.taskId ?? null),
      scheduledAt: value.scheduledAt,
      state: value.state,
      reason: value.reason,
      exception: value.exception,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    });
  },
  async remove(ctx, localId) {
    await occurrences(ctx.db).delete(localId);
  },
};
