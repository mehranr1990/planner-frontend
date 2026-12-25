import type { Table } from "dexie";
import type { LocalDb } from "../../db";
import type { FocusSession } from "@/features/focus/domain/timer";
import type { PendingFocusEntry } from "@/features/focus/focus-store";

/** The stored shapes of the Focus tables (see INTERFACE.md for the contract future sync reads). */
export interface FocusSessionRow {
  key: "active";
  session: FocusSession;
  updatedAt: number;
}

export type FocusPendingRow = PendingFocusEntry;

export interface FocusDayRow {
  day: string;
  /** Position in the Pomodoro cycle, 1-based. */
  cycle: number;
  /** Sessions recorded as a count only (no actual times). */
  extra: number;
  rev: number;
  updatedAt: number;
}

export interface TimeEntryRow {
  id: string;
  /** Stable operation id of the cycle (the online clientOperationId): unique, makes recording idempotent. */
  opId: string;
  /** The planner day the cycle was recorded under. */
  day: string;
  /** Every planner day (in `timezone`) the span touches; at most two. */
  days: string[];
  startAt: string;
  endAt: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  timezone: string;
  cycle: number;
  /** The task worked on. Not cascaded: deleting the task keeps the entry (and this id). */
  taskId: string | null;
  source: "focus";
  rev: number;
  updatedAt: number;
}

export interface FocusMetaRow {
  key: string;
  value: unknown;
  updatedAt: number;
}

export const focusSessionTable = (db: LocalDb): Table<FocusSessionRow, string> => db.table("focusSession");
export const focusPendingTable = (db: LocalDb): Table<FocusPendingRow, string> => db.table("focusPending");
export const focusDayTable = (db: LocalDb): Table<FocusDayRow, string> => db.table("focusDay");
export const timeEntryTable = (db: LocalDb): Table<TimeEntryRow, string> => db.table("timeEntry");
export const focusMetaTable = (db: LocalDb): Table<FocusMetaRow, string> => db.table("focusMeta");

/** The public shape of a time entry (bookkeeping stripped). */
export type TimeEntry = Omit<TimeEntryRow, "rev" | "updatedAt" | "days"> & { days: readonly string[] };

export function toTimeEntry(row: TimeEntryRow): TimeEntry {
  const { rev: _rev, updatedAt: _updatedAt, ...entry } = structuredClone(row);
  return entry;
}
