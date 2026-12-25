import type { Table } from "dexie";
import type { Habit } from "@/data/domain";
import type { Reminder, RoutineSchedule } from "@/data/personal-services";
import type { LocalDb } from "../../db";

/*
 * Stored shapes. The domain DTO is kept as-is; rev / updatedAt (and a few local fields) are sync bookkeeping
 * that never reaches the UI or an outbox payload.
 */

export interface HabitRow extends Habit {
  rev: number;
  updatedAt: number;
  /** Position in the user's order; new habits go last (no reorder API exists yet). */
  rank: number;
  /** Epoch ms from which the habit's own reminder may fire (creation / last reminder change). */
  reminderArmedAt: number;
}

export interface RoutineRow {
  id: string;
  rev: number;
  updatedAt: number;
  /** Epoch ms; the list keeps creation order. */
  createdAt: number;
  title: string;
  habitIds: string[];
  archived: boolean;
  schedule: RoutineSchedule | null;
}

export type RunState = "RUNNING" | "COMPLETED" | "SKIPPED";

/** One executed routine day. Pending / DST_GAP days are derived from the schedule, never stored. */
export interface RoutineDayRow {
  id: string; // `${routineId}:${date}`
  routineId: string;
  date: string;
  rev: number;
  updatedAt: number;
  state: RunState;
  /** The occurrence revision (If-Match for the next execute). */
  revision: number;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface ReminderRow extends Omit<Reminder, "revision" | "nextAt" | "exhausted"> {
  rev: number;
  updatedAt: number;
  /** Last computed next planned instant (recomputed on every read; kept for sync and indexing). */
  nextAt: string | null;
  /** Epoch ms from which occurrences may fire: creation, schedule change or resume (never a burst of old ones). */
  armedAt: number;
}

export interface FireRow {
  id: string; // `${kind}:${entityId}:${plannedMs}`
  kind: "reminder" | "habit";
  entityId: string;
  plannedMs: number;
  shownAt: number;
}

/** One revision of a habit day's entry (history shown in the habit records). `id` = `${habitId}|${localDate}|${rev}`. */
export interface EntryRevisionRow {
  id: string;
  habitId: string;
  localDate: string;
  rev: number;
  kind: "CHECKBOX" | "QUANTITY" | "SKIP" | "REST";
  state: "RECORDED" | "VOID";
  value: string | null;
  /** ISO instant the change was recorded. */
  recordedAt: string;
}

export interface TombstoneAny {
  id: string;
  entityType: string;
  deletedAt: number;
  updatedAt: number;
  rev: number;
}

export const habitsTable = (db: LocalDb): Table<HabitRow, string> => db.table("habits");
export const routinesTable = (db: LocalDb): Table<RoutineRow, string> => db.table("habitRoutines");
export const routineDaysTable = (db: LocalDb): Table<RoutineDayRow, string> => db.table("habitRoutineDays");
export const remindersTable = (db: LocalDb): Table<ReminderRow, string> => db.table("habitReminders");
export const firesTable = (db: LocalDb): Table<FireRow, string> => db.table("habitReminderFires");
export const entryRevisionsTable = (db: LocalDb): Table<EntryRevisionRow, string> => db.table("habitEntryRevisions");
export const tombstonesTable = (db: LocalDb): Table<TombstoneAny, string> => db.table("tombstones");

export function toHabit(row: HabitRow): Habit {
  const { rev: _rev, updatedAt: _updatedAt, rank: _rank, reminderArmedAt: _armed, ...habit } = structuredClone(row);
  return habit;
}
