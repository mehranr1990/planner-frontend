import type { TimeBlock } from "@/data/domain";
import { addDaysToDay, diffDays, instantAt, msToInstant } from "@/lib/dates/clock-time";
import { matchesDate, type RecurrenceDefinition } from "../../rules/recurrence";
import { resolveWallTime, wallKey } from "../../rules/wall-time";
import { overlapsDay, type BlockRow, type CalendarScheduleValue } from "./rows";

/*
 * Recurring calendar events, expanded on read (never materialised: a series has no end, and a horizon would flood
 * the outbox). Same rules as the Backend (calendar/domain/expansion.ts) and the A2 recurrence rule:
 * - an occurrence's identity (recurrence key) is `YYYY-MM-DDTHH:mm`, the local date plus the definition's localTime;
 * - an exception (single-occurrence edit or cancel) replaces the generated occurrence with that key;
 * - a series stops generating before `splitBefore` (CANCEL_FUTURE / THIS_AND_FUTURE); edited occurrences stay;
 * - an occurrence keeps the master's ELAPSED length; one whose wall time falls in a DST gap is skipped (the Backend
 *   reports it as SKIPPED/DST_GAP; the domain TimeBlock has no such status, so it simply does not appear);
 *   a repeated wall time (fold) takes the earlier instant.
 */

export const occurrenceKey = (date: string, localTime: string): string => `${date}T${localTime}`;
export const occurrenceId = (seriesId: string, key: string): string => `${seriesId}/${key}`;
const DAY_MS = 86_400_000;

export interface ScheduleInstants {
  start: string;
  end: string;
  startMs: number;
  endMs: number;
}

/** Instants of a schedule, or null when a wall time does not exist in its zone (DST gap). */
export function scheduleInstants(schedule: CalendarScheduleValue): ScheduleInstants | null {
  if (schedule.kind === "ALL_DAY") {
    const start = instantAt(schedule.startDate, 0);
    const end = instantAt(schedule.endDate, 0);
    return { start, end, startMs: Date.parse(start), endMs: Date.parse(end) };
  }
  const startMs = resolveWallTime(`${schedule.localStart}:00`, schedule.timezone);
  const endMs = resolveWallTime(`${schedule.localEnd}:00`, schedule.timezone);
  if (startMs === null || endMs === null) return null;
  return { start: msToInstant(startMs), end: msToInstant(endMs), startMs, endMs };
}

/**
 * The schedule (and exact instants) of the occurrence on `date`, derived from the master's own schedule (null = DST
 * gap). The end is start + the master's ELAPSED length: re-resolving the end's wall time could land on the wrong
 * side of a fold.
 */
export function occurrenceSchedule(master: BlockRow, def: RecurrenceDefinition, date: string): { schedule: CalendarScheduleValue; at: ScheduleInstants } | null {
  const base = master.calendarSchedule;
  if (!base || base.kind === "ALL_DAY") {
    const days = base ? diffDays(base.startDate, base.endDate) : 1;
    const schedule: CalendarScheduleValue = { kind: "ALL_DAY", timezone: base?.timezone ?? def.timezone, startDate: date, endDate: addDaysToDay(date, days) };
    return { schedule, at: scheduleInstants(schedule)! };
  }
  const startMs = resolveWallTime(`${date}T${def.localTime}:00`, def.timezone);
  if (startMs === null) return null;
  const endMs = startMs + (Date.parse(master.end) - Date.parse(master.start));
  const schedule: CalendarScheduleValue = { kind: "TIMED", timezone: def.timezone, localStart: `${date}T${def.localTime}`, localEnd: wallKey(endMs, def.timezone).slice(0, 16) };
  return { schedule, at: { start: msToInstant(startMs), end: msToInstant(endMs), startMs, endMs } };
}

function occurrenceBlock(master: BlockRow, key: string, found: { schedule: CalendarScheduleValue; at: ScheduleInstants } | null, title: string, exceptionRev: number): TimeBlock | null {
  if (!found) return null;
  const { schedule, at } = found;
  const block: TimeBlock = {
    id: occurrenceId(master.id, key),
    title,
    start: at.start,
    end: at.end,
    scope: master.scope,
    kind: master.kind,
    calendarKind: "EVENT",
    calendarResourceId: master.id,
    calendarSchedule: schedule,
    recurrenceKey: key,
    exceptionRevision: exceptionRev,
  };
  if (schedule.kind === "ALL_DAY") block.allDay = true;
  if (master.energy) block.energy = master.energy;
  return block;
}

function withInstants(schedule: CalendarScheduleValue): { schedule: CalendarScheduleValue; at: ScheduleInstants } | null {
  const at = scheduleInstants(schedule);
  return at && { schedule, at };
}

/** The occurrences of series master `master` that overlap `day`. */
export function expandSeries(master: BlockRow, day: string): TimeBlock[] {
  const extras = master.calendar;
  const def = extras?.recurrence;
  if (!extras || !def || extras.status === "CANCELED") return [];
  const stopped = (key: string) => (!!extras.splitBefore && key >= extras.splitBefore) || (!!extras.fromKey && key < extras.fromKey);
  const base = master.calendarSchedule;
  const durationDays = !base || base.kind === "ALL_DAY" ? (base ? diffDays(base.startDate, base.endDate) : 1) : Math.ceil((Date.parse(master.end) - Date.parse(master.start)) / DAY_MS);
  const out: TimeBlock[] = [];
  const last = addDaysToDay(day, 2);
  for (let date = addDaysToDay(day, -durationDays - 2); date <= last; date = addDaysToDay(date, 1)) {
    const key = occurrenceKey(date, extras.identityTime ?? def.localTime);
    if (stopped(key) || extras.exceptions[key] || !matchesDate(def, date)) continue;
    const block = occurrenceBlock(master, key, occurrenceSchedule(master, def, date), master.title, 0);
    if (block && overlapsDay(block, day)) out.push(block);
  }
  for (const [key, exception] of Object.entries(extras.exceptions)) {
    const date = key.slice(0, 10);
    // As the Backend: an edited occurrence is shown whatever the rule or a later split says about its day.
    if (exception.status === "CANCELED") continue;
    const found = exception.schedule ? withInstants(exception.schedule) : occurrenceSchedule(master, def, date);
    const block = occurrenceBlock(master, key, found, exception.title ?? master.title, exception.rev);
    if (block && overlapsDay(block, day)) out.push(block);
  }
  return out;
}

/** The generated (or excepted) occurrence with `key`, with its title/description/schedule/status, or null when the series has no such occurrence. */
export function occurrenceAt(master: BlockRow, key: string): { schedule: CalendarScheduleValue; at: ScheduleInstants; title: string; description: string | null; status: "ACTIVE" | "CANCELED"; rev: number } | null {
  const extras = master.calendar;
  const def = extras?.recurrence;
  if (!extras || !def) return null;
  const date = key.slice(0, 10);
  const exception = extras.exceptions[key];
  // An edited occurrence stays one, also on a day the rule no longer has (it is still shown).
  if (key !== occurrenceKey(date, extras.identityTime ?? def.localTime) || (!exception && !matchesDate(def, date))) return null;
  if ((extras.splitBefore && key >= extras.splitBefore && !exception) || (extras.fromKey && key < extras.fromKey)) return null;
  const found = exception?.schedule ? withInstants(exception.schedule) : occurrenceSchedule(master, def, date);
  if (!found) return null;
  return {
    ...found,
    title: exception?.title ?? master.title,
    description: exception && "description" in exception ? (exception.description ?? null) : extras.description,
    status: exception?.status ?? "ACTIVE",
    rev: exception?.rev ?? 0,
  };
}
