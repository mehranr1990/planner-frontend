/*
 * Completeness of an Insights answer. The domain types (src/data/domain.ts) have no field for it, so every local
 * result carries this extra `coverage` property (structurally compatible: screens that do not know it ignore it).
 */
export type InsightSourceName = "timeEntries" | "journal" | "habits" | "tasks";
export type InsightSourceStatus = "ok" | "missing" | "refused";

export interface InsightCoverage {
  /** The window, inclusive planner days. */
  from: string;
  to: string;
  /** Days in the window. */
  days: number;
  /** Days of the window that have at least one record from the sources this answer reads. */
  daysWithData: number;
  /** Per source this answer reads: its state and the records inside the window. */
  sources: Partial<Record<InsightSourceName, { status: InsightSourceStatus; records: number }>>;
  /** Sources that did not answer (missing table = lane not installed, refused = not implemented offline). */
  missing: InsightSourceName[];
  /** Time pattern: contexts with no local source (only Personal time is recorded on this device). */
  untrackedContexts?: readonly string[];
  /** Estimates: tasks left out of the measure, and why. */
  excluded?: { uncategorized: number; unestimated: number; untracked: number };
  /** Habits: archived habits are not listed by the Habits repository, so they are not counted. */
  note?: string;
}

export interface WithCoverage {
  coverage: InsightCoverage;
}
