import type { RequestBody, RequestInitFor, ResponseData } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { TimeBlock } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay, dayOfInstant, diffDays, parseDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { LocalStorageError, type LocalDb } from "../../db";
import { isRecurrenceDefinition, type RecurrenceDefinition } from "../../rules/recurrence";
import { isValidTimeZone } from "../../rules/wall-time";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable, type TaskRow } from "../shared/task-rows";
import { insertBlock, removeBlock, updateBlock } from "./block-store";
import { moveExceptions, replacesDefinition } from "./series-exceptions";
import { expandSeries, occurrenceAt, occurrenceId, occurrenceKey, scheduleInstants } from "./calendar-expansion";
import { blockTombstones, blocksTable, byStart, overlapsDay, toBlock, transact, type BlockRow, type CalendarExtras, type CalendarScheduleValue } from "./rows";
import { createLocalWorkingHoursRepository, saveWorkingHoursAtRevision } from "./working-hours-repo";

/*
 * The calendar + planning members of the HTTP-shaped `personalGap` client that the Calendar and Planning screens
 * call (src/data/api/api-personal-gap-services.ts): the same method names and `{ path, query, header, body }` inits,
 * DTOs typed from the OpenAPI, so the screens are reused unchanged (same approach as repos/notes).
 *
 * Storage: an event / time block is one \`planBlocks\` row (lane B) whose \`calendar\` field holds what a TimeBlock
 * lacks (description, status, recurrence, exceptions). A recurring event is a row with \`recurrence\`; day reads
 * expand it (calendar-expansion.ts). Every write is ONE transaction: the row and its single outbox op.
 * Local differences: \`If-Match\` is checked against the row's local rev (stale -> 409), \`Idempotency-Key\` is ignored
 * (a local call is not retried), spaceId / createdByUserId have no honest value ("local"), and failures are
 * ApiHttpError(400 | 404 | 409).
 *
 * A time block may link a personal task (the Calendar record editor's "linked task"), like the Backend's `link()`
 * (calendar.service.ts): the task must exist (404), be at the revision the caller read (409) and be open (400); the
 * block is then a `kind: "task"` block, so Task -> block follow (coupling.ts) applies to it. Linking writes only the
 * block, never the task. The DTO's `taskDisposition` is READY / STALE (the task was edited since) / COMPLETED /
 * DELETED (the Backend's BLOCKED and master tasks do not exist locally: a recurring task is its own master and stays
 * linkable). Blocks that scheduling a task made (`blocks.schedule`) are listed as time blocks too, as online.
 */

export const LOCAL_ID = "local";
const TITLE_MAX = 300;
const DESCRIPTION_MAX = 20000;
const MAX_SPAN_DAYS = 366;
const CONFLICT_DAYS_MAX = 93;
const DEFAULT_PAGE = 50;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/;

type EventDto = ResponseData<"/api/v1/calendar/events/{id}", "get">;
type TimeBlockDto = ResponseData<"/api/v1/calendar/time-blocks/{id}", "get">;
type EventBody = RequestBody<"/api/v1/calendar/events", "post">;
type EventPatch = RequestBody<"/api/v1/calendar/events/{id}", "patch">;
type ScheduleInput = EventBody["schedule"];
type SeriesBody = RequestBody<"/api/v1/calendar/events/{id}/series", "post">;
export type Header = Record<string, string> | undefined;
export type Page<T> = { items: T[]; nextCursor: string | null };
export type ListQuery = { limit?: string; cursor?: string } | undefined;

export const bad = () => new ApiHttpError(400, undefined, undefined);
export const missing = () => new ApiHttpError(404, undefined, undefined);
export const stale = () => new ApiHttpError(409, undefined, undefined);

/** `If-Match: "3"` -> 3; a missing or malformed header is a 400 (the screens always send it). */
export function ifMatch(header: Header): number {
  const raw = header?.["If-Match"] ?? header?.["if-match"];
  const rev = Number(String(raw ?? "").replace(/^W\//, "").replace(/"/g, ""));
  if (!Number.isInteger(rev) || rev < 1) throw bad();
  return rev;
}

export function page<T>(items: T[], query: ListQuery): Page<T> {
  const limit = Math.min(Math.max(Number(query?.limit ?? DEFAULT_PAGE) || DEFAULT_PAGE, 1), 100);
  const start = Math.max(Number(query?.cursor ?? 0) || 0, 0);
  return { items: items.slice(start, start + limit), nextCursor: start + limit < items.length ? String(start + limit) : null };
}

/** Domain errors thrown inside a transaction come out wrapped by writeAtomic: restore them (RepositoryError -> HTTP status). */
function unwrap(error: unknown): never {
  const inner = error instanceof LocalStorageError && (error.cause instanceof ApiHttpError || error.cause instanceof RepositoryError) ? error.cause : error;
  if (inner instanceof RepositoryError) {
    if (inner.code === "invalid") throw bad();
    if (inner.code === "not-found") throw missing();
    if (inner.code === "conflict") throw stale();
  }
  throw inner;
}
export const guarded = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
  try {
    return await fn(...args);
  } catch (error) {
    return unwrap(error);
  }
};

// ── Validation ───────────────────────────────────────────────────────────

function cleanTitle(value: unknown): string {
  if (typeof value !== "string") throw bad();
  const title = value.trim();
  if (title === "" || title.length > TITLE_MAX) throw bad();
  return title;
}

function cleanDescription(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > DESCRIPTION_MAX) throw bad();
  return value.trim() === "" ? null : value.trim();
}

/** A request schedule as stored: valid zone and days, end after start, at most 366 days, no DST-gap wall time. */
function normalizeSchedule(input: ScheduleInput | undefined, timedOnly = false): CalendarScheduleValue {
  if (!input || typeof input.timezone !== "string" || !isValidTimeZone(input.timezone)) throw bad();
  if (input.kind === "ALL_DAY") {
    if (timedOnly || parseDay(input.startDate) === null || parseDay(input.endDate) === null) throw bad();
    const days = diffDays(input.startDate, input.endDate);
    if (days < 1 || days > MAX_SPAN_DAYS) throw bad();
    return { kind: "ALL_DAY", timezone: input.timezone, startDate: input.startDate, endDate: input.endDate };
  }
  if (input.kind !== "TIMED" || !LOCAL_TIME.test(input.localStart) || !LOCAL_TIME.test(input.localEnd)) throw bad();
  if (parseDay(input.localStart.slice(0, 10)) === null || parseDay(input.localEnd.slice(0, 10)) === null) throw bad();
  const schedule: CalendarScheduleValue = { kind: "TIMED", timezone: input.timezone, localStart: input.localStart, localEnd: input.localEnd };
  const at = scheduleInstants(schedule);
  // A DST-gap wall time does not exist: refuse it (the API answers VALIDATION_ERROR / DST_GAP).
  if (!at || at.endMs <= at.startMs || at.endMs - at.startMs > MAX_SPAN_DAYS * 86_400_000) throw bad();
  return schedule;
}

/** A recurrence definition tied to its event's schedule (the occurrence time and zone are the event's own). */
function normalizeRecurrence(input: unknown, schedule: CalendarScheduleValue): RecurrenceDefinition {
  const raw = input as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") throw bad();
  const startDate = schedule.kind === "ALL_DAY" ? schedule.startDate : schedule.localStart.slice(0, 10);
  const def = { ...raw, version: 1, startDate, timezone: schedule.timezone, localTime: schedule.kind === "ALL_DAY" ? "00:00" : schedule.localStart.slice(11, 16) };
  if (!isRecurrenceDefinition(def)) throw bad();
  return def;
}

// ── Row <-> DTO ──────────────────────────────────────────────────────────

const isoOf = (ms: number) => new Date(ms).toISOString();

/** The row's schedule; a block made by another lane (no calendar record) gets one derived from its instants. */
function scheduleOf(row: BlockRow): CalendarScheduleValue {
  if (row.calendarSchedule) return row.calendarSchedule;
  const timezone = getPlannerTimeZone();
  if (row.allDay) return { kind: "ALL_DAY", timezone, startDate: dayOfInstant(row.start), endDate: addDaysToDay(dayOfInstant(new Date(Date.parse(row.end) - 1).toISOString()), 1) };
  const wall = (instant: string) => `${dayOfInstant(instant)}T${new Date(instant).toLocaleTimeString("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
  return { kind: "TIMED", timezone, localStart: wall(row.start), localEnd: wall(row.end) };
}

function extrasOf(row: BlockRow): CalendarExtras {
  return row.calendar ?? { description: null, status: "ACTIVE", createdAt: isoOf(row.updatedAt), recurrence: null, exceptions: {} };
}

function scheduleDto(schedule: CalendarScheduleValue, row?: { start: string; end: string }): EventDto["schedule"] {
  if (schedule.kind === "ALL_DAY") return { ...schedule, startAt: null, endAt: null };
  const at = row ?? scheduleInstants(schedule);
  return { ...schedule, startAt: at ? isoOf(Date.parse(at.start)) : null, endAt: at ? isoOf(Date.parse(at.end)) : null };
}

function baseDto(row: BlockRow) {
  const extras = extrasOf(row);
  return {
    id: row.id,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: row.rev,
    createdAt: extras.createdAt,
    updatedAt: isoOf(row.updatedAt),
    deletedAt: null,
    title: row.title,
    status: extras.status,
    schedule: scheduleDto(scheduleOf(row), row),
    foldPolicy: "EARLIER" as const,
    gapPolicy: "REJECT_EXPLICIT_SKIP_RECURRENCE" as const,
  };
}

function eventDto(row: BlockRow): EventDto {
  const extras = extrasOf(row);
  return {
    ...baseDto(row),
    description: extras.description,
    seriesId: null,
    recurrenceKey: null,
    previousSeriesId: extras.previousSeriesId ?? null,
    splitBefore: extras.splitBefore ?? null,
    recurrence: structuredClone(extras.recurrence),
  };
}

type Disposition = NonNullable<TimeBlockDto["taskDisposition"]>;

/** Like the Backend's blockView: a missing task is DELETED (locally a deleted task leaves no row); done is COMPLETED. */
function dispositionOf(row: BlockRow, task: TaskRow | undefined): Disposition {
  if (!task) return "DELETED";
  if (task.status === "done") return "COMPLETED";
  const selected = extrasOf(row).selectedTaskRevision;
  return selected !== undefined && selected !== null && selected !== task.rev ? "STALE" : "READY";
}

function timeBlockDto(row: BlockRow, task: TaskRow | undefined): TimeBlockDto {
  if (!row.taskId) return { ...baseDto(row), taskId: null, selectedTaskRevision: null, taskDisposition: null };
  return { ...baseDto(row), taskId: row.taskId, selectedTaskRevision: extrasOf(row).selectedTaskRevision ?? null, taskDisposition: dispositionOf(row, task) };
}

/** The exception record of one occurrence (THIS_OCCURRENCE answers with it). */
function exceptionDto(master: BlockRow, key: string): EventDto | null {
  const occurrence = occurrenceAt(master, key);
  if (!occurrence) return null;
  return {
    ...eventDto(master),
    id: occurrenceId(master.id, key),
    revision: occurrence.rev,
    title: occurrence.title,
    status: occurrence.status,
    schedule: scheduleDto(occurrence.schedule, occurrence.at),
    description: occurrence.description,
    seriesId: master.id,
    recurrenceKey: key,
    previousSeriesId: null,
    splitBefore: null,
    recurrence: null,
  };
}

const isEvent = (row: BlockRow) => row.calendarKind === "EVENT" && row.kind === "event";
// A task block (made by scheduling the task or by linking a time block) is a time block with a task online as well.
const isTimeBlock = (row: BlockRow) => row.kind === "task" || (row.calendarKind === "TIME_BLOCK" && row.kind === "event");

function sortedByCreation(rows: BlockRow[]): BlockRow[] {
  const created = (row: BlockRow) => Date.parse(extrasOf(row).createdAt);
  return rows.sort((a, b) => created(a) - created(b) || (a.id < b.id ? -1 : 1));
}

/** A block carrying `title` and `schedule` (instants resolved in the schedule's own zone). */
function withSchedule(block: TimeBlock, title: string, schedule: CalendarScheduleValue): TimeBlock {
  const at = scheduleInstants(schedule);
  if (!at) throw bad();
  const next: TimeBlock = { ...block, title, start: at.start, end: at.end, calendarSchedule: schedule };
  if (schedule.kind === "ALL_DAY") next.allDay = true;
  else delete next.allDay;
  return next;
}

// ── The services ─────────────────────────────────────────────────────────

export function createLocalCalendarGap(db: LocalDb, ctx: LocalRepoContext) {
  const tables = () => [blocksTable(db), blockTombstones(db), tasksTable(db)];
  const workingHours = createLocalWorkingHoursRepository(db, ctx);

  async function rowOf(id: string, matches: (row: BlockRow) => boolean): Promise<BlockRow> {
    const row = await blocksTable(db).get(id);
    if (!row || !matches(row)) throw missing();
    return row;
  }

  /** Reads inside the writing transaction, so the revision check and the write cannot be separated. */
  async function atRevision(id: string, header: Header, matches: (row: BlockRow) => boolean): Promise<BlockRow> {
    const expected = ifMatch(header);
    const row = await rowOf(id, matches);
    if (row.rev !== expected) throw stale();
    return row;
  }

  /** The task a block links to, checked like the Backend's `link()`; read inside the writing transaction. */
  async function linkableTask(taskId: string, taskRevision: number | undefined): Promise<TaskRow> {
    const task = await tasksTable(db).get(taskId);
    if (!task) throw missing();
    if (task.rev !== taskRevision) throw stale();
    // TASK_NOT_ACTIONABLE: a completed task cannot be scheduled.
    if (task.status === "done") throw bad();
    return task;
  }

  const tasksOf = async (rows: BlockRow[]): Promise<Map<string, TaskRow>> =>
    new Map((await tasksTable(db).bulkGet(rows.flatMap((row) => (row.taskId ? [row.taskId] : [])))).filter((task): task is TaskRow => !!task).map((task) => [task.id, task]));

  async function timeBlockDtos(rows: BlockRow[]): Promise<TimeBlockDto[]> {
    const tasks = await tasksOf(rows);
    return rows.map((row) => timeBlockDto(row, row.taskId ? tasks.get(row.taskId) : undefined));
  }

  async function createRecord(kind: "EVENT" | "TIME_BLOCK", title: string, schedule: CalendarScheduleValue, extras: Omit<CalendarExtras, "createdAt" | "status" | "exceptions"> & Partial<CalendarExtras>, link?: { taskId: string; taskRevision: number | undefined }): Promise<BlockRow> {
    const id = ctx.newId();
    const calendar: CalendarExtras = { status: "ACTIVE", exceptions: {}, ...extras, createdAt: ctx.now() };
    // ctx.now() is the planner-zone instant; the DTO shows it as written.
    return transact(db, tables(), async (emit) => {
      const base: TimeBlock = { id, title, start: "", end: "", scope: "personal", kind: "event", calendarKind: kind, calendarResourceId: id };
      if (link) {
        const task = await linkableTask(link.taskId, link.taskRevision);
        Object.assign(base, { kind: "task", scope: task.scope, taskId: task.id });
        calendar.selectedTaskRevision = task.rev;
      }
      return insertBlock(db, withSchedule(base, title, schedule), ctx.clock(), emit, calendar);
    });
  }

  async function saveEvent(row: BlockRow, patch: EventPatch, requireNonRecurring: boolean): Promise<BlockRow> {
    const extras = extrasOf(row);
    if (requireNonRecurring && extras.recurrence) throw bad();
    const title = patch.title === undefined ? row.title : cleanTitle(patch.title);
    const schedule = patch.schedule === undefined ? scheduleOf(row) : normalizeSchedule(patch.schedule);
    const next: CalendarExtras = { ...extras, description: patch.description === undefined ? extras.description : cleanDescription(patch.description), status: patch.status ?? extras.status };
    // Not in the API's PATCH, but the Event screen sends it when a one-off event gets a repeat rule.
    if ("recurrence" in patch && patch.recurrence) {
      next.recurrence = normalizeRecurrence(patch.recurrence, schedule);
      delete next.identityTime;
    }
    return transact(db, tables(), async (emit) => {
      const current = await blocksTable(db).get(row.id);
      if (!current || current.rev !== row.rev) throw stale();
      return updateBlock(db, current, withSchedule(toBlock(current), title, schedule), ctx.clock(), emit, next);
    });
  }

  const calendar = {
    getEvents: guarded(async (init: RequestInitFor<"/api/v1/calendar/events", "get">) => {
      const rows = sortedByCreation((await blocksTable(db).toArray()).filter(isEvent));
      return page(rows.map(eventDto), init.query);
    }),

    getEventsById: guarded(async (init: RequestInitFor<"/api/v1/calendar/events/{id}", "get">) => eventDto(await rowOf(init.path.id, isEvent))),

    createEvents: guarded(async (init: RequestInitFor<"/api/v1/calendar/events", "post">) => {
      const body = init.body;
      const title = cleanTitle(body.title);
      const description = cleanDescription(body.description);
      const schedule = normalizeSchedule(body.schedule);
      const recurrence = body.recurrence ? normalizeRecurrence(body.recurrence, schedule) : null;
      return eventDto(await createRecord("EVENT", title, schedule, { description, recurrence }));
    }),

    updateEventsById: guarded(async (init: RequestInitFor<"/api/v1/calendar/events/{id}", "patch">) => {
      const row = await atRevision(init.path.id, init.header, isEvent);
      return eventDto(await saveEvent(row, init.body, true));
    }),

    removeEventsById: guarded(async (init: RequestInitFor<"/api/v1/calendar/events/{id}", "delete">) => {
      const expected = ifMatch(init.header);
      await transact(db, tables(), async (emit) => {
        const row = await blocksTable(db).get(init.path.id);
        if (!row || !isEvent(row)) throw missing();
        if (row.rev !== expected) throw stale();
        await removeBlock(db, row, ctx.clock(), emit);
      });
      return undefined;
    }),

    createEventsByIdSeries: guarded(async (init: RequestInitFor<"/api/v1/calendar/events/{id}/series", "post">) => {
      const body: SeriesBody = init.body;
      const expected = ifMatch(init.header);
      const eventBody = "event" in body ? body.event : undefined;
      // Validate the request before the transaction opens, so a bad body writes nothing.
      const schedule = eventBody ? normalizeSchedule(eventBody.schedule) : undefined;
      const title = eventBody ? cleanTitle(eventBody.title) : undefined;
      const description = eventBody ? cleanDescription(eventBody.description) : undefined;
      const patch = body.scope === "THIS_OCCURRENCE" ? body.patch : undefined;
      const patchSchedule = patch?.schedule ? normalizeSchedule(patch.schedule) : undefined;
      const patchTitle = patch?.title === undefined ? undefined : cleanTitle(patch.title);
      const patchDescription = patch?.description === undefined ? undefined : cleanDescription(patch.description);

      return transact(db, tables(), async (emit) => {
        const master = await blocksTable(db).get(init.path.id);
        if (!master || !isEvent(master) || !master.calendar?.recurrence) throw missing();
        if (master.rev !== expected) throw stale();
        const extras = master.calendar;
        const now = ctx.clock();

        if (body.scope === "ENTIRE_SERIES") {
          // `recurrence: null` = stop repeating; absent = keep the rule.
          const removed = (eventBody as { recurrence?: unknown }).recurrence === null;
          const next: CalendarExtras = { ...extras, description: description! };
          if (removed) {
            next.recurrence = null;
            next.exceptions = {};
            delete next.identityTime;
            delete next.splitBefore;
            delete next.fromKey;
          } else {
            const before = extras.recurrence!;
            const def = normalizeRecurrence(eventBody!.recurrence ?? before, schedule!);
            // A time change keeps the occurrence keys (as the server does), so single-occurrence edits stay attached.
            const time = extras.identityTime ?? before.localTime;
            next.recurrence = def;
            if (time === def.localTime) delete next.identityTime;
            else next.identityTime = time;
            // As online, an edited occurrence is a copy of its own: a later change of the series does not alter it.
            const changes = master.title !== title || extras.description !== description || JSON.stringify(scheduleOf(master)) !== JSON.stringify(schedule);
            const own = changes
              ? Object.fromEntries(
                  Object.entries(extras.exceptions).map(([at, exception]) => {
                    const found = occurrenceAt(master, at);
                    return [at, found ? { ...exception, title: found.title, description: found.description, schedule: found.schedule } : exception];
                  }),
                )
              : extras.exceptions;
            // As the Backend: only a rewrite of the definition drops or moves edits; an ordinary edit keeps them.
            next.exceptions = replacesDefinition(extras.splitBefore, scheduleOf(master), schedule!) ? moveExceptions(own, master, def, time) : own;
            // As the Backend: a start moved to or past the split would leave no occurrence, so the split moves along. Not
            // when a later series continues this one: it has those days, and a moved split would show them twice.
            const delta = diffDays(before.startDate, def.startDate);
            const continued = !!next.splitBefore && (await blocksTable(db).toArray()).some((row) => row.calendar?.previousSeriesId === master.id);
            if (next.splitBefore && !continued && delta > 0 && def.startDate >= next.splitBefore.slice(0, 10)) next.splitBefore = occurrenceKey(addDaysToDay(next.splitBefore.slice(0, 10), delta), time);
            if (next.fromKey && def.startDate !== before.startDate) next.fromKey = occurrenceKey(def.startDate, time);
          }
          const row = await updateBlock(db, master, withSchedule(toBlock(master), title!, schedule!), now, emit, next);
          return { event: eventDto(row), exception: null, successor: null };
        }

        const key = body.recurrenceKey;
        const occurrence = occurrenceAt(master, key);
        if (!occurrence) throw missing();

        if (body.scope === "CANCEL_FUTURE") {
          // Edited occurrences from there on are canceled with the rest.
          const exceptions = Object.fromEntries(
            Object.entries(extras.exceptions).map(([at, exception]) => [at, at >= key && exception.status !== "CANCELED" ? { ...exception, status: "CANCELED" as const, rev: exception.rev + 1 } : exception]),
          );
          const row = await updateBlock(db, master, toBlock(master), now, emit, { ...extras, exceptions, splitBefore: extras.splitBefore && extras.splitBefore < key ? extras.splitBefore : key });
          return { event: eventDto(row), exception: null, successor: null };
        }

        if (body.scope === "THIS_OCCURRENCE") {
          if (body.exceptionRevision !== occurrence.rev) throw stale();
          const previous = extras.exceptions[key];
          const exception = {
            ...previous,
            rev: occurrence.rev + 1,
            ...(patchTitle === undefined ? {} : { title: patchTitle }),
            ...(patchDescription === undefined && patch?.description === undefined ? {} : { description: patchDescription ?? null }),
            ...(patchSchedule ? { schedule: patchSchedule } : {}),
            ...(patch?.status ? { status: patch.status } : {}),
          };
          const row = await updateBlock(db, master, toBlock(master), now, emit, { ...extras, exceptions: { ...extras.exceptions, [key]: exception } });
          return { event: eventDto(row), exception: exceptionDto(row, key), successor: null };
        }

        // THIS_AND_FUTURE: the old series stops before the occurrence, a new one (same owner) starts from it.
        // As the Backend: not from an edited day the series already ended before (its days belong to the later one).
        if (extras.splitBefore && key >= extras.splitBefore) throw stale();
        const rule = normalizeRecurrence(eventBody!.recurrence ?? extras.recurrence, schedule!);
        // As the Backend: a day with its own edit stays with the old series, the new one leaves it out.
        const edited = Object.keys(extras.exceptions).filter((at) => at >= key).map((at) => at.slice(0, 10));
        const def = edited.length ? { ...rule, exclusionDates: [...new Set([...rule.exclusionDates, ...edited])].sort() } : rule;
        const successorId = ctx.newId();
        const successorBase: TimeBlock = { id: successorId, title: title!, start: "", end: "", scope: master.scope, kind: "event", calendarKind: "EVENT", calendarResourceId: successorId };
        if (master.energy) successorBase.energy = master.energy;
        // As the Backend: splitting before the day this series already ends on (canceled, or continued by a later
        // series), the new one ends on that day too, keyed by its own time. It goes between this one and a later one
        // (a series has one direct successor).
        const bound = extras.splitBefore && key < extras.splitBefore ? occurrenceKey(extras.splitBefore.slice(0, 10), def.localTime) : undefined;
        const later = extras.splitBefore && key < extras.splitBefore ? (await blocksTable(db).toArray()).find((row) => row.calendar?.previousSeriesId === master.id) : undefined;
        const successor = await insertBlock(
          db,
          withSchedule(successorBase, title!, schedule!),
          now,
          emit,
          // The successor's own first key: a later/earlier time or another start day must not hide its first occurrence.
          { description: description!, status: "ACTIVE", createdAt: ctx.now(), recurrence: def, exceptions: {}, previousSeriesId: master.id, fromKey: occurrenceKey(schedule!.kind === "ALL_DAY" ? schedule!.startDate : schedule!.localStart.slice(0, 10), def.localTime), ...(bound ? { splitBefore: bound } : {}) },
        );
        if (later) await updateBlock(db, later, toBlock(later), now, emit, { ...later.calendar!, previousSeriesId: successorId });
        const old = await updateBlock(db, master, toBlock(master), now, emit, { ...extras, splitBefore: extras.splitBefore && extras.splitBefore < key ? extras.splitBefore : key });
        return { event: eventDto(old), exception: null, successor: eventDto(successor) };
      });
    }),

    getTimeBlocks: guarded(async (init: RequestInitFor<"/api/v1/calendar/time-blocks", "get">) => {
      const rows = sortedByCreation((await blocksTable(db).toArray()).filter(isTimeBlock));
      return page(await timeBlockDtos(rows), init.query);
    }),

    getTimeBlocksById: guarded(async (init: RequestInitFor<"/api/v1/calendar/time-blocks/{id}", "get">) => (await timeBlockDtos([await rowOf(init.path.id, isTimeBlock)]))[0]!),

    createTimeBlocks: guarded(async (init: RequestInitFor<"/api/v1/calendar/time-blocks", "post">) => {
      const body = init.body;
      const title = cleanTitle(body.title);
      const schedule = normalizeSchedule(body.schedule, true);
      const link = body.taskId ? { taskId: body.taskId, taskRevision: body.taskRevision } : undefined;
      return (await timeBlockDtos([await createRecord("TIME_BLOCK", title, schedule, { description: null, recurrence: null }, link)]))[0]!;
    }),

    updateTimeBlocksById: guarded(async (init: RequestInitFor<"/api/v1/calendar/time-blocks/{id}", "patch">) => {
      const body = init.body;
      const expected = ifMatch(init.header);
      const title = body.title === undefined ? undefined : cleanTitle(body.title);
      // An all-day block's schedule is metadata only (the screen never sends one for it).
      const schedule = body.schedule === undefined ? undefined : normalizeSchedule(body.schedule, true);
      const row = await transact(db, tables(), async (emit) => {
        const row = await blocksTable(db).get(init.path.id);
        if (!row || !isTimeBlock(row)) throw missing();
        if (row.rev !== expected) throw stale();
        const extras = extrasOf(row);
        let block = withSchedule(toBlock(row), title ?? row.title, schedule ?? scheduleOf(row));
        let selectedTaskRevision = extras.selectedTaskRevision;
        // `taskId` absent keeps the link, null unlinks, an id (re)links at the revision the caller read.
        if (typeof body.taskId === "string") {
          const task = await linkableTask(body.taskId, body.taskRevision);
          block = { ...block, kind: "task", scope: task.scope, taskId: task.id };
          delete block.done;
          selectedTaskRevision = task.rev;
        } else if (body.taskId === null && row.taskId) {
          const { taskId: _taskId, done: _done, ...rest } = block;
          block = { ...rest, kind: "event" };
          selectedTaskRevision = null;
        }
        return updateBlock(db, row, block, ctx.clock(), emit, { ...extras, status: body.status ?? extras.status, selectedTaskRevision });
      });
      return (await timeBlockDtos([row]))[0]!;
    }),

    removeTimeBlocksById: guarded(async (init: RequestInitFor<"/api/v1/calendar/time-blocks/{id}", "delete">) => {
      const expected = ifMatch(init.header);
      await transact(db, tables(), async (emit) => {
        const row = await blocksTable(db).get(init.path.id);
        if (!row || !isTimeBlock(row)) throw missing();
        if (row.rev !== expected) throw stale();
        await removeBlock(db, row, ctx.clock(), emit);
      });
      return undefined;
    }),

    /** Advisory overlaps between timed calendar items (events, occurrences, time blocks) in [from, to). */
    getConflicts: guarded(async (init: RequestInitFor<"/api/v1/calendar/conflicts", "get">) => {
      const { from, to } = init.query;
      if (parseDay(from) === null || parseDay(to) === null || to <= from || diffDays(from, to) > CONFLICT_DAYS_MAX) throw bad();
      const rows = (await blocksTable(db).toArray()).filter((row) => row.calendarKind && row.kind === "event" && row.calendar?.status !== "CANCELED");
      const found = new Map<string, TimeBlock>();
      for (let day = from; day < to; day = addDaysToDay(day, 1)) {
        for (const row of rows) {
          for (const block of row.calendar?.recurrence ? expandSeries(row, day) : [toBlock(row)]) {
            if (!block.allDay && overlapsDay(block, day) && !found.has(block.id)) found.set(block.id, block);
          }
        }
      }
      const timed = [...found.values()].sort(byStart);
      const pairs: { left: string; right: string; startAt: string; endAt: string }[] = [];
      for (let i = 0; i < timed.length; i++) {
        for (let j = i + 1; j < timed.length; j++) {
          const a = timed[i]!;
          const b = timed[j]!;
          if (Date.parse(b.start) >= Date.parse(a.end)) break;
          const start = Math.max(Date.parse(a.start), Date.parse(b.start));
          const end = Math.min(Date.parse(a.end), Date.parse(b.end));
          if (end > start) pairs.push({ left: a.id, right: b.id, startAt: isoOf(start), endAt: isoOf(end) });
        }
      }
      return { advisory: true as const, ...page(pairs, init.query) };
    }),
    // `satisfies`: the return shapes are checked against the API's own types (the scoped Proxy erases them).
  } satisfies Partial<PersonalGapServices["calendar"]>;

  const planning = {
    getWorkingHours: guarded(async (_init?: RequestInitFor<"/api/v1/planning/working-hours", "get">) => workingHours.get()),
    setWorkingHours: guarded(async (init: RequestInitFor<"/api/v1/planning/working-hours", "put">) => {
      const expected = ifMatch(init.header);
      return saveWorkingHoursAtRevision(db, ctx, expected, init.body.workingHours as Parameters<typeof saveWorkingHoursAtRevision>[3]);
    }),
  } satisfies Partial<PersonalGapServices["planning"]>;

  // No sources other than this profile's own exist offline, and personal events/time blocks are already native blocks.
  const sharedCalendar = {
    getAggregate: async (init: RequestInitFor<"/api/v1/me/calendar/aggregate", "get">) => ({ items: [], nextCursor: null, timezone: init.query.timezone ?? getPlannerTimeZone() }),
  } satisfies Partial<PersonalGapServices["sharedCalendar"]>;

  return { calendar, planning, sharedCalendar };
}
