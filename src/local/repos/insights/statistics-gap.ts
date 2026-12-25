import { isHiddenRecurrenceMaster } from "../tasks/recurrence-markers";
import type { RequestInitFor, ResponseData } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import type { Habit } from "@/data/domain";
import { addDaysToDay, parseDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { IRAN_WEEK } from "@/lib/dates/week";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { goalsTable } from "../capture/rows";
import { TABLES, type TransactionRow } from "../finance/rows";
import { IRR_SCALE, fromUnits, toUnits } from "../finance/money";
import { focusSessionTable, timeEntryTable } from "../focus/rows";
import { habitsTable } from "../habits/rows";
import { planDaysTable } from "../plan/planning-gap";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable, type TaskRow } from "../shared/task-rows";
import { unavailableRepository } from "../unavailable";
import { type Grouping, type Interval, addDates, buckets, clip, comparison, dayBoundary, localDay, rounded, unionMilliseconds } from "./statistics-math";

/*
 * The `personalGap.statistics` members the Insights screen's "Detailed statistics" panel calls
 * (getInsights{Overview,Tasks,Habits,Goals,Time,Finance}, getProductivitySummary) plus the two lookups its metric
 * rows use for titles (`habits.getById`, `goals.getById`). Same `{ query, signal }` inits, response DTOs typed from
 * the OpenAPI, and the Backend's rules (insights/application/insights.service.ts + each module's
 * analytics.repository.ts): current period [from, to), a previous period of equal length, half-open date buckets,
 * percentages as decimal strings, comparisons and explanations. Failures are ApiHttpError(400 | 404).
 *
 * Computed from this device's rows only. What the device cannot know is stated, never invented:
 *  - tasks: recurring masters are excluded like the Backend, but occurrences are not stored one by one locally, so
 *    they are not counted. COMPLETED_AT counts tasks with a recorded "completed" activity line (historical
 *    transitions, like the Backend's TaskChange) or, without one, the current completion instant. DUE_DATE uses the
 *    task's deadline day, SCHEDULED_DATE its planned day (both already planner days).
 *  - habits: the local model has no schedule versions. A habit is due every day from its start day except its rest
 *    weekdays / rest days; a missing start day falls back to the first recorded day (none = nothing due). Archived
 *    habits are left out (the Backend reports them as ARCHIVED outcomes, which no metric counts).
 *  - goals: only ACTIVE and COMPLETED exist locally; PLANNED / PAUSED / ABANDONED are NO_OBSERVATION, archived goals
 *    are not counted. There are no goal review snapshots, so `goals.observed_progress` is NO_OBSERVATION.
 *  - time: every local entry is a focus (TRACKED) entry; MANUAL is 0. Uncommitted work is only the running stretch
 *    of the live timer (earlier stretches have no timestamps).
 *  - productivity summary: `sessions.started` equals `finished` (each recorded cycle was started) and
 *    `abandoned` is 0 (stopped sessions are not logged); every open task is UNCLASSIFIED (no important/urgent flag).
 *    The screen shows only the six time totals.
 */

type Family = "overview" | "tasks" | "habits" | "goals" | "time" | "finance";
type Insight = ResponseData<"/api/v1/insights/overview", "get">;
type Summary = ResponseData<"/api/v1/productivity/summary", "get">;
type InsightQuery = RequestInitFor<"/api/v1/insights/overview", "get">["query"];
type ProductivityQuery = RequestInitFor<"/api/v1/productivity/summary", "get">["query"];
type Cohort = NonNullable<InsightQuery["cohort"]>;
type SourceType = Insight["current"]["metrics"][number]["sourceType"];

interface Metric {
  id: string;
  sourceType: SourceType;
  sourceId?: string | null;
  currency?: string | null;
  sourceTimezone?: string | null;
  value: string | null;
  numerator?: number | null;
  denominator?: number | null;
  reason?: "NO_DENOMINATOR" | "NO_OBSERVATION" | null;
  definition: string;
}
type FullMetric = Insight["current"]["metrics"][number];
interface Model {
  metrics(from: string, to: string): Metric[];
}
interface Range {
  from: string;
  to: string;
  timezone: string;
  cohort: Cohort;
}

const bad = () => new ApiHttpError(400, undefined, undefined);
const missing = () => new ApiHttpError(404, undefined, undefined);
const MAX_DAYS = 366;

function validDay(day: unknown): day is string {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && parseDay(day) !== null;
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const dayCount = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

function checkRange(from: unknown, to: unknown): { from: string; to: string } {
  if (!validDay(from) || !validDay(to) || to <= from || dayCount(from, to) > MAX_DAYS) throw bad();
  return { from, to };
}

// ── Task / planning ──────────────────────────────────────────────────────────

// The hidden series master is not a task of its own (as on the Backend); occurrence tasks are real tasks and count.
const isMaster = (task: TaskRow) => isHiddenRecurrenceMaster(task);
const personal = (task: TaskRow) => (task.scope ?? "personal") === "personal";

async function tasksModel(db: LocalDb, r: Range): Promise<Model> {
  const rows = (await tasksTable(db).toArray()).filter((t) => personal(t) && !isMaster(t));
  const completed = r.cohort === "COMPLETED_AT";
  const facts: { id: string; done: boolean; localDate: string }[] = [];
  for (const t of rows) {
    if (completed) {
      const logged = (t.activity ?? []).filter((a) => a.kind === "completed").map((a) => Date.parse(a.at));
      const instants = logged.length ? logged : t.status === "done" && t.completedAt ? [Date.parse(t.completedAt)] : [];
      for (const ms of instants) if (Number.isFinite(ms)) facts.push({ id: t.id, done: true, localDate: localDay(ms, r.timezone) });
    } else {
      const day = r.cohort === "DUE_DATE" ? t.deadline : t.date;
      if (day) facts.push({ id: t.id, done: t.status === "done", localDate: day });
    }
  }
  return {
    metrics(from, to) {
      const values = facts.filter((v) => v.localDate >= from && v.localDate < to);
      const count = completed ? new Set(values.map((v) => v.id)).size : values.filter((v) => v.done).length;
      return [
        { id: "tasks.completed", sourceType: "TASK", value: String(count), definition: completed ? "DISTINCT_TASKS_WITH_HISTORICAL_COMPLETION_TRANSITION" : `CURRENT_DONE_IN_${r.cohort}_COHORT` },
        ...(completed
          ? []
          : [{ id: "tasks.completion_rate", sourceType: "TASK" as const, value: null, numerator: count, denominator: values.length, definition: `CURRENT_NONDELETED_ORDINARY_TASKS_BY_${r.cohort}_INCLUDING_CANCELED` }]),
      ];
    },
  };
}

async function planningModel(db: LocalDb, r: Range): Promise<Model> {
  const days = (await planDaysTable(db).toArray()).filter((d) => d.date >= r.from && d.date < r.to);
  const ids = [...new Set(days.flatMap((d) => d.items.map((i) => i.taskId)))];
  const tasks = new Map((await tasksTable(db).bulkGet(ids)).filter((t): t is TaskRow => !!t).map((t) => [t.id, t]));
  const items = days.flatMap((d) => d.items.map((item) => ({ date: d.date, item, task: tasks.get(item.taskId) })));
  return {
    metrics(from, to) {
      // A deleted task keeps its selection (it is simply not completed), like the Backend; masters do not count.
      const selected = items.filter((i) => i.date >= from && i.date < to && !(i.task && isMaster(i.task)));
      const done = selected.filter((i) => i.task?.status === "done").length;
      const count = (id: string, value: number): Metric => ({ id, sourceType: "DAILY_PLAN", value: String(value), definition: "EXPLICIT_DAILY_SELECTIONS_ORIGINAL_LOCAL_DATE_CONTEXT" });
      return [
        count("planning.selections", selected.length),
        count("planning.distinct_tasks", new Set(selected.map((i) => i.item.taskId)).size),
        count("planning.planned_minutes", selected.reduce((n, i) => n + (i.item.plannedMinutes ?? 0), 0)),
        count("planning.unknown_allocations", selected.filter((i) => i.item.plannedMinutes === null).length),
        { id: "planning.completion_rate", sourceType: "DAILY_PLAN", value: null, numerator: done, denominator: selected.length, definition: "DONE_ELIGIBLE_SELECTIONS_OVER_ALL_NONMASTER_SELECTIONS" },
      ];
    },
  };
}

// ── Habits ───────────────────────────────────────────────────────────────────

/** Port of the Backend's habits `stats()` over the local day sets. REST never breaks a streak; MISSED does. */
export function habitOutcomes(habit: Habit, from: string, to: string, asOf: string) {
  const done = new Set(habit.doneDays);
  const skipped = new Set(habit.skippedDays ?? []);
  const rests = new Set(habit.restDays ?? []);
  const records = [...done, ...skipped, ...rests].sort();
  const start = habit.startDay ?? records[0] ?? null;
  const weekdayRests = new Set(habit.restWeekdays);
  let streak = 0;
  let longest = 0;
  let completed = 0;
  let skippedN = 0;
  let missed = 0;
  let pending = 0;
  for (let date = from; date < to; date = addDays1(date)) {
    if (start === null || date < start || weekdayRests.has(weekdayOfDay(date)) || rests.has(date)) continue; // REST
    if (date > asOf) continue; // UPCOMING
    if (skipped.has(date)) skippedN++;
    else if (done.has(date)) {
      completed++;
      streak++;
      longest = Math.max(longest, streak);
    } else if (date === asOf) pending++;
    else {
      missed++;
      streak = 0;
    }
  }
  return { completed, skipped: skippedN, missed, pending, currentStreak: streak, longestStreak: longest };
}

const addDays1 = (day: string) => addDaysToDay(day, 1);

async function habitsModel(db: LocalDb, r: Range, today: string): Promise<Model> {
  const habits = (await habitsTable(db).toArray()).filter((h) => !h.archived);
  return {
    metrics(from, to) {
      const results = habits.map((h) => ({ h, result: habitOutcomes(h, from, to, today) }));
      const sum = (key: "completed" | "skipped" | "missed" | "pending") => results.reduce((n, m) => n + m.result[key], 0);
      return [
        ...(["completed", "skipped", "missed", "pending"] as const).map((key): Metric => ({ id: `habits.${key}`, sourceType: "HABIT", value: String(sum(key)), definition: "CANONICAL_DUE_DAY_OUTCOMES_SAVED_HABIT_LOCAL_DATES" })),
        { id: "habits.consistency", sourceType: "HABIT", value: null, numerator: sum("completed"), denominator: sum("completed") + sum("missed") + sum("pending"), definition: "SUM_ACHIEVED_OVER_NONNEUTRAL_DUE_DAYS" },
        ...results.flatMap(({ h, result }): Metric[] => [
          { id: "habits.current_streak", sourceType: "HABIT", sourceId: h.id, sourceTimezone: r.timezone, value: String(result.currentStreak), definition: "RANGE_SCOPED_NEUTRAL_SKIP_REST_PAUSE" },
          { id: "habits.longest_streak", sourceType: "HABIT", sourceId: h.id, sourceTimezone: r.timezone, value: String(result.longestStreak), definition: "RANGE_SCOPED_NEUTRAL_SKIP_REST_PAUSE" },
        ]),
      ];
    },
  };
}

// ── Goals ────────────────────────────────────────────────────────────────────

const percentText = (progress: number) => {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return rounded(BigInt(Math.round(clamped * 1e8)), 1_000_000n);
};

async function goalsModel(db: LocalDb, r: Range): Promise<Model> {
  const rows = (await goalsTable(db).toArray()).filter((g) => g.lifecycle !== "archived");
  const status = (name: string, lifecycle: "active" | "completed" | null): Metric => ({
    id: `goals.status.${name}`,
    sourceType: "GOAL",
    value: lifecycle ? String(rows.filter((g) => g.lifecycle === lifecycle).length) : null,
    reason: lifecycle ? null : "NO_OBSERVATION",
    definition: "CURRENT_STATUS_NOT_HISTORICAL_AS_OF",
  });
  return {
    metrics() {
      return [
        status("planned", null),
        status("active", "active"),
        status("paused", null),
        status("completed", "completed"),
        status("abandoned", null),
        ...rows.flatMap((g): Metric[] => [
          { id: "goals.current_progress", sourceType: "GOAL", sourceId: g.id, sourceTimezone: r.timezone, value: percentText(g.progress), definition: "CURRENT_CANONICAL_PROGRESS_NOT_PERIOD_HISTORY" },
          { id: "goals.observed_progress", sourceType: "GOAL_REVIEW", sourceId: g.id, sourceTimezone: r.timezone, value: null, reason: "NO_OBSERVATION", definition: "LATEST_ACTUAL_IMMUTABLE_SNAPSHOT_IN_PERIOD" },
        ]),
      ];
    },
  };
}

// ── Time ─────────────────────────────────────────────────────────────────────

interface Entry {
  start: number;
  end: number;
}

/** The recorded focus entries touching [from, to) (a day of slack either side; clipping is exact). */
async function entriesBetween(db: LocalDb, from: string, to: string): Promise<Entry[]> {
  const rows = await timeEntryTable(db).where("days").between(addDates(from, -1), addDates(to, 1), true, true).distinct().toArray();
  return rows.map((e) => ({ start: e.startMs, end: e.endMs }));
}

async function liveSpan(db: LocalDb, nowMs: number): Promise<Interval[]> {
  const row = await focusSessionTable(db).get("active");
  const s = row?.session;
  return s && s.status === "running" && s.phase === "focus" && s.runningSince !== null && nowMs > s.runningSince ? [{ start: s.runningSince, end: nowMs }] : [];
}

function totals(entries: Entry[], bounds: Interval) {
  const spans = entries.map((e) => clip({ start: e.start, end: e.end }, bounds)).filter((s): s is Interval => s !== null);
  const recorded = spans.reduce((n, s) => n + (s.end - s.start), 0);
  const distinct = unionMilliseconds(spans);
  return { recorded, distinct, overlap: recorded - distinct, manual: 0, tracked: recorded, count: spans.length };
}

async function timeModel(db: LocalDb, r: Range, nowMs: number): Promise<Model> {
  const entries = await entriesBetween(db, r.from, r.to);
  const live = await liveSpan(db, nowMs);
  return {
    metrics(from, to) {
      const bounds = { start: dayBoundary(from, r.timezone), end: dayBoundary(to, r.timezone) };
      const t = totals(entries, bounds);
      const metric = (id: string, value: number): Metric => ({ id, sourceType: "TIME_ENTRY", value: String(value), definition: "CURRENT_NONVOID_CLIPPED_ENTRIES_DISTINCT_IS_INTERVAL_UNION" });
      return [
        metric("time.recorded_ms", t.recorded),
        metric("time.distinct_work_ms", t.distinct),
        metric("time.overlap_ms", t.overlap),
        metric("time.manual_ms", t.manual),
        metric("time.tracked_ms", t.tracked),
        { id: "time.uncommitted_ms", sourceType: "FOCUS_SESSION", value: String(unionMilliseconds(live.map((i) => clip(i, bounds)).filter((i): i is Interval => i !== null))), definition: "LIVE_WORK_SEPARATE_FROM_RECORDED_ENTRIES" },
      ];
    },
  };
}

// ── Finance ──────────────────────────────────────────────────────────────────

async function financeModel(db: LocalDb, r: Range): Promise<Model> {
  const rows = (await db.table<TransactionRow, string>(TABLES.transactions).toArray()).filter((t) => t.day >= r.from && t.day < r.to);
  return {
    metrics(from, to) {
      let income = 0n;
      let expense = 0n;
      let any = false;
      for (const row of rows) {
        if (row.day < from || row.day >= to) continue;
        any = true;
        const units = toUnits(row.amountRial, IRR_SCALE);
        if (row.kind === "income") income += units;
        else expense += units;
      }
      // Only IRR exists locally; a currency with no posting in the range has no metrics (zero-filled by the caller).
      if (!any) return [];
      const metric = (k: string, n: bigint): Metric => ({
        id: `finance.${k}`,
        sourceType: "TRANSACTION_POSTING",
        currency: "IRR",
        value: fromUnits(n, IRR_SCALE),
        definition: "SIGNED_LEDGER_EFFECTS_FEES_AS_EXPENSE_TRANSFER_PRINCIPAL_ADJUSTMENTS_EXCLUDED_REVERSALS_RESTATED",
      });
      return [metric("income", income), metric("expense", expense), metric("fees", 0n)];
    },
  };
}

// ── The Backend's query() glue ───────────────────────────────────────────────

const FULL_DEFAULTS = { sourceId: null, currency: null, sourceTimezone: null, numerator: null, denominator: null, reason: null } as const;

function finalize(m: Metric): FullMetric {
  const numerator = m.numerator ?? null;
  const denominator = m.denominator ?? null;
  const derived =
    denominator !== null && numerator !== null
      ? { value: denominator === 0 ? null : rounded(BigInt(numerator) * 100n, BigInt(denominator)), reason: denominator === 0 ? ("NO_DENOMINATOR" as const) : null }
      : {};
  return { ...FULL_DEFAULTS, ...m, ...derived } as FullMetric;
}

const keyOf = (m: FullMetric) => [m.id, m.sourceId, m.currency].join(":");

export interface StatisticsDeps {
  db: LocalDb;
  ctx: LocalRepoContext;
}

export function createLocalStatistics({ db, ctx }: StatisticsDeps) {
  async function insights(family: Family, q: InsightQuery): Promise<Insight> {
    const { from, to } = checkRange(q.from, q.to);
    const timezone = q.timezone ?? getPlannerTimeZone();
    const grouping = (q.grouping ?? "DAY") as Grouping;
    const cohort = (q.cohort ?? "DUE_DATE") as Cohort;
    if (!validZone(timezone) || !["DAY", "WEEK", "MONTH"].includes(grouping) || !["DUE_DATE", "SCHEDULED_DATE", "COMPLETED_AT"].includes(cohort)) throw bad();
    const length = dayCount(from, to);
    const previousFrom = addDates(from, -length);
    if (previousFrom < "1900-01-01") throw bad();
    const range: Range = { from: previousFrom, to, timezone, cohort };
    const nowMs = ctx.clock();
    const today = ctx.today();
    const wants = (name: Family) => family === name || family === "overview";
    const models: Model[] = [];
    if (family === "overview" || family === "tasks") models.push(await tasksModel(db, range), await planningModel(db, range));
    if (wants("habits")) models.push(await habitsModel(db, range, today));
    if (wants("goals")) models.push(await goalsModel(db, range));
    if (wants("time")) models.push(await timeModel(db, range, nowMs));
    if (family === "finance" || (family === "overview" && q.includeFinance === "true")) models.push(await financeModel(db, range));

    const metrics = (a: string, b: string) => models.flatMap((m) => m.metrics(a, b)).map(finalize);
    const current = metrics(from, to);
    const previous = metrics(previousFrom, from);
    // An absent currency bucket means no posting, not a missing observation.
    for (const m of [...current, ...previous]) {
      if (!m.currency) continue;
      for (const period of [current, previous]) if (!period.some((p) => keyOf(p) === keyOf(m))) period.push({ ...m, value: "0" });
    }
    const firstDayOfWeek = IRAN_WEEK.weekStartsOn;
    const periodBuckets = buckets(from, to, grouping, firstDayOfWeek);
    if (current.length * periodBuckets.length > 100_000) throw bad();
    const comparisons = current
      .filter((m) => !m.id.startsWith("goals.status.") && m.id !== "goals.current_progress" && m.id !== "time.uncommitted_ms")
      .map((m) => ({ metricId: m.id, sourceId: m.sourceId, currency: m.currency, ...comparison(m.value, previous.find((p) => keyOf(p) === keyOf(m))?.value ?? (m.currency ? "0" : null)) }));
    const explanations = comparisons
      .filter((x) => ["tasks.completion_rate", "habits.consistency", "time.distinct_work_ms"].includes(x.metricId) && x.reason === null && x.absoluteChange !== null)
      .map((x) => ({
        metricId: x.metricId,
        direction: (x.absoluteChange!.startsWith("-") ? "DECREASED" : Number(x.absoluteChange) === 0 ? "UNCHANGED" : "INCREASED") as "INCREASED" | "DECREASED" | "UNCHANGED",
        from,
        to,
        ruleVersion: 1 as const,
      }));
    return {
      ruleVersion: 1,
      family,
      computedAt: new Date(nowMs).toISOString(),
      timezone,
      firstDayOfWeek,
      grouping,
      cohort,
      freshness: "CURRENT_SOURCE_STATE_CONSISTENT_SNAPSHOT",
      current: { from, to, metrics: current, buckets: periodBuckets.map((b) => ({ ...b, metrics: metrics(b.from, b.to) })) },
      previous: { from: previousFrom, to: from, metrics: previous },
      comparisons,
      explanations,
    };
  }

  async function productivity(q: ProductivityQuery): Promise<Summary> {
    const { from, to } = checkRange(q.from, q.to);
    const timezone = q.timezone;
    if (typeof timezone !== "string" || !validZone(timezone)) throw bad();
    const nowMs = ctx.clock();
    const bounds = { start: dayBoundary(from, timezone), end: dayBoundary(to, timezone) };
    const entries = await entriesBetween(db, from, to);
    const live = await liveSpan(db, nowMs);
    const amounts = (b: Interval) => {
      const t = totals(entries, b);
      return { recordedMs: t.recorded, distinctWorkMs: t.distinct, overlapMs: t.overlap, manualMs: t.manual, trackedMs: t.tracked, entryCount: t.count };
    };
    const days: Summary["days"] = [];
    let start = bounds.start;
    for (let date = from; date < to; date = addDaysToDay(date, 1)) {
      const end = dayBoundary(addDaysToDay(date, 1), timezone);
      days.push({ localDate: date, ...amounts({ start, end }) });
      start = end;
    }
    const open = (await tasksTable(db).toArray()).filter((t) => personal(t) && !isMaster(t) && t.status === "open");
    const finished = amounts(bounds).entryCount;
    return {
      from,
      to,
      timezone,
      serverNow: new Date(nowMs).toISOString(),
      ...amounts(bounds),
      uncommittedWorkMs: unionMilliseconds(live.map((i) => clip(i, bounds)).filter((i): i is Interval => i !== null)),
      days,
      sessions: { started: finished, finished, abandoned: 0 },
      tasks: {
        scope: "CURRENT_ACTIONABLE",
        count: open.length,
        estimatedMinutes: open.reduce((n, t) => n + (t.durationMinutes ?? 0), 0),
        unknownEstimates: open.filter((t) => t.durationMinutes === null).length,
        quadrants: { DO: 0, SCHEDULE: 0, DELEGATE: 0, ELIMINATE: 0, UNCLASSIFIED: open.length },
      },
      definition: "CURRENT_NONVOID_ENTRIES_CLIPPED_TO_RANGE;DISTINCT_IS_INTERVAL_UNION;LIVE_EXCLUDED",
    };
  }

  const statistics = {
    getInsightsOverview: (init: RequestInitFor<"/api/v1/insights/overview", "get">) => insights("overview", init.query),
    getInsightsTasks: (init: RequestInitFor<"/api/v1/insights/tasks", "get">) => insights("tasks", init.query),
    getInsightsHabits: (init: RequestInitFor<"/api/v1/insights/habits", "get">) => insights("habits", init.query),
    getInsightsGoals: (init: RequestInitFor<"/api/v1/insights/goals", "get">) => insights("goals", init.query),
    getInsightsTime: (init: RequestInitFor<"/api/v1/insights/time", "get">) => insights("time", init.query),
    getInsightsFinance: (init: RequestInitFor<"/api/v1/insights/finance", "get">) => insights("finance", init.query),
    getProductivitySummary: (init: RequestInitFor<"/api/v1/productivity/summary", "get">) => productivity(init.query),
  };

  /** Titles for the metric rows (`MetricSource`): the habit / goal the metric belongs to, archived ones included. */
  const habits = {
    async getById(init: { path: { id: string } }) {
      const row = await habitsTable(db).get(init.path.id);
      if (!row) throw missing();
      return { id: row.id, title: row.title };
    },
  };
  const goals = {
    async getById(init: { path: { id: string } }) {
      const row = await goalsTable(db).get(init.path.id);
      if (!row) throw missing();
      return { id: row.id, title: row.title };
    },
  };
  return { statistics, habits, goals };
}

/** A proxy serving `real` members and refusing every other member of the same resource (LocalUnavailableError). */
function withRefusals(real: Record<string, unknown>, feature: string): object {
  const refusing = unavailableRepository<Record<string, unknown>>(feature);
  return new Proxy(real, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      return prop in target ? target[prop] : refusing[prop];
    },
  });
}

/*
 * A PersonalGapServices whose `statistics` (insights + productivity summary), `habits.getById` and `goals.getById`
 * are local; every other resource and member refuses. Mount it ONLY around the Insights screen: a present
 * `personalGap` makes other screens behave as "live API" (command palette, journal records, retention settings).
 */
export function createLocalStatisticsGap(db: LocalDb, ctx: LocalRepoContext): PersonalGapServices {
  const local = createLocalStatistics({ db, ctx });
  const real: Record<string, unknown> = {
    statistics: withRefusals(local.statistics, "statistics"),
    habits: withRefusals(local.habits, "habits"),
    goals: withRefusals(local.goals, "goals"),
  };
  return new Proxy(real, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      return prop in target ? target[prop] : (target[prop] = unavailableRepository<object>(prop));
    },
  }) as unknown as PersonalGapServices;
}
