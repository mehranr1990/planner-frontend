/*
 * TIME_BLOCK and CALENDAR_EVENT. Both live in `planBlocks`; a row is one or the other by its kind. A recurring event's
 * single-occurrence edit is its own server record (local id "<seriesId>/<recurrenceKey>").
 * Not wired: block energy, a done mark on a block without a task, source name/link, older definition versions of an
 * edited series, routine/break rows.
 */
import type { TimeBlock } from "@/data/domain";
import { dayOfInstant, formatClockTime, minutesOfInstant } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { occurrenceAt, occurrenceKey, scheduleInstants } from "../../repos/plan/calendar-expansion";
import { blocksTable, blockTombstones, type BlockRow, type CalendarExtras, type CalendarScheduleValue } from "../../repos/plan/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { opsTable } from "../tables";
import { same } from "../merge";
import type { AdapterCtx, Command, EntityAdapter, Ref } from "../types";
import { WAIT, freshIfDeleted, isProjectTask, queuedLocalId, recordOf, recordsUnder, taskRequires, taskRev } from "./task-links";

const isEvent = (row: BlockRow) => row.kind === "event" && row.calendarKind === "EVENT";
const isTimeBlock = (row: BlockRow) => row.kind === "task" || (row.kind === "event" && row.calendarKind === "TIME_BLOCK");

/** A block made by scheduling a task has no calendar schedule: derived from its instants (as repos/plan does). */
function scheduleOf(row: BlockRow): CalendarScheduleValue {
  if (row.calendarSchedule) return row.calendarSchedule;
  const wall = (instant: string) => `${dayOfInstant(instant)}T${formatClockTime(minutesOfInstant(instant))}`;
  return { kind: "TIMED", timezone: getPlannerTimeZone(), localStart: wall(row.start), localEnd: wall(row.end) };
}

/** The server's schedule without its derived instants. */
function plainSchedule(value: CalendarScheduleValue): CalendarScheduleValue {
  return value.kind === "ALL_DAY"
    ? { kind: "ALL_DAY", timezone: value.timezone, startDate: value.startDate, endDate: value.endDate }
    : { kind: "TIMED", timezone: value.timezone, localStart: value.localStart, localEnd: value.localEnd };
}

const extrasOf = (row: BlockRow | undefined, createdAt: string): CalendarExtras => row?.calendar ?? { description: null, status: "ACTIVE", createdAt, recurrence: null, exceptions: {} };

async function putBlock(ctx: AdapterCtx, stored: BlockRow | undefined, next: BlockRow): Promise<void> {
  if (stored && same(stored, next)) return;
  const tombstone = await blockTombstones(ctx.db).get(next.id);
  await blocksTable(ctx.db).put({ ...next, rev: (stored?.rev ?? tombstone?.rev ?? 0) + 1, updatedAt: ctx.now() });
  if (tombstone) await blockTombstones(ctx.db).delete(next.id);
}

async function dropBlock(ctx: AdapterCtx, id: string, removed?: boolean): Promise<void> {
  const row = await blocksTable(ctx.db).get(id);
  if (!row) return;
  await blocksTable(ctx.db).delete(id);
  if (!removed) await blockTombstones(ctx.db).put({ id, entityType: "block", deletedAt: ctx.now(), updatedAt: ctx.now(), rev: row.rev });
}

/** Which records a `block` outbox row is about: the row's own kind, or (deleted) whichever type knew it. */
async function blockRefs(db: LocalDb, type: string, id: string, matches: (row: BlockRow) => boolean): Promise<string[]> {
  const row = await blocksTable(db).get(id);
  if (row) return matches(row) ? [id] : [];
  return (await recordOf(db, type, id)) ? [id] : [];
}

type BlockFields = { title: string; schedule: CalendarScheduleValue; taskId: string | null; status: "ACTIVE" | "CANCELED" };

export const timeBlockAdapter: EntityAdapter<BlockFields> = {
  type: "TIME_BLOCK",
  order: 62,
  space: "personal",
  tables: ["planBlocks", "planTombstones", "tasks", "projectTasks", "projectTaskTombstones", "syncOps"],
  important: ["title", "schedule", "taskId", "status"],
  text: [],
  outbox: { block: (op, db) => blockRefs(db, "TIME_BLOCK", op.entityId, isTimeBlock) },
  listLocal: async (ctx) => (await blocksTable(ctx.db).toArray()).filter(isTimeBlock).map((row) => row.id),
  localIdOf: (ctx, serverId) => queuedLocalId(ctx.db, "TIME_BLOCK", serverId),
  async read(ctx, localId) {
    const row = await blocksTable(ctx.db).get(localId);
    if (!row) return (await blockTombstones(ctx.db).get(localId)) ? { fields: null } : null;
    if (!isTimeBlock(row)) return null;
    const sent = (await recordOf(ctx.db, "TIME_BLOCK", localId))?.base as BlockFields | null | undefined;
    const task = row.taskId ? await tasksTable(ctx.db).get(row.taskId) : undefined;
    const projectTask = row.taskId ? await isProjectTask(ctx.db, row.taskId, task) : false;
    let taskId = row.taskId ? await ctx.serverId("TASK", row.taskId) : null;
    // A link to a task that is gone and was never sent can not be made.
    if (taskId && !task && sent?.taskId !== taskId) taskId = null;
    const requires: Ref[] = taskId && taskId !== sent?.taskId ? await taskRequires(ctx.db, row.taskId!) : [];
    return {
      fields: { title: row.title.trim().slice(0, 300), schedule: plainSchedule(scheduleOf(row)), taskId, status: row.calendar?.status ?? "ACTIVE" },
      requires,
      ...(projectTask ? { waiting: "Time blocks of Project tasks stay on this device" } : {}),
    };
  },
  toFields(_ctx, data) {
    const block = data as { title: string; schedule: CalendarScheduleValue; taskId: string | null; status: "ACTIVE" | "CANCELED" };
    return { title: block.title, schedule: plainSchedule(block.schedule), taskId: block.taskId, status: block.status };
  },
  async command(ctx, { desired, server, serverDeleted }): Promise<Command | null> {
    if (!desired) return server ? { operation: "TIME_BLOCK_DELETE", body: {} } : null;
    const link = async () => ({ taskId: desired.taskId, taskRevision: Math.max(1, await taskRev(ctx.db, await ctx.localId("TASK", desired.taskId!))) });
    if (!server) return { operation: "TIME_BLOCK_CREATE", ...freshIfDeleted(serverDeleted), baseRevision: 0, body: { title: desired.title, schedule: desired.schedule, ...(desired.taskId ? await link() : {}) } };
    const body: Record<string, unknown> = {};
    if (desired.title !== server.title) body.title = desired.title;
    if (!same(desired.schedule, server.schedule)) body.schedule = desired.schedule;
    if (desired.status !== server.status) body.status = desired.status;
    if (desired.taskId !== server.taskId) Object.assign(body, desired.taskId ? await link() : { taskId: null });
    return Object.keys(body).length ? { operation: "TIME_BLOCK_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const value = data as { createdAt: string; selectedTaskRevision: number | null };
    const stored = await blocksTable(ctx.db).get(localId);
    const at = scheduleInstants(fields.schedule);
    if (!at) return;
    const taskId = fields.taskId ? await ctx.localId("TASK", fields.taskId) : null;
    const task = taskId ? await tasksTable(ctx.db).get(taskId) : undefined;
    const moved = !stored || !same(plainSchedule(scheduleOf(stored)), fields.schedule);
    const next: BlockRow = stored
      ? structuredClone(stored)
      : { id: localId, title: fields.title, start: at.start, end: at.end, scope: task?.scope ?? "personal", kind: "event", calendarKind: "TIME_BLOCK", calendarResourceId: localId, calendarSchedule: fields.schedule, rev: 0, updatedAt: 0 };
    next.title = fields.title;
    if (moved) {
      next.start = at.start;
      next.end = at.end;
      // A block made by scheduling keeps its shape (no calendar schedule).
      if (next.calendarSchedule || !stored) next.calendarSchedule = fields.schedule;
    }
    const relinked = (stored?.taskId ?? null) !== taskId;
    if (taskId) {
      next.taskId = taskId;
      next.kind = "task";
      if (task) next.scope = task.scope;
      if (task?.status === "done") next.done = true;
    } else if (stored?.taskId) {
      delete next.taskId;
      delete next.done;
      next.kind = "event";
      next.calendarKind = "TIME_BLOCK";
    }
    if (!stored || stored.calendar || fields.status === "CANCELED") {
      const calendar = { ...extrasOf(stored, value.createdAt), status: fields.status };
      // The server's revision numbers differ from this device's: only "was current" is taken over.
      if (!stored || relinked) calendar.selectedTaskRevision = task && value.selectedTaskRevision !== null ? task.rev : null;
      next.calendar = calendar;
    }
    await putBlock(ctx, stored, next);
  },
  remove: dropBlock,
};

type EventFields = {
  title: string;
  description: string | null;
  status: "ACTIVE" | "CANCELED";
  schedule: CalendarScheduleValue;
  recurrence: unknown;
  splitBefore: string | null;
  previousSeriesId: string | null;
  seriesId: string | null;
  recurrenceKey: string | null;
};

export const splitEvent = (localId: string) => {
  const at = localId.indexOf("/");
  return at < 0 ? { id: localId, key: null } : { id: localId.slice(0, at), key: localId.slice(at + 1) };
};
const startDay = (schedule: CalendarScheduleValue) => (schedule.kind === "ALL_DAY" ? schedule.startDate : schedule.localStart.slice(0, 10));
const inThePast = (ctx: AdapterCtx, key: string) => Date.parse(key) < ctx.now();

type Recurrence = NonNullable<CalendarExtras["recurrence"]>;
const dayBefore = (key: string) => new Date(Date.parse(`${key.slice(0, 10)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * A series ended at a past occurrence that the server does not know as split: the server takes no split in the past,
 * so the same thing is sent as the rule's last day.
 */
async function pastSplit(ctx: AdapterCtx, row: BlockRow): Promise<string | null> {
  const split = row.calendar?.splitBefore;
  if (!split || !row.calendar?.recurrence || !inThePast(ctx, split)) return null;
  const sent = (await recordOf(ctx.db, "CALENDAR_EVENT", row.id))?.base as EventFields | null | undefined;
  return sent?.splitBefore ? null : split;
}

/** One series edit per series at a time: each changes the series revision. */
async function seriesBusy(db: LocalDb, id: string): Promise<boolean> {
  const records = [await recordOf(db, "CALENDAR_EVENT", id), ...(await recordsUnder(db, "CALENDAR_EVENT", `${id}/`))];
  const keys = records.flatMap((r) => (r ? [r.key] : []));
  return keys.length > 0 && (await opsTable(db).where("recordKey").anyOf(keys).filter((op) => op.state === "pending").count()) > 0;
}

const eventBody = (fields: EventFields) => ({
  title: fields.title,
  description: fields.description,
  schedule: fields.schedule,
  ...(fields.recurrence ? { recurrence: fields.recurrence } : {}),
});

export const calendarEventAdapter: EntityAdapter<EventFields> = {
  type: "CALENDAR_EVENT",
  order: 60,
  space: "personal",
  tables: ["planBlocks", "planTombstones", "syncOps"],
  important: ["title", "schedule", "status", "recurrence", "splitBefore"],
  text: ["description"],
  outbox: {
    block: async (op, db) => {
      const own = await blockRefs(db, "CALENDAR_EVENT", op.entityId, isEvent);
      if (!own.length) return own;
      const row = await blocksTable(db).get(op.entityId);
      return [op.entityId, ...Object.keys(row?.calendar?.exceptions ?? {}).map((key) => `${op.entityId}/${key}`)];
    },
  },
  async listLocal(ctx) {
    const rows = (await blocksTable(ctx.db).toArray()).filter(isEvent);
    // A series before the one that continues it.
    rows.sort((a, b) => Number(!!a.calendar?.previousSeriesId) - Number(!!b.calendar?.previousSeriesId));
    return rows.flatMap((row) => [row.id, ...Object.keys(row.calendar?.exceptions ?? {}).map((key) => `${row.id}/${key}`)]);
  },
  // Sending an occurrence edit answers with the series: the occurrence record is folded into it and comes back.
  async merge() {},
  async read(ctx, localId) {
    const { id, key } = splitEvent(localId);
    const row = await blocksTable(ctx.db).get(id);
    const base = (await recordOf(ctx.db, "CALENDAR_EVENT", localId))?.base as EventFields | null | undefined;
    if (!row) {
      if (key) return base ? { fields: base } : null;
      return (await blockTombstones(ctx.db).get(id)) ? { fields: null } : null;
    }
    if (!isEvent(row)) return null;
    if (key) {
      const exception = row.calendar?.exceptions[key];
      // Gone after an edit of the whole series: the server keeps its own.
      if (!exception) return base ? { fields: base } : null;
      const occurrence = occurrenceAt(row, key);
      if (!occurrence) return base ? { fields: base } : null;
      const fields: EventFields = {
        title: occurrence.title,
        description: occurrence.description,
        status: occurrence.status,
        schedule: plainSchedule(occurrence.schedule),
        recurrence: null,
        splitBefore: null,
        previousSeriesId: null,
        seriesId: await ctx.serverId("CALENDAR_EVENT", id),
        recurrenceKey: key,
      };
      const requires: Ref[] = [{ type: "CALENDAR_EVENT", localId: id }, ...((await seriesBusy(ctx.db, id)) ? [WAIT(id)] : [])];
      const cancelled = base?.status === "CANCELED";
      // A cancelled occurrence is shown nowhere: a later change of the series does not make it an edit.
      if (cancelled && fields.status === "CANCELED") return { fields: base, requires };
      const changed = !base || !same(base, fields);
      // Refusals the server would repeat for ever are not sent (the series record would be retried without end).
      const waiting = !changed
        ? undefined
        : cancelled
          ? "The server can not bring a cancelled occurrence back"
          : inThePast(ctx, key) || (fields.schedule.kind === "TIMED" && inThePast(ctx, fields.schedule.localStart) && !same(base?.schedule, fields.schedule))
            ? "The server takes no edit of a past occurrence"
            : undefined;
      return { fields, requires, ...(waiting ? { waiting } : {}) };
    }
    const extras = extrasOf(row, "");
    const split = await pastSplit(ctx, row);
    const last = split ? dayBefore(split) : null;
    const rule = extras.recurrence as Recurrence | null;
    const ended = !!split && !!rule && last! >= rule.startDate;
    const previous = extras.previousSeriesId ? await blocksTable(ctx.db).get(extras.previousSeriesId) : undefined;
    const standsAlone = !!previous && !!(await pastSplit(ctx, previous));
    const fields: EventFields = {
      title: row.title.trim(),
      description: extras.description,
      status: extras.status,
      schedule: plainSchedule(scheduleOf(row)),
      recurrence: ended ? { ...rule!, endDate: rule!.endDate && rule!.endDate < last! ? rule!.endDate : last! } : extras.recurrence,
      splitBefore: ended ? null : (extras.splitBefore ?? null),
      previousSeriesId: extras.previousSeriesId && !standsAlone ? await ctx.serverId("CALENDAR_EVENT", extras.previousSeriesId) : null,
      seriesId: null,
      recurrenceKey: null,
    };
    let waiting: string | undefined;
    if (base) {
      if (!base.recurrence !== !fields.recurrence) waiting = "The server can not add or remove the repeat rule of an existing event";
      else if (base.recurrence && (startDay(base.schedule) !== startDay(fields.schedule) || base.schedule.kind !== fields.schedule.kind)) waiting = "The server can not move the start of an existing series";
      else if (base.splitBefore && !same([base.title, base.description, base.status, base.schedule, base.recurrence], [fields.title, fields.description, fields.status, fields.schedule, fields.recurrence]))
        waiting = "The server can not edit a series that was already split";
    }
    // Ended at its very first occurrence: nothing the server can express.
    if (split && !ended) waiting = "The server can not end a series at a past occurrence";
    return { fields, requires: (await seriesBusy(ctx.db, id)) ? [WAIT(id)] : [], ...(waiting ? { waiting } : {}) };
  },
  async localIdOf(ctx, serverId, data) {
    const queued = await queuedLocalId(ctx.db, "CALENDAR_EVENT", serverId);
    if (queued) return queued;
    const value = data as { seriesId: string | null; recurrenceKey: string | null } | null;
    return value?.seriesId && value.recurrenceKey ? `${await ctx.localId("CALENDAR_EVENT", value.seriesId)}/${value.recurrenceKey}` : null;
  },
  toFields(_ctx, data) {
    const event = data as EventFields;
    return {
      title: event.title,
      description: event.description,
      status: event.status,
      schedule: plainSchedule(event.schedule),
      recurrence: event.recurrence,
      splitBefore: event.splitBefore,
      previousSeriesId: event.previousSeriesId,
      seriesId: event.seriesId,
      recurrenceKey: event.recurrenceKey,
    };
  },
  async command(ctx, { localId, desired, server, rev, serverDeleted }): Promise<Command | null> {
    const { id, key } = splitEvent(localId);
    if (key) {
      if (!desired || (server && same(desired, server))) return null;
      return {
        operation: "CALENDAR_EVENT_SERIES_EDIT",
        resourceId: desired.seriesId,
        baseRevision: await ctx.rev("CALENDAR_EVENT", id),
        clientEntryId: await ctx.serverId("CALENDAR_EVENT", localId),
        body: {
          scope: "THIS_OCCURRENCE",
          recurrenceKey: key,
          exceptionRevision: server ? rev : 0,
          patch: { title: desired.title, description: desired.description, schedule: desired.schedule, status: desired.status },
        },
      };
    }
    if (!desired) return server ? { operation: "CALENDAR_EVENT_DELETE", body: {} } : null;
    if (!server) {
      // The series that continues another one is created by that series' split.
      const previous = desired.previousSeriesId ? (await blocksTable(ctx.db).get(id))?.calendar?.previousSeriesId : null;
      if (previous && (await blocksTable(ctx.db).get(previous))?.calendar?.recurrence) {
        const theirs = (await recordOf(ctx.db, "CALENDAR_EVENT", previous))?.base as EventFields | null | undefined;
        if (!theirs?.splitBefore) return null;
      }
      return { operation: "CALENDAR_EVENT_CREATE", ...freshIfDeleted(serverDeleted), baseRevision: 0, body: eventBody(desired) };
    }
    if (same(desired, server)) return null;
    const content = (f: EventFields) => [f.title, f.description, f.status, f.schedule, f.recurrence];
    if (!server.recurrence) {
      // Adding a rule is refused by the server (and shown), never dropped.
      if (desired.recurrence) return { operation: "CALENDAR_EVENT_SERIES_EDIT", body: { scope: "ENTIRE_SERIES", event: eventBody(desired) } };
      const body: Record<string, unknown> = {};
      for (const field of ["title", "description", "status", "schedule"] as const) if (!same(desired[field], server[field])) body[field] = desired[field];
      return Object.keys(body).length ? { operation: "CALENDAR_EVENT_PATCH", body } : null;
    }
    if (!same(content(desired), content(server))) return { operation: "CALENDAR_EVENT_SERIES_EDIT", body: { scope: "ENTIRE_SERIES", event: eventBody(desired), status: desired.status } };
    if (desired.splitBefore && desired.splitBefore !== server.splitBefore) {
      const successor = (await blocksTable(ctx.db).toArray()).find((row) => row.calendar?.previousSeriesId === id);
      if (successor && !(await ctx.rev("CALENDAR_EVENT", successor.id))) {
        const extras = extrasOf(successor, "");
        return {
          operation: "CALENDAR_EVENT_SERIES_EDIT",
          clientEntryId: await ctx.serverId("CALENDAR_EVENT", successor.id),
          body: {
            scope: "THIS_AND_FUTURE",
            recurrenceKey: desired.splitBefore,
            event: { title: successor.title.trim(), description: extras.description, schedule: plainSchedule(scheduleOf(successor)), recurrence: extras.recurrence },
          },
        };
      }
      return { operation: "CALENDAR_EVENT_SERIES_EDIT", body: { scope: "CANCEL_FUTURE", recurrenceKey: desired.splitBefore } };
    }
    return null;
  },
  async write(ctx, { localId, fields, data }) {
    const value = data as { createdAt: string };
    const { id, key } = splitEvent(localId);
    const stored = await blocksTable(ctx.db).get(id);
    if (key) {
      if (!stored?.calendar) return false;
      const old = stored.calendar.exceptions[key];
      const now = occurrenceAt(stored, key);
      if (old && now && now.title === fields.title && now.description === fields.description && now.status === fields.status && same(plainSchedule(now.schedule), fields.schedule)) return;
      const next = structuredClone(stored);
      next.calendar!.exceptions[key] = { rev: (old?.rev ?? 0) + 1, title: fields.title, description: fields.description, status: fields.status, schedule: fields.schedule };
      await putBlock(ctx, stored, next);
      return;
    }
    const at = scheduleInstants(fields.schedule);
    if (!at) return;
    const calendar: CalendarExtras = { ...extrasOf(stored, value.createdAt), description: fields.description, status: fields.status, recurrence: fields.recurrence as CalendarExtras["recurrence"] };
    if (fields.splitBefore) calendar.splitBefore = fields.splitBefore;
    else delete calendar.splitBefore;
    if (fields.previousSeriesId) {
      calendar.previousSeriesId = await ctx.localId("CALENDAR_EVENT", fields.previousSeriesId);
      if (calendar.recurrence) calendar.fromKey ??= occurrenceKey(startDay(fields.schedule), calendar.recurrence.localTime);
    }
    const next: TimeBlock & Pick<BlockRow, "calendar" | "rev" | "updatedAt"> = stored
      ? structuredClone(stored)
      : { id: localId, title: fields.title, start: at.start, end: at.end, scope: "personal", kind: "event", calendarKind: "EVENT", calendarResourceId: localId, rev: 0, updatedAt: 0 };
    next.title = fields.title;
    if (!stored || !same(plainSchedule(scheduleOf(stored)), fields.schedule)) {
      next.start = at.start;
      next.end = at.end;
      next.calendarSchedule = fields.schedule;
      if (fields.schedule.kind === "ALL_DAY") next.allDay = true;
      else delete next.allDay;
    }
    // An occurrence edited here may hold only what it changed; a change of the series from elsewhere must not move it.
    if (stored && (stored.title !== fields.title || stored.calendar?.description !== fields.description || !same(plainSchedule(scheduleOf(stored)), fields.schedule))) {
      for (const [at, exception] of Object.entries(calendar.exceptions)) {
        const own = occurrenceAt(stored, at);
        if (own) calendar.exceptions = { ...calendar.exceptions, [at]: { ...exception, title: own.title, description: own.description, schedule: plainSchedule(own.schedule) } };
      }
    }
    next.calendar = calendar;
    await putBlock(ctx, stored, next);
  },
  async remove(ctx, localId, removed) {
    const { id, key } = splitEvent(localId);
    if (!key) return dropBlock(ctx, id, removed);
    const stored = await blocksTable(ctx.db).get(id);
    if (!stored?.calendar?.exceptions[key]) return;
    const next = structuredClone(stored);
    delete next.calendar!.exceptions[key];
    await putBlock(ctx, stored, next);
  },
};
