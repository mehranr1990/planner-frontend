/*
 * What happens to the single-occurrence edits of a series when its definition changes (same rule as the Backend's
 * CALENDAR_EVENT_SERIES_REPLACE): one whose day is still a day of the series keeps its key; otherwise it moves by as
 * many days as the series start moved; one that fits neither is dropped.
 */
import { addDaysToDay, diffDays } from "@/lib/dates/clock-time";
import { matchesDate, type RecurrenceDefinition } from "../../rules/recurrence";
import { occurrenceKey, occurrenceSchedule } from "./calendar-expansion";
import type { BlockRow, CalendarExtras, CalendarScheduleValue } from "./rows";

type Exceptions = CalendarExtras["exceptions"];

const shiftSchedule = (value: CalendarScheduleValue, days: number): CalendarScheduleValue =>
  value.kind === "ALL_DAY"
    ? { ...value, startDate: addDaysToDay(value.startDate, days), endDate: addDaysToDay(value.endDate, days) }
    : { ...value, localStart: `${addDaysToDay(value.localStart.slice(0, 10), days)}${value.localStart.slice(10)}`, localEnd: `${addDaysToDay(value.localEnd.slice(0, 10), days)}${value.localEnd.slice(10)}` };

const wall = (value: CalendarScheduleValue) => (value.kind === "ALL_DAY" ? `${value.startDate}/${value.endDate}` : `${value.localStart}/${value.localEnd}`);

const startDayOf = (value: CalendarScheduleValue) => (value.kind === "ALL_DAY" ? value.startDate : value.localStart.slice(0, 10));

/** A change of a series an ordinary edit cannot express (the Backend's SERIES_REPLACE): only it drops occurrence edits. */
export const replacesDefinition = (splitBefore: string | null | undefined, before: CalendarScheduleValue, after: CalendarScheduleValue): boolean =>
  !!splitBefore || startDayOf(before) !== startDayOf(after) || before.kind !== after.kind;

/**
 * Repairs splits made before schema v17: a "this and following" split left days edited earlier in the old series
 * without leaving them out of the new one, and those edits are now shown past the split. Where the series that covers
 * the day can leave it out, it does; otherwise (an edit of its own, a canceled rest) the old edit is canceled, which
 * is how it looked before. Changes `rows` in place and returns the changed ones.
 */
export function hideSplitEdits(rows: BlockRow[]): BlockRow[] {
  const next = new Map<string, BlockRow[]>();
  for (const row of rows) {
    const previous = row.calendar?.previousSeriesId;
    if (previous) next.set(previous, [...(next.get(previous) ?? []), row]);
  }
  const startOf = (row: BlockRow) => (row.calendar!.fromKey ?? row.calendar!.recurrence?.startDate ?? "").slice(0, 10);
  const endedOn = (row: BlockRow, date: string) => !!row.calendar!.splitBefore && date >= row.calendar!.splitBefore.slice(0, 10);
  /** The series that continues `row` on `date` (last of the path), with those before it. */
  const covering = (row: BlockRow, date: string): BlockRow[] | null => {
    let found = row;
    const path: BlockRow[] = [];
    const seen = new Set<string>([row.id]);
    while (endedOn(found, date)) {
      const successor: BlockRow | undefined = (next.get(found.id) ?? []).filter((r) => !seen.has(r.id) && startOf(r) <= date).sort((a, b) => startOf(b).localeCompare(startOf(a)))[0];
      if (!successor) return null;
      seen.add(successor.id);
      path.push(successor);
      found = successor;
    }
    return path;
  };
  const changed = new Set<BlockRow>();
  for (const row of rows) {
    const extras = row.calendar;
    if (!extras?.splitBefore) continue;
    for (const [key, exception] of Object.entries(extras.exceptions)) {
      if (key < extras.splitBefore || exception.status === "CANCELED") continue;
      const date = key.slice(0, 10);
      const path = covering(row, date);
      const last = path?.at(-1)?.calendar;
      if (last?.recurrence && last.status !== "CANCELED" && !Object.keys(last.exceptions).some((at) => at.startsWith(date))) {
        // Every series on the way leaves it out too, as the Backend's split does.
        for (const successor of path!) {
          const rule = successor.calendar!.recurrence;
          if (!rule || rule.exclusionDates.includes(date)) continue;
          successor.calendar!.recurrence = { ...rule, exclusionDates: [...rule.exclusionDates, date].sort() };
          changed.add(successor);
        }
      } else {
        extras.exceptions[key] = { ...exception, status: "CANCELED", rev: exception.rev + 1 };
        changed.add(row);
      }
    }
  }
  return [...changed];
}

/**
 * `old` = the series before the change. `time` = the time part of the keys (the series' identity time, which a later
 * time change does not alter). A moved occurrence that had only followed its series follows it to the new day.
 */
export function moveExceptions(exceptions: Exceptions, old: BlockRow, after: RecurrenceDefinition, time: string, movable: (key: string) => boolean = () => true): Exceptions {
  const before = old.calendar!.recurrence!;
  const delta = diffDays(before.startDate, after.startDate);
  const out: Exceptions = {};
  const moved: [string, Exceptions[string]][] = [];
  for (const [key, exception] of Object.entries(exceptions)) {
    const date = key.slice(0, 10);
    if (!movable(key) || (key === occurrenceKey(date, time) && matchesDate(after, date))) out[key] = exception;
    else if (delta) {
      const next = { ...exception };
      const generated = next.schedule && occurrenceSchedule(old, before, date);
      if (next.schedule && generated && wall(next.schedule) === wall(generated.schedule)) delete next.schedule;
      else if (next.schedule) next.schedule = shiftSchedule(next.schedule, delta);
      moved.push([addDaysToDay(date, delta), next]);
    }
  }
  for (const [date, exception] of moved) {
    const key = occurrenceKey(date, time);
    if (matchesDate(after, date) && !out[key]) out[key] = exception;
  }
  return out;
}

/**
 * The series with its occurrence keys (single-occurrence edits, split boundary, first key) on `time`, or null when
 * they are already there. A series the server gets for the first time is keyed by its own time of day; one it
 * already holds keeps the identity time the server says.
 */
export function rekeySeries(calendar: CalendarExtras, time: string): CalendarExtras | null {
  const rule = calendar.recurrence;
  if (!rule || (calendar.identityTime ?? rule.localTime) === time) return null;
  const move = (key: string) => occurrenceKey(key.slice(0, 10), time);
  const next: CalendarExtras = { ...calendar, exceptions: Object.fromEntries(Object.entries(calendar.exceptions).map(([key, value]) => [move(key), value])) };
  if (next.splitBefore) next.splitBefore = move(next.splitBefore);
  if (next.fromKey) next.fromKey = move(next.fromKey);
  if (time === rule.localTime) delete next.identityTime;
  else next.identityTime = time;
  return next;
}
