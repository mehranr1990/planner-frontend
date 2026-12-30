import type { Table } from "dexie";
import type { DayPriorityRef, TimeBlock } from "@/data/domain";
import type { WorkingHours } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { diffDays, dayOfInstant, MINUTES_PER_DAY, minutesOfInstant, parseClockTime } from "@/lib/dates/clock-time";
import { instantAt } from "@/lib/dates/clock-time";
import type { RecurrenceDefinition } from "../../rules/recurrence";
import { writeAtomic, type EmitOp, type LocalDb } from "../../db";
import { StaleTaskRow } from "../shared/task-rows";

/** The schedule shapes the calendar API (and its local twin) uses for events and time blocks. */
export type CalendarScheduleValue = NonNullable<TimeBlock["calendarSchedule"]>;

/** An edit of one occurrence of a recurring event (keyed by its recurrence key). */
export interface OccurrenceException {
  /** Revision of this exception (the screen echoes it back as `exceptionRevision`). */
  rev: number;
  status?: "ACTIVE" | "CANCELED";
  title?: string;
  description?: string | null;
  schedule?: CalendarScheduleValue;
}

/**
 * What the calendar record has beyond a TimeBlock (kept on the same row so a move/resize cannot drift from it;
 * stripped by `toBlock`). A row with `recurrence` is a series master: day reads expand it, never show it.
 */
export interface CalendarExtras {
  description: string | null;
  status: "ACTIVE" | "CANCELED";
  /** ISO instant of creation. */
  createdAt: string;
  recurrence: RecurrenceDefinition | null;
  /** The time part of occurrence keys when it is no longer `recurrence.localTime` (the series time was changed). */
  identityTime?: string;
  exceptions: Record<string, OccurrenceException>;
  /** The series stops producing occurrences from this key on (CANCEL_FUTURE / THIS_AND_FUTURE). */
  splitBefore?: string | null;
  /** The series this one continues (THIS_AND_FUTURE); it produces occurrences only from `fromKey` on. */
  previousSeriesId?: string | null;
  fromKey?: string | null;
  /** Task revision a linked time block was created or last re-linked at (an edited task makes the link STALE). */
  selectedTaskRevision?: number | null;
}

/** A stored block: the domain TimeBlock plus sync bookkeeping the UI never sees. */
export interface BlockRow extends TimeBlock {
  calendar?: CalendarExtras;
  rev: number;
  /** Epoch ms of the last local write. */
  updatedAt: number;
}

export interface BlockTombstone {
  id: string;
  entityType: "block";
  deletedAt: number;
  updatedAt: number;
  /** The row's rev when it was deleted; a restore continues from here. */
  rev: number;
}

export interface PriorityRow {
  day: string;
  refs: DayPriorityRef[];
  rev: number;
  updatedAt: number;
}

export interface WorkingHoursRow {
  key: "workingHours";
  workingHours: WorkingHours | null;
  /** The revision the UI sees (the first save moves 1 -> 2, like the mock). */
  rev: number;
  updatedAt: number;
}

export const blocksTable = (db: LocalDb): Table<BlockRow, string> => db.table("planBlocks");
export const blockTombstones = (db: LocalDb): Table<BlockTombstone, string> => db.table("planTombstones");
export const prioritiesTable = (db: LocalDb): Table<PriorityRow, string> => db.table("planPriorities");
export const workingHoursTable = (db: LocalDb): Table<WorkingHoursRow, string> => db.table("planWorkingHours");

export const BLOCK_ENTITY = "block";
export const PRIORITIES_ENTITY = "dayPriorities";
export const WORKING_HOURS_ENTITY = "workingHours";

export function toBlock(row: BlockRow): TimeBlock {
  const { rev: _rev, updatedAt: _updatedAt, calendar: _calendar, ...block } = structuredClone(row);
  return block;
}

/** Key-order independent equality of two blocks (stored vs desired). */
export function sameBlock(a: TimeBlock, b: TimeBlock): boolean {
  const norm = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(norm)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .filter(([, v]) => v !== undefined)
              .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
              .map(([k, v]) => [k, norm(v)]),
          )
        : value;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** The instant just before `end`, so a block ending at midnight stays on its own day (same rule as the mock). */
function lastMoment(end: string): string {
  return new Date(Date.parse(end) - 1).toISOString();
}

export function overlapsDay(block: TimeBlock, day: string): boolean {
  return dayOfInstant(block.start) <= day && day <= dayOfInstant(lastMoment(block.end));
}

export function byStart(a: TimeBlock, b: TimeBlock): number {
  return Date.parse(a.start) - Date.parse(b.start) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Wall-clock length in minutes (planner zone): stays stable across a DST change, unlike elapsed time. */
export function wallMinutes(block: Pick<TimeBlock, "start" | "end">): number {
  const days = diffDays(dayOfInstant(block.start), dayOfInstant(block.end));
  return days * MINUTES_PER_DAY + minutesOfInstant(block.end) - minutesOfInstant(block.start);
}

export interface Span {
  startMinutes: number;
  durationMinutes: number;
}

/**
 * Validates a placement like the mock (a block never leaves its day) and refuses wall-clock times that do not
 * exist on that day in the planner zone (a DST gap), like the API's DST_GAP.
 */
export function resolveSpan(day: string, start: string, duration: number | undefined, fallbackMinutes: number): Span {
  const startMinutes = parseClockTime(start);
  if (startMinutes === null || startMinutes >= MINUTES_PER_DAY) throw new RepositoryError("invalid", `Not a start time: "${start}"`);
  const durationMinutes = duration ?? fallbackMinutes;
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) throw new RepositoryError("invalid", `Not a duration: ${durationMinutes}`);
  if (startMinutes + durationMinutes > MINUTES_PER_DAY) throw new RepositoryError("invalid", "A block cannot leave its day");
  for (const minutes of [startMinutes, startMinutes + durationMinutes]) {
    if (minutes >= MINUTES_PER_DAY) continue;
    if (minutesOfInstant(instantAt(day, minutes)) !== minutes) {
      throw new RepositoryError("invalid", "That time does not exist in this time zone (DST change)");
    }
  }
  return { startMinutes, durationMinutes };
}

/**
 * Runs `work` in one writeAtomic. A domain error thrown inside (RepositoryError, StaleTaskRow) aborts the
 * transaction and is rethrown as itself rather than as a classified storage error. A StaleTaskRow replans
 * (max 4 attempts), though reads inside the same transaction cannot normally go stale.
 */
export async function transact<T>(
  db: LocalDb,
  tables: Table[],
  work: (emit: EmitOp) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    let domain: unknown;
    try {
      return await writeAtomic(db, tables, async (_tx, emit) => {
        try {
          return await work(emit);
        } catch (error) {
          if (error instanceof RepositoryError || error instanceof StaleTaskRow) domain = error;
          throw error;
        }
      });
    } catch (error) {
      if (domain instanceof StaleTaskRow) continue;
      if (domain) throw domain;
      throw error;
    }
  }
  throw new RepositoryError("conflict", "The plan kept changing; try again");
}
