/*
 * TIME_BLOCK and CALENDAR_EVENT. Both live in `planBlocks`; a row is one or the other by its kind. A recurring event's
 * single-occurrence edit is its own server record (local id "<seriesId>/<recurrenceKey>").
 * Energy, done mark, routine/break and the Project task of a block are its private record (record-plan.ts).
 * Not wired: source name/link, older definition versions of an edited series. Adding or removing a repeat rule, moving
 * the start of a series and editing a split one are one command that rewrites the definition (SERIES_REPLACE).
 */
import Dexie from "dexie";
import type { TimeBlock } from "@/data/domain";
import { addDaysToDay, dayOfInstant, formatClockTime, minutesOfInstant } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { occurrenceAt, occurrenceKey, scheduleInstants } from "../../repos/plan/calendar-expansion";
import { moveExceptions, rekeySeries, replacesDefinition } from "../../repos/plan/series-exceptions";
import { matchesDate, type RecurrenceDefinition } from "../../rules/recurrence";
import { blocksTable, blockTombstones, type BlockRow, type CalendarExtras, type CalendarScheduleValue } from "../../repos/plan/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { opsTable } from "../tables";
import { same } from "../merge";
import type { AdapterCtx, Command, EntityAdapter, Ref } from "../types";
import { refillRecords } from "./client-record";
import { blockRecordKind } from "./record-plan";
import { WAIT, freshIfDeleted, isProjectTask, queuedLocalId, recordOf, recordsUnder, taskRequires, taskRev } from "./task-links";

const isEvent = (row: BlockRow) => row.kind === "event" && row.calendarKind === "EVENT";
const isTimeBlock = (row: BlockRow) => row.kind === "task" || row.kind === "routine" || row.kind === "break" || (row.kind === "event" && row.calendarKind === "TIME_BLOCK");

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
  // Rows that used to be skipped or waiting are planned again.
  version: 2,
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
    // The server takes no Project task here; the block's private record names it.
    let taskId = row.taskId && !projectTask ? await ctx.serverId("TASK", row.taskId) : null;
    // A link to a task that is gone and was never sent can not be made.
    if (taskId && !task && sent?.taskId !== taskId) taskId = null;
    const requires: Ref[] = taskId && taskId !== sent?.taskId ? await taskRequires(ctx.db, row.taskId!) : [];
    return {
      fields: { title: row.title.trim().slice(0, 300), schedule: plainSchedule(scheduleOf(row)), taskId, status: row.calendar?.status ?? "ACTIVE" },
      requires,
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
    } else if (stored?.taskId && !(await isProjectTask(ctx.db, stored.taskId, await tasksTable(ctx.db).get(stored.taskId)))) {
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
    if (!stored) await refillRecords(ctx, [blockRecordKind], localId);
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

/** Puts the local occurrence keys on the time the server will know them by. Returns the split boundary. */
async function alignKeys(ctx: AdapterCtx, id: string, time: string): Promise<string | null> {
  const row = await blocksTable(ctx.db).get(id);
  const next = row?.calendar && rekeySeries(row.calendar, time);
  if (row && next) await putBlock(ctx, row, { ...row, calendar: next });
  return (next || row?.calendar)?.splitBefore ?? null;
}
/**
 * An edit of a whole series drops occurrence edits here (removing and re-adding the rule, a day the rule no longer
 * has) that only the replace command drops on the server: the sent ones come back, so every device holds the same.
 */
async function restoreSent(ctx: AdapterCtx, id: string): Promise<void> {
  const row = await blocksTable(ctx.db).get(id);
  if (!row?.calendar?.recurrence) return;
  const exceptions = { ...row.calendar.exceptions };
  let restored = false;
  for (const record of await recordsUnder(ctx.db, "CALENDAR_EVENT", `${id}/`)) {
    const key = splitEvent(record.localId).key!;
    const sent = record.base as EventFields | null;
    if (!sent || record.deleted || record.shadow?.deleted || exceptions[key]) continue;
    exceptions[key] = { rev: 1, title: sent.title, description: sent.description, status: sent.status, schedule: sent.schedule };
    restored = true;
  }
  if (restored) await putBlock(ctx, row, { ...row, calendar: { ...row.calendar, exceptions } });
}

/** A series the server does not hold yet is keyed by its own time of day. */
async function alignNew(ctx: AdapterCtx, id: string): Promise<void> {
  const rule = (await blocksTable(ctx.db).get(id))?.calendar?.recurrence;
  if (rule) await alignKeys(ctx, id, rule.localTime);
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
  // The server wants the rule to name the event's own start, time and zone.
  ...(fields.recurrence
    ? {
        recurrence: {
          ...(fields.recurrence as object),
          startDate: startDay(fields.schedule),
          localTime: fields.schedule.kind === "ALL_DAY" ? "00:00" : fields.schedule.localStart.slice(11, 16),
          timezone: fields.schedule.timezone,
        },
      }
    : {}),
});

/** What an ordinary edit of the whole series can not express. */
const needsReplace = (desired: EventFields, server: EventFields) =>
  !server.recurrence !== !desired.recurrence || (!!server.recurrence && replacesDefinition(server.splitBefore, server.schedule, desired.schedule));

/** The rule has `day`; false for anything that is not a rule. */
const ruleHas = (rule: unknown, day: string) => !!rule && matchesDate(rule as RecurrenceDefinition, day);

/** An edit not sent yet, on a day this device's rule no longer has but the cloud's still does: it must go first. */
async function editsLeftBehind(ctx: AdapterCtx, id: string, desired: unknown, server: unknown): Promise<boolean> {
  for (const key of Object.keys((await blocksTable(ctx.db).get(id))?.calendar?.exceptions ?? {})) {
    if (ruleHas(desired, key.slice(0, 10)) || !ruleHas(server, key.slice(0, 10))) continue;
    const base = (await recordOf(ctx.db, "CALENDAR_EVENT", `${id}/${key}`))?.base;
    if (!base || !same((await calendarEventAdapter.read(ctx, `${id}/${key}`))?.fields, base)) return true;
  }
  return false;
}

/**
 * The server cancels only from an occurrence it has. A boundary carried into a series made by an earlier split can fall
 * between two of them (another weekday, a day left out): the next one stops the series at the same place.
 */
async function cancelKey(ctx: AdapterCtx, id: string, rule: unknown, key: string): Promise<string> {
  if ((await blocksTable(ctx.db).get(id))?.calendar?.exceptions[key] || !rule) return key;
  let date = key.slice(0, 10);
  for (let i = 0; i < 400 && !ruleHas(rule, date); i++) date = addDaysToDay(date, 1);
  return ruleHas(rule, date) ? occurrenceKey(date, key.slice(11)) : key;
}

export const calendarEventAdapter: EntityAdapter<EventFields> = {
  type: "CALENDAR_EVENT",
  // Rows that used to be skipped or waiting are planned again.
  version: 3,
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
    // A series changed while Sync was off: its keys are settled before they are listed for the first upload (the
    // preview only counts, in a read-only transaction).
    if (Dexie.currentTransaction?.mode !== "readonly")
      for (const row of await blocksTable(ctx.db).toArray()) if (isEvent(row) && row.calendar?.recurrence && !(await ctx.rev("CALENDAR_EVENT", row.id))) await alignNew(ctx, row.id);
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
      if (!occurrence) {
        // The series no longer has this day. What was changed here is never dropped silently: an edit of a sent one
        // shows against the server's answer, one never sent is named.
        const own: EventFields = {
          title: exception.title ?? base?.title ?? row.title.trim(),
          description: exception.description !== undefined ? exception.description : (base?.description ?? null),
          status: exception.status ?? base?.status ?? "ACTIVE",
          schedule: exception.schedule ? plainSchedule(exception.schedule) : (base?.schedule ?? plainSchedule(scheduleOf(row))),
          recurrence: null,
          splitBefore: null,
          previousSeriesId: null,
          seriesId: await ctx.serverId("CALENDAR_EVENT", id),
          recurrenceKey: key,
        };
        return base ? { fields: own } : { fields: own, waiting: "The repeat was changed on another device: this occurrence no longer exists" };
      }
      // Never sent, and the cloud has no such day either (the rule was changed before the series was ever sent, or the
      // cloud's already changed): it takes no edit there.
      const date = key.slice(0, 10);
      const offRule = !base && !ruleHas(row.calendar!.recurrence, date) && !ruleHas(((await recordOf(ctx.db, "CALENDAR_EVENT", id))?.base as EventFields | null | undefined)?.recurrence, date);
      if (offRule && occurrence.status === "CANCELED") return null;
      // Canceled here and never sent, on a day past a split: the cloud is told nothing. Sent, it would also make the
      // split leave that day out of the series that continues this one.
      const { splitBefore } = row.calendar!;
      if (!base && occurrence.status === "CANCELED" && splitBefore && key >= splitBefore && (await blocksTable(ctx.db).toArray()).some((r) => r.calendar?.previousSeriesId === id)) return null;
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
      if (offRule) return { fields, waiting: "The repeat no longer has this day: this edited occurrence stays on this device" };
      // A cancelled occurrence is shown nowhere: a later change of the series does not make it an edit.
      if (cancelled && fields.status === "CANCELED") return { fields: base, requires };
      return { fields, requires };
    }
    const extras = extrasOf(row, "");
    const fields: EventFields = {
      title: row.title.trim(),
      description: extras.description,
      status: extras.status,
      schedule: plainSchedule(scheduleOf(row)),
      recurrence: extras.recurrence,
      splitBefore: extras.splitBefore ?? null,
      previousSeriesId: extras.previousSeriesId ? await ctx.serverId("CALENDAR_EVENT", extras.previousSeriesId) : null,
      seriesId: null,
      recurrenceKey: null,
    };
    return { fields, requires: (await seriesBusy(ctx.db, id)) ? [WAIT(id)] : [] };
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
  async command(ctx, { localId, desired, server, serverData, rev, serverDeleted }): Promise<Command | null> {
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
      const head = previous ? (await blocksTable(ctx.db).get(previous))?.calendar : null;
      if (previous && head?.recurrence) {
        const theirs = (await recordOf(ctx.db, "CALENDAR_EVENT", previous))?.base as EventFields | null | undefined;
        if (!theirs?.splitBefore || theirs.splitBefore !== head.splitBefore) return null;
      }
      await alignNew(ctx, id);
      return { operation: "CALENDAR_EVENT_CREATE", ...freshIfDeleted(serverDeleted), baseRevision: 0, body: eventBody(desired) };
    }
    const content = (f: EventFields) => [f.title, f.description, f.status, f.schedule, f.recurrence];
    // A series the server holds keeps its identity time; a rule it does not have yet gets the event's own.
    const identity = server.recurrence ? (serverData as { versions?: { identityTime: string }[] } | null)?.versions?.at(-1)?.identityTime : (eventBody(desired).recurrence as { localTime: string } | undefined)?.localTime;
    const splitBefore = identity ? await alignKeys(ctx, id, identity) : desired.splitBefore;
    if (server.recurrence && desired.recurrence && !(needsReplace(desired, server) && !same(content(desired), content(server)))) await restoreSent(ctx, id);
    if (same(desired, server)) return null;
    // A split the server can only move earlier (CANCEL_FUTURE, a new split): this device's later one, left by moving
    // the start out and back, travels with a replacement, or the two would end on different days.
    const ended = server.recurrence && desired.recurrence ? server.splitBefore : null;
    const movedLater = !!ended && !!splitBefore && splitBefore > ended;
    if (movedLater || (needsReplace(desired, server) && !same(content(desired), content(server))))
      return { operation: "CALENDAR_EVENT_SERIES_REPLACE", body: { event: eventBody(desired), status: desired.status, ...(ended && splitBefore && splitBefore >= ended ? { splitBefore } : {}) } };
    if (!server.recurrence) {
      const body: Record<string, unknown> = {};
      for (const field of ["title", "description", "status", "schedule"] as const) if (!same(desired[field], server[field])) body[field] = desired[field];
      return Object.keys(body).length ? { operation: "CALENDAR_EVENT_PATCH", body } : null;
    }
    if (!same(content(desired), content(server)))
      return {
        ...((await editsLeftBehind(ctx, id, desired.recurrence, server.recurrence)) ? { afterChildren: true } : {}),
        operation: "CALENDAR_EVENT_SERIES_EDIT",
        body: { scope: "ENTIRE_SERIES", event: eventBody(desired), status: desired.status },
      };
    if (splitBefore && splitBefore !== server.splitBefore) {
      let successor: BlockRow | undefined;
      for (const row of await blocksTable(ctx.db).toArray()) if (row.calendar?.previousSeriesId === id && !(await ctx.rev("CALENDAR_EVENT", row.id))) successor = row;
      if (successor) {
        await alignNew(ctx, successor.id);
        successor = (await blocksTable(ctx.db).get(successor.id))!;
        const extras = extrasOf(successor, "");
        // Occurrence edits never sent go first: the server takes none past the split.
        return {
          afterChildren: true,
          operation: "CALENDAR_EVENT_SERIES_EDIT",
          clientEntryId: await ctx.serverId("CALENDAR_EVENT", successor.id),
          body: {
            scope: "THIS_AND_FUTURE",
            recurrenceKey: splitBefore,
            event: { title: successor.title.trim(), description: extras.description, schedule: plainSchedule(scheduleOf(successor)), recurrence: extras.recurrence },
          },
        };
      }
      return { afterChildren: true, operation: "CALENDAR_EVENT_SERIES_EDIT", body: { scope: "CANCEL_FUTURE", recurrenceKey: await cancelKey(ctx, id, desired.recurrence, splitBefore) } };
    }
    return null;
  },
  async write(ctx, { localId, fields, data }) {
    const value = data as { createdAt: string; versions?: { identityTime: string; fromKey: string }[] };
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
    // The keys keep the series' first time of day (the server's `identityTime`) when the time is changed later.
    const identity = value.versions?.at(-1)?.identityTime;
    if (identity && calendar.recurrence && identity !== calendar.recurrence.localTime) calendar.identityTime = identity;
    else delete calendar.identityTime;
    if (fields.previousSeriesId) {
      calendar.previousSeriesId = await ctx.localId("CALENDAR_EVENT", fields.previousSeriesId);
      if (calendar.recurrence) calendar.fromKey = value.versions?.[0]?.fromKey ?? occurrenceKey(startDay(fields.schedule), calendar.identityTime ?? calendar.recurrence.localTime);
    }
    if (!calendar.recurrence) delete calendar.fromKey;
    // Edits of single occurrences that were never sent follow a moved start; sent ones are moved by the server.
    const before = stored?.calendar?.recurrence;
    if (before && calendar.recurrence && before.startDate !== calendar.recurrence.startDate) {
      const sent = new Set<string>();
      for (const record of await recordsUnder(ctx.db, "CALENDAR_EVENT", `${id}/`)) if (record.base) sent.add(splitEvent(record.localId).key!);
      calendar.exceptions = moveExceptions(calendar.exceptions, stored!, calendar.recurrence, calendar.identityTime ?? calendar.recurrence.localTime, (at) => !sent.has(at));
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
        if (own && calendar.exceptions[at]) calendar.exceptions = { ...calendar.exceptions, [at]: { ...exception, title: own.title, description: own.description, schedule: plainSchedule(own.schedule) } };
      }
    }
    next.calendar = calendar;
    await putBlock(ctx, stored, next);
    if (!stored) await refillRecords(ctx, [blockRecordKind], id);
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
