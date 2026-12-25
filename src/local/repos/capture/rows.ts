import type { Table } from "dexie";
import { RepositoryError } from "@/data/repositories";
import type { BrainDumpLine, Goal, GoalMilestone, InboxItem, Task } from "@/data/domain";
import { writeAtomic, type EmitOp, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { StaleTaskRow } from "../shared/task-rows";

/*
 * Stored shapes of the capture tables. `rev` / `updatedAt` are sync bookkeeping the UI never sees; the other
 * extras only keep the user-visible order stable. Every row is stripped back to its domain shape on read.
 */
export interface InboxRow extends InboxItem {
  rev: number;
  updatedAt: number;
  /** Capture order (newest first on read), so equal instants still sort stably. */
  seq: number;
}

export interface BrainDumpRow {
  day: string;
  lines: BrainDumpLine[];
  savedAt: string | null;
  rev: number;
  updatedAt: number;
}

/** A milestone as stored: the domain shape plus the weighting the goal-management panel edits. */
export interface GoalMilestoneRow extends GoalMilestone {
  weight?: string;
  contributes?: boolean;
}

/** A measurable source of a goal (the goal management panel's "metrics"); decimals are exact strings like the API's. */
export interface GoalMetricRow {
  id: string;
  title: string;
  unit: string;
  baseline: string;
  target: string;
  current: string;
  contributes: boolean;
  weight: string;
  /** The one the goal card's `measure` is (set from the goal sheet); the card follows it. */
  primary?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Weighting of a linked task. The link itself is the task's `goalId`; this only carries what the task row cannot. */
export interface GoalTaskLinkMeta {
  weight: string;
  contributes: boolean;
  sourceRevision: number;
  createdAt: string;
  updatedAt: string;
}

export interface GoalHabitLinkRow {
  id: string;
  habitId: string;
  sourceRevision: number;
  from: string;
  to: string;
  weight: string;
  contributes: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GoalRow extends Goal {
  rev: number;
  updatedAt: number;
  /** Newest goal has the highest order; lists show it first (the mock unshifts). */
  order: number;
  lifecycle: NonNullable<Goal["lifecycle"]>;
  milestones?: GoalMilestoneRow[];
  /** Set once the management panel changes any part: progress is then the weighted share of the contributing sources. */
  managed?: boolean;
  metrics?: GoalMetricRow[];
  taskLinks?: Record<string, GoalTaskLinkMeta>;
  habitLinks?: GoalHabitLinkRow[];
}

/** Append-only goal history: reviews, progress snapshots and the target-text history. */
export interface GoalLogRow {
  id: string;
  goalId: string;
  kind: "REVIEW" | "SNAPSHOT" | "TARGET";
  reflection: string | null;
  /** Progress at that moment, 0-100 with two decimals (what the card showed). */
  percentage: string;
  goalRevision: number;
  /** What the percentage was made of (snapshots and reviews). */
  sources?: { id: string; sourceId: string; kind: "METRIC" | "MILESTONE" | "TASK" | "HABIT"; weight: number; raw: number; numerator: number; denominator: number }[];
  targetText: string | null;
  /** ISO instant. */
  createdAt: string;
  rev: number;
  updatedAt: number;
}

export interface LifeAreaRow {
  id: string;
  title: string;
  position: number;
  status: "ACTIVE" | "ARCHIVED";
  createdAt: string;
  rev: number;
  updatedAt: number;
}

export const inboxTable = (db: LocalDb): Table<InboxRow, string> => db.table("captureInbox");
export const brainDumpTable = (db: LocalDb): Table<BrainDumpRow, string> => db.table("captureBrainDump");
export const goalsTable = (db: LocalDb): Table<GoalRow, string> => db.table("captureGoals");
export const goalLogTable = (db: LocalDb): Table<GoalLogRow, string> => db.table("captureGoalLog");
export const lifeAreasTable = (db: LocalDb): Table<LifeAreaRow, string> => db.table("captureLifeAreas");

export function toInboxItem(row: InboxRow): InboxItem {
  const { rev: _rev, updatedAt: _updatedAt, seq: _seq, ...item } = structuredClone(row);
  return item;
}

export function toPage(row: BrainDumpRow) {
  return { day: row.day, lines: structuredClone(row.lines), savedAt: row.savedAt };
}

export function toGoal(row: GoalRow): Goal {
  const { rev: _rev, updatedAt: _updatedAt, order: _order, managed: _managed, metrics: _metrics, taskLinks: _taskLinks, habitLinks, ...goal } = structuredClone(row);
  if (goal.milestones) goal.milestones = goal.milestones.map(({ weight: _weight, contributes: _contributes, ...milestone }) => milestone);
  // Habits that feed the goal = its habit links (what the online client shows from /links/habits).
  if (habitLinks?.length) goal.habitIds = habitLinks.map((link) => link.habitId);
  return goal;
}

export { checkDay } from "@/data/mock/mock-goals";

/** Errors thrown for the caller (not storage failures): they must pass through writeAtomic's error classifier untouched. */
function isDomainError(error: unknown): boolean {
  return error instanceof RepositoryError || error instanceof LocalUnavailableError || error instanceof StaleTaskRow;
}

/**
 * writeAtomic with domain errors preserved: a validation / not-found thrown inside the transaction still aborts it
 * (nothing is written), but reaches the caller as itself instead of a classified storage error.
 * All state-dependent reads happen inside `work`, i.e. inside the writing transaction.
 */
export async function atomic<T>(db: LocalDb, tables: Table[], work: (emit: EmitOp) => Promise<T>): Promise<T> {
  let domain: unknown;
  try {
    return await writeAtomic(db, tables, async (_tx, emit) => {
      try {
        return await work(emit);
      } catch (error) {
        if (isDomainError(error)) domain = error;
        throw error;
      }
    });
  } catch (error) {
    if (domain !== undefined) throw domain;
    throw error;
  }
}

/** Unique ids in first-seen order (one write and one op per entity). */
export function unique<T>(ids: readonly T[]): T[] {
  return [...new Set(ids)];
}

export type { Task };
