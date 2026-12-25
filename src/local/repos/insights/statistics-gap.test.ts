import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { getPlannerTimeZone, setPlannerTimeZone } from "@/lib/dates/zone";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { makeRepoContext } from "../shared/context";
import { createLocalStatistics, createLocalStatisticsGap, habitOutcomes } from "./statistics-gap";
import { addDates, buckets, comparison, dayBoundary, rounded } from "./statistics-math";

const NOW = Date.parse("2026-10-13T10:00:00Z");
const ZONE = getPlannerTimeZone();
let counter = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let nowMs = NOW;

const ctx = () => makeRepoContext({ today: () => "2026-10-06", now: () => "2026-10-06T12:00:00+03:30", clock: () => nowMs, newId: () => "id" });
const stats = () => createLocalStatistics({ db, ctx: ctx() }).statistics;

beforeEach(async () => {
  counter += 1;
  nowMs = NOW;
  setPlannerTimeZone("Asia/Tehran");
  db = await openLocalDb(`acct-statistics-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(async () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(await listOutbox(db)).toHaveLength(0); // statistics only read
  setPlannerTimeZone(ZONE);
  vi.restoreAllMocks();
});

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: id, scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", rev: 1, updatedAt: 1, done: 0, ...extra,
});
const putTasks = (...rows: ReturnType<typeof task>[]) => db.table("tasks").bulkPut(rows.map((r) => ({ ...r, done: r.status === "done" ? 1 : 0 })));
let entrySeq = 0;
async function entry(startIso: string, endIso: string, days: string[]) {
  entrySeq += 1;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  await db.table("timeEntry").add({ id: `te-${entrySeq}`, opId: `op-${entrySeq}`, day: days[0], days, startAt: startIso, endAt: endIso, startMs, endMs, durationMs: endMs - startMs, timezone: "UTC", cycle: 1, taskId: null, source: "focus", rev: 1, updatedAt: 1 });
}
type Res = Awaited<ReturnType<ReturnType<typeof stats>["getInsightsOverview"]>>;
const metric = (list: Res["current"]["metrics"], id: string, sourceId: string | null = null) => list.find((m) => m.id === id && m.sourceId === sourceId);
const range = { from: "2026-10-01", to: "2026-10-08" };

describe("ported math (Backend metrics.ts)", () => {
  it("rounds half-up to 6 places and signs correctly", () => {
    expect(rounded(2n * 100n, 3n)).toBe("66.666667");
    expect(rounded(1n, 3n)).toBe("0.333333");
    expect(rounded(-1n, 3n)).toBe("-0.333333");
    expect(rounded(0n, 5n)).toBe("0.000000");
    expect(addDates("2026-02-28")).toBe("2026-03-01");
  });
  it("comparison: change, baseline 0, missing observation", () => {
    expect(comparison("75", "50")).toEqual({ absoluteChange: "25.000000", percentageChange: "50.000000", reason: null });
    expect(comparison("2", "0")).toEqual({ absoluteChange: "2.000000", percentageChange: null, reason: "NO_BASELINE" });
    expect(comparison("2", null)).toEqual({ absoluteChange: null, percentageChange: null, reason: "NO_OBSERVATION" });
  });
  it("buckets: partial first/last for WEEK (Saturday start) and MONTH, exact DAY", () => {
    expect(buckets("2026-10-01", "2026-10-20", "WEEK", 6)).toEqual([
      { from: "2026-10-01", to: "2026-10-03", partial: true },
      { from: "2026-10-03", to: "2026-10-10", partial: false },
      { from: "2026-10-10", to: "2026-10-17", partial: false },
      { from: "2026-10-17", to: "2026-10-20", partial: true },
    ]);
    expect(buckets("2026-09-20", "2026-11-05", "MONTH", 6)).toEqual([
      { from: "2026-09-20", to: "2026-10-01", partial: true },
      { from: "2026-10-01", to: "2026-11-01", partial: false },
      { from: "2026-11-01", to: "2026-11-05", partial: true },
    ]);
    expect(buckets("2026-10-01", "2026-10-03", "DAY", 6).map((b) => b.partial)).toEqual([false, false]);
  });
  it("day boundaries are DST-exact: 23h spring-forward day and 25h fall-back day (America/New_York)", () => {
    const z = "America/New_York";
    expect(dayBoundary("2026-03-09", z) - dayBoundary("2026-03-08", z)).toBe(23 * 3_600_000);
    expect(dayBoundary("2026-11-02", z) - dayBoundary("2026-11-01", z)).toBe(25 * 3_600_000);
    expect(new Date(dayBoundary("2026-03-08", z)).toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });
});

describe("tasks + planning family", () => {
  beforeEach(async () => {
    await putTasks(
      task("t1", { deadline: "2026-10-02", status: "done" }),
      task("t2", { deadline: "2026-10-03", status: "done" }),
      task("t3", { deadline: "2026-10-05" }),
      task("t4", { deadline: "2026-10-08", status: "done" }), // half-open: 8 is outside
      task("t5", { deadline: "2026-10-04", recurrenceSeriesId: "s1" }), // hidden recurring-series master (open, series id, no occurrence id)
      task("t6", { deadline: "2026-10-04", status: "done", scope: "team" }),
    );
  });

  it("DUE_DATE cohort: completion rate 2/3, previous period empty (NO_DENOMINATOR), comparisons by the Backend rules", async () => {
    const res = await stats().getInsightsTasks({ query: { ...range, timezone: "Asia/Tehran", grouping: "WEEK", cohort: "DUE_DATE" } });
    expect(res).toMatchObject({ ruleVersion: 1, family: "tasks", timezone: "Asia/Tehran", firstDayOfWeek: 6, grouping: "WEEK", cohort: "DUE_DATE", computedAt: new Date(NOW).toISOString() });
    expect(res.current).toMatchObject({ from: "2026-10-01", to: "2026-10-08" });
    expect(res.previous).toMatchObject({ from: "2026-09-24", to: "2026-10-01" });
    expect(metric(res.current.metrics, "tasks.completed")?.value).toBe("2");
    expect(metric(res.current.metrics, "tasks.completion_rate")).toMatchObject({ value: "66.666667", numerator: 2, denominator: 3, reason: null });
    expect(metric(res.previous.metrics, "tasks.completion_rate")).toMatchObject({ value: null, numerator: 0, denominator: 0, reason: "NO_DENOMINATOR" });
    expect(res.comparisons.find((c) => c.metricId === "tasks.completed")).toMatchObject({ absoluteChange: "2.000000", percentageChange: null, reason: "NO_BASELINE" });
    expect(res.comparisons.find((c) => c.metricId === "tasks.completion_rate")).toMatchObject({ absoluteChange: null, reason: "NO_OBSERVATION" });
    expect(res.explanations).toEqual([]);
    // Saturday-first weeks: Thu 1 - Fri 2 partial, then Sat 3 - Wed 7 partial (cut by `to`).
    expect(res.current.buckets.map((b) => [b.from, b.to, b.partial])).toEqual([["2026-10-01", "2026-10-03", true], ["2026-10-03", "2026-10-08", true]]);
    expect(metric(res.current.buckets[0]!.metrics, "tasks.completed")?.value).toBe("1");
    expect(metric(res.current.buckets[1]!.metrics, "tasks.completed")?.value).toBe("1");
  });

  it("SCHEDULED_DATE cohort uses the planned day", async () => {
    await putTasks(task("s1", { date: "2026-10-07", status: "done" }), task("s2", { date: "2026-10-07" }), task("s3", { date: "2026-10-09", status: "done" }));
    const res = await stats().getInsightsTasks({ query: { ...range, grouping: "DAY", cohort: "SCHEDULED_DATE" } });
    expect(metric(res.current.metrics, "tasks.completion_rate")).toMatchObject({ value: "50.000000", numerator: 1, denominator: 2 });
    expect(res.current.buckets).toHaveLength(7);
  });

  it("COMPLETED_AT: historical completions (reopened task counts), zone decides the day at the boundary", async () => {
    await putTasks(
      task("a", { status: "done", completedAt: "2026-10-07T21:00:00Z" }), // 2026-10-08 00:30 in Tehran, 10-07 in UTC
      task("b", { status: "open", activity: [{ id: "x", at: "2026-10-02T10:00:00+03:30", kind: "completed" }, { id: "y", at: "2026-10-03T10:00:00+03:30", kind: "reopened" }] }),
      task("c", { status: "done", completedAt: "2026-10-03T08:00:00Z", activity: [{ id: "z", at: "2026-10-03T08:00:00Z", kind: "completed" }] }),
    );
    const tehran = await stats().getInsightsTasks({ query: { ...range, timezone: "Asia/Tehran", cohort: "COMPLETED_AT" } });
    expect(metric(tehran.current.metrics, "tasks.completed")?.value).toBe("2");
    expect(metric(tehran.current.metrics, "tasks.completion_rate")).toBeUndefined();
    const utc = await stats().getInsightsTasks({ query: { ...range, timezone: "UTC", cohort: "COMPLETED_AT" } });
    expect(metric(utc.current.metrics, "tasks.completed")?.value).toBe("3");
    expect(utc.timezone).toBe("UTC");
  });

  it("planning selections: deleted task counts as not completed, masters and out-of-range days do not count", async () => {
    const item = (taskId: string, plannedMinutes: number | null) => ({ id: `i-${taskId}`, taskId, selectedTaskRevision: 1, plannedMinutes, rev: 1, createdAt: 1, updatedAt: 1 });
    await db.table("planDays").bulkPut([
      { date: "2026-10-02", id: "d1", rev: 1, createdAt: 1, updatedAt: 1, items: [item("t1", 30), item("t3", null), item("gone", 15), item("t5", 99)] },
      { date: "2026-10-08", id: "d2", rev: 1, createdAt: 1, updatedAt: 1, items: [item("t1", 60)] },
    ]);
    const res = await stats().getInsightsTasks({ query: { ...range, cohort: "DUE_DATE" } });
    expect(metric(res.current.metrics, "planning.selections")?.value).toBe("3");
    expect(metric(res.current.metrics, "planning.distinct_tasks")?.value).toBe("3");
    expect(metric(res.current.metrics, "planning.planned_minutes")?.value).toBe("45");
    expect(metric(res.current.metrics, "planning.unknown_allocations")?.value).toBe("1");
    expect(metric(res.current.metrics, "planning.completion_rate")).toMatchObject({ value: "33.333333", numerator: 1, denominator: 3 });
  });
});

describe("habits family", () => {
  const habit = { id: "h1", title: "Read", pinned: false, restWeekdays: [5], startDay: "2026-10-01", doneDays: ["2026-10-01", "2026-10-02", "2026-10-04"], skippedDays: ["2026-10-03"] };

  it("habitOutcomes: rest weekday wins over a done day, skip is neutral, missed breaks the streak, today is pending", () => {
    // Thu 1 done, Fri 2 rest (weekday 5), Sat 3 skipped, Sun 4 done, Mon 5 missed, Tue 6 pending (asOf), Wed 7 upcoming.
    expect(habitOutcomes(habit as never, "2026-10-01", "2026-10-08", "2026-10-06")).toEqual({ completed: 2, skipped: 1, missed: 1, pending: 1, currentStreak: 0, longestStreak: 2 });
    expect(habitOutcomes({ ...habit, startDay: undefined, doneDays: [], skippedDays: [] } as never, "2026-10-01", "2026-10-08", "2026-10-06")).toMatchObject({ completed: 0, missed: 0, pending: 0 });
  });

  it("insights/habits: sums, consistency, per-habit streaks with source ids; archived habits left out", async () => {
    await db.table("habits").bulkPut([
      { ...habit, rev: 1, updatedAt: 1, rank: 0, reminderArmedAt: 0 },
      { ...habit, id: "h2", title: "Old", archived: true, rev: 1, updatedAt: 1, rank: 1, reminderArmedAt: 0 },
    ]);
    const res = await stats().getInsightsHabits({ query: { ...range, timezone: "Asia/Tehran" } });
    expect(metric(res.current.metrics, "habits.completed")?.value).toBe("2");
    expect(metric(res.current.metrics, "habits.skipped")?.value).toBe("1");
    expect(metric(res.current.metrics, "habits.missed")?.value).toBe("1");
    expect(metric(res.current.metrics, "habits.pending")?.value).toBe("1");
    expect(metric(res.current.metrics, "habits.consistency")).toMatchObject({ value: "50.000000", numerator: 2, denominator: 4 });
    expect(metric(res.current.metrics, "habits.longest_streak", "h1")).toMatchObject({ value: "2", sourceType: "HABIT", sourceTimezone: "Asia/Tehran" });
    expect(metric(res.current.metrics, "habits.current_streak", "h2")).toBeUndefined();
    // Before the start day everything is rest: no denominator, not a 0% rate.
    expect(metric(res.previous.metrics, "habits.consistency")).toMatchObject({ value: null, reason: "NO_DENOMINATOR" });
  });
});

describe("goals family", () => {
  beforeEach(async () => {
    const goal = (id: string, lifecycle: string, progress: number) => ({ id, title: `Goal ${id}`, progress, status: "on-track", nextStep: null, nextStepDay: null, lifecycle, rev: 1, updatedAt: 1, order: 1 });
    await db.table("captureGoals").bulkPut([goal("g1", "active", 0.425), goal("g2", "completed", 1), goal("g3", "archived", 0.5)]);
  });

  it("status counts for the states that exist, NO_OBSERVATION for the rest, canonical percentage text, no reviews", async () => {
    const res = await stats().getInsightsGoals({ query: range });
    expect(metric(res.current.metrics, "goals.status.active")).toMatchObject({ value: "1", reason: null });
    expect(metric(res.current.metrics, "goals.status.completed")?.value).toBe("1");
    expect(metric(res.current.metrics, "goals.status.paused")).toMatchObject({ value: null, reason: "NO_OBSERVATION" });
    expect(metric(res.current.metrics, "goals.current_progress", "g1")?.value).toBe("42.500000");
    expect(metric(res.current.metrics, "goals.current_progress", "g2")?.value).toBe("100.000000");
    expect(metric(res.current.metrics, "goals.current_progress", "g3")).toBeUndefined();
    expect(metric(res.current.metrics, "goals.observed_progress", "g1")).toMatchObject({ value: null, reason: "NO_OBSERVATION", sourceType: "GOAL_REVIEW" });
    // Backend exclusions: status counts and current progress are never compared.
    expect(res.comparisons.map((c) => c.metricId)).not.toContain("goals.status.active");
    expect(res.comparisons.map((c) => c.metricId)).not.toContain("goals.current_progress");
  });

  it("MetricSource lookups return real titles, 404 for unknown ids, and other members refuse", async () => {
    const local = createLocalStatistics({ db, ctx: ctx() });
    expect(await local.goals.getById({ path: { id: "g1" } })).toMatchObject({ title: "Goal g1" });
    await db.table("habits").put({ id: "h9", title: "Archived one", archived: true, doneDays: [], restWeekdays: [], pinned: false, rev: 1, updatedAt: 1, rank: 0, reminderArmedAt: 0 });
    expect(await local.habits.getById({ path: { id: "h9" } })).toMatchObject({ title: "Archived one" });
    await expect(local.goals.getById({ path: { id: "nope" } })).rejects.toMatchObject({ status: 404 });
    const gap = createLocalStatisticsGap(db, ctx());
    await expect(gap.statistics.getHabitsByIdStats({ path: { id: "h1" } } as never)).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect(gap.habits.getAll({} as never)).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect(gap.search.personal({} as never)).rejects.toBeInstanceOf(LocalUnavailableError);
    expect((gap as unknown as { then?: unknown }).then).toBeUndefined();
    expect(await gap.goals.getById({ path: { id: "g2" } })).toMatchObject({ title: "Goal g2" });
  });
});

describe("time family and productivity summary", () => {
  it("overlap, manual/tracked, uncommitted live work, previous period, bucket split, explanation", async () => {
    await entry("2026-10-03T06:00:00.000Z", "2026-10-03T07:00:00.000Z", ["2026-10-03"]); // 60 min
    await entry("2026-10-03T06:30:00.000Z", "2026-10-03T07:30:00.000Z", ["2026-10-03"]); // overlaps 30 min
    await entry("2026-09-25T06:00:00.000Z", "2026-09-25T06:30:00.000Z", ["2026-09-25"]); // previous period, 30 min
    nowMs = Date.parse("2026-10-05T10:00:00Z");
    await db.table("focusSession").put({ key: "active", updatedAt: 1, session: { status: "running", phase: "focus", runningSince: Date.parse("2026-10-05T09:00:00Z"), accumulatedMs: 0 } });
    const res = await stats().getInsightsTime({ query: { ...range, timezone: "Asia/Tehran", grouping: "WEEK" } });
    const v = (id: string) => metric(res.current.metrics, id)?.value;
    expect([v("time.recorded_ms"), v("time.distinct_work_ms"), v("time.overlap_ms"), v("time.manual_ms"), v("time.tracked_ms"), v("time.uncommitted_ms")]).toEqual(["7200000", "5400000", "1800000", "0", "7200000", "3600000"]);
    expect(metric(res.previous.metrics, "time.distinct_work_ms")?.value).toBe("1800000");
    expect(res.comparisons.find((c) => c.metricId === "time.distinct_work_ms")).toMatchObject({ absoluteChange: "3600000.000000", percentageChange: "200.000000", reason: null });
    expect(res.comparisons.map((c) => c.metricId)).not.toContain("time.uncommitted_ms");
    expect(res.explanations).toEqual([{ metricId: "time.distinct_work_ms", direction: "INCREASED", from: "2026-10-01", to: "2026-10-08", ruleVersion: 1 }]);
    expect(metric(res.current.buckets[0]!.metrics, "time.distinct_work_ms")?.value).toBe("0");
    expect(metric(res.current.buckets[1]!.metrics, "time.distinct_work_ms")?.value).toBe("5400000");
  });

  it("DST: an entry across the spring-forward midnight is clipped by actual instants; the 23h and 25h days are exact (America/New_York)", async () => {
    const z = "America/New_York";
    // 2026-03-07 23:00 EST -> 2026-03-08 12:00 EDT = 04:00Z..16:00Z (12 h): 1 h on the 7th, 11 h on the 8th.
    await entry("2026-03-08T04:00:00.000Z", "2026-03-08T16:00:00.000Z", ["2026-03-07", "2026-03-08"]);
    // The whole 23-hour day of 2026-03-08 is not recordable as one entry for the 8th again; add the fall-back whole day.
    await entry("2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", ["2026-11-01"]);
    const spring = await stats().getProductivitySummary({ query: { from: "2026-03-07", to: "2026-03-10", timezone: z } });
    expect(spring.days.map((d) => [d.localDate, d.recordedMs])).toEqual([["2026-03-07", 3_600_000], ["2026-03-08", 39_600_000], ["2026-03-09", 0]]);
    expect(spring).toMatchObject({ recordedMs: 43_200_000, distinctWorkMs: 43_200_000, overlapMs: 0, manualMs: 0, trackedMs: 43_200_000, entryCount: 1, timezone: z });
    const fall = await stats().getProductivitySummary({ query: { from: "2026-11-01", to: "2026-11-02", timezone: z } });
    expect(fall.days).toEqual([{ localDate: "2026-11-01", recordedMs: 25 * 3_600_000, distinctWorkMs: 25 * 3_600_000, overlapMs: 0, manualMs: 0, trackedMs: 25 * 3_600_000, entryCount: 1 }]);
    // Same entries through the insights family: one 23h calendar day exists in the range.
    const time = await stats().getInsightsTime({ query: { from: "2026-03-07", to: "2026-03-10", timezone: z, grouping: "DAY" } });
    expect(time.current.buckets.map((b) => metric(b.metrics, "time.recorded_ms")?.value)).toEqual(["3600000", "39600000", "0"]);
  });

  it("productivity summary also reports the open-task facts it can compute and says nothing it cannot", async () => {
    await putTasks(task("o1", { durationMinutes: 30 }), task("o2"), task("d1", { status: "done", durationMinutes: 5 }), task("m", { recurrenceSeriesId: "s1" }));
    const res = await stats().getProductivitySummary({ query: { from: "2026-10-01", to: "2026-10-08", timezone: "Asia/Tehran" } });
    expect(res.tasks).toEqual({ scope: "CURRENT_ACTIONABLE", count: 2, estimatedMinutes: 30, unknownEstimates: 1, quadrants: { DO: 0, SCHEDULE: 0, DELEGATE: 0, ELIMINATE: 0, UNCLASSIFIED: 2 } });
    expect(res).toMatchObject({ recordedMs: 0, entryCount: 0, uncommittedWorkMs: 0, definition: "CURRENT_NONVOID_ENTRIES_CLIPPED_TO_RANGE;DISTINCT_IS_INTERVAL_UNION;LIVE_EXCLUDED" });
  });
});

describe("finance family", () => {
  it("income / expense per currency, fees 0, zero-filled previous period", async () => {
    const tx = (id: string, kind: string, day: string, amountRial: string) => ({ id, kind, amountToman: 0, category: kind === "income" ? null : "food", title: id, day, time: null, amountRial, rev: 1, updatedAt: 1 });
    await db.table("financeTransactions").bulkPut([tx("i1", "income", "2026-10-02", "5000000.00"), tx("i2", "income", "2026-10-07", "250000.50"), tx("e1", "expense", "2026-10-03", "1200000.00"), tx("e2", "expense", "2026-10-08", "999.00")]);
    const res = await stats().getInsightsFinance({ query: range });
    const fin = (id: string) => res.current.metrics.find((m) => m.id === id);
    expect([fin("finance.income")?.value, fin("finance.expense")?.value, fin("finance.fees")?.value, fin("finance.income")?.currency]).toEqual(["5250000.50", "1200000.00", "0.00", "IRR"]);
    expect(res.previous.metrics.filter((m) => m.id.startsWith("finance.")).map((m) => m.value)).toEqual(["0", "0", "0"]);
    expect(res.comparisons.find((c) => c.metricId === "finance.income")).toMatchObject({ currency: "IRR", absoluteChange: "5250000.500000", reason: "NO_BASELINE" });
  });
});

describe("overview and validation", () => {
  it("overview = tasks + planning + habits + goals + time (no finance unless asked)", async () => {
    const res = await stats().getInsightsOverview({ query: range });
    const ids = new Set(res.current.metrics.map((m) => m.id));
    for (const id of ["tasks.completed", "planning.selections", "habits.consistency", "goals.status.active", "time.recorded_ms"]) expect(ids.has(id)).toBe(true);
    expect([...ids].some((id) => id.startsWith("finance."))).toBe(false);
    expect(res.grouping).toBe("DAY");
    expect(res.cohort).toBe("DUE_DATE");
  });

  it("rejects what the Backend rejects with ApiHttpError(400)", async () => {
    const bad = (q: Record<string, unknown>) => stats().getInsightsOverview({ query: q as never });
    for (const q of [
      { from: "2026-10-08", to: "2026-10-01" },
      { from: "2026-10-01", to: "2026-10-01" },
      { from: "2025-01-01", to: "2026-01-03" }, // 367 days
      { from: "2026-02-30", to: "2026-03-05" },
      { ...range, timezone: "Not/AZone" },
      { ...range, grouping: "YEAR" },
    ]) {
      const error = await bad(q).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiHttpError);
      expect((error as ApiHttpError).status).toBe(400);
    }
    await expect(stats().getProductivitySummary({ query: { from: "2026-10-01", to: "2026-10-08", timezone: "Nope/Zone" } })).rejects.toMatchObject({ status: 400 });
    // A 366-day range is allowed.
    await expect(stats().getInsightsTime({ query: { from: "2026-01-01", to: "2027-01-02", grouping: "MONTH" } })).resolves.toMatchObject({ grouping: "MONTH" });
  });
});
