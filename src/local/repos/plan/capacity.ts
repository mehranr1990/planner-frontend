import type { TimeBlock } from "@/data/domain";
import type { WorkingHours, WorkingHoursState } from "@/data/personal-services";
import { addDaysToDay, dayMinutesToMs, weekdayOfDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../db";
import { resolveWallTime } from "../../rules/wall-time";
import { expandSeries } from "./calendar-expansion";
import { blocksTable, overlapsDay, toBlock, workingHoursTable, type BlockRow } from "./rows";

/*
 * Schedule capacity, the same arithmetic as the API (Backend planning/domain/working-hours.ts + working-hours.service):
 * available = the day's working intervals (a date exception replaces the weekday's), busy = timed blocks clipped to
 * the day, reserved = busy inside available (unions, half-open), remaining = available - reserved, overbooked =
 * max(0, busy - available). No configuration = UNKNOWN (null figures, never invented); an interval end point that
 * does not exist (DST gap) = DST_GAP. Busy blocks here are the profile's timed events, time blocks and task blocks
 * (not all-day, not canceled, not breaks), the local counterpart of the API's events + time blocks.
 */

export interface Span {
  start: number;
  end: number;
}

export function union(values: readonly Span[]): Span[] {
  const result: Span[] = [];
  for (const row of [...values].sort((a, b) => a.start - b.start)) {
    if (row.end <= row.start) continue;
    const last = result.at(-1);
    if (last && row.start <= last.end) last.end = Math.max(last.end, row.end);
    else result.push({ ...row });
  }
  return result;
}

export const spanMinutes = (rows: readonly Span[]): number => union(rows).reduce((sum, row) => sum + (row.end - row.start) / 60_000, 0);

export function measureCapacity(available: readonly Span[], busy: readonly Span[]) {
  const a = union(available);
  const b = union(busy);
  const inside: Span[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (end > start) inside.push({ start, end });
    }
  }
  const availableMinutes = spanMinutes(a);
  const reservedMinutes = spanMinutes(inside);
  const busyMinutes = spanMinutes(b);
  return { availableMinutes, reservedMinutes, busyMinutes, remainingMinutes: Math.max(0, availableMinutes - reservedMinutes), overbookedMinutes: Math.max(0, busyMinutes - availableMinutes) };
}

/** Timed blocks that occupy time on `day` (series expanded), keyed by id so a multi-day block counts once. */
export function busyBlocks(rows: readonly BlockRow[], from: string, to: string): TimeBlock[] {
  const found = new Map<string, TimeBlock>();
  for (let day = from; day < to; day = addDaysToDay(day, 1)) {
    for (const row of rows) {
      if (row.kind === "break" || row.calendar?.status === "CANCELED") continue;
      for (const block of row.calendar?.recurrence ? expandSeries(row, day) : [toBlock(row)]) {
        if (!block.allDay && block.kind !== "break" && overlapsDay(block, day) && !found.has(block.id)) found.set(block.id, block);
      }
    }
  }
  return [...found.values()];
}

export type CapacityState = "CONFIGURED" | "UNKNOWN" | "DST_GAP";

export interface CapacityDayResult {
  date: string;
  state: CapacityState;
  availableMinutes: number | null;
  busyMinutes: number;
  reservedMinutes: number | null;
  remainingMinutes: number | null;
  overbookedMinutes: number | null;
}

export function capacityDays(hours: WorkingHours | null, timezone: string, blocks: readonly TimeBlock[], start: string, days: number): CapacityDayResult[] {
  const busy: Span[] = blocks.map((block) => ({ start: Date.parse(block.start), end: Date.parse(block.end) }));
  const out: CapacityDayResult[] = [];
  for (let n = 0; n < days; n++) {
    const date = addDaysToDay(start, n);
    const dayStart = dayMinutesToMs(date, 0);
    const dayEnd = dayMinutesToMs(addDaysToDay(date, 1), 0);
    const clipped = busy.map((row) => ({ start: Math.max(row.start, dayStart), end: Math.min(row.end, dayEnd) })).filter((row) => row.end > row.start);
    const intervals = hours ? (hours.exceptions.find((item) => item.date === date)?.intervals ?? hours.intervalsByWeekday[weekdayOfDay(date)]) : undefined;
    const available: Span[] = [];
    let gap = false;
    for (const item of intervals ?? []) {
      const s = resolveWallTime(`${date}T${item.start}:00`, timezone);
      const e = resolveWallTime(`${date}T${item.end}:00`, timezone);
      if (s === null || e === null) {
        gap = true;
        break;
      }
      available.push({ start: s, end: e });
    }
    out.push(
      intervals && !gap
        ? { date, state: "CONFIGURED", ...measureCapacity(available, clipped) }
        : { date, state: gap ? "DST_GAP" : "UNKNOWN", availableMinutes: null, reservedMinutes: null, remainingMinutes: null, overbookedMinutes: null, busyMinutes: spanMinutes(clipped) },
    );
  }
  return out;
}

export interface ScheduleCapacityResult {
  timezone: string;
  revision: number;
  state: CapacityState;
  days: CapacityDayResult[];
  availableMinutes: number | null;
  reservedMinutes: number | null;
  remainingMinutes: number | null;
  overbookedMinutes: number | null;
}

/**
 * Capacity of `length` days from `start` (1 = one day, 7 = an account week), blocks and hours read in one snapshot.
 * The week-level state is DST_GAP when any day is, else UNKNOWN when any day is; its sums stay null unless CONFIGURED.
 */
export async function scheduleCapacity(db: LocalDb, state: WorkingHoursState, start: string, length: number): Promise<ScheduleCapacityResult> {
  const rows = await db.transaction("r", [blocksTable(db), workingHoursTable(db)], () => blocksTable(db).toArray());
  const days = capacityDays(state.workingHours, state.timezone, busyBlocks(rows, start, addDaysToDay(start, length)), start, length);
  const overall: CapacityState = days.some((day) => day.state === "DST_GAP") ? "DST_GAP" : days.some((day) => day.state === "UNKNOWN") ? "UNKNOWN" : "CONFIGURED";
  const sum = (key: "availableMinutes" | "reservedMinutes" | "remainingMinutes" | "overbookedMinutes") => (overall === "CONFIGURED" ? days.reduce((n, day) => n + day[key]!, 0) : null);
  return { timezone: state.timezone, revision: state.revision, state: overall, days, availableMinutes: sum("availableMinutes"), reservedMinutes: sum("reservedMinutes"), remainingMinutes: sum("remainingMinutes"), overbookedMinutes: sum("overbookedMinutes") };
}
