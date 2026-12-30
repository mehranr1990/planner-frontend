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
