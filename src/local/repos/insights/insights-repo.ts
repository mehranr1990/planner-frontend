import type {
  EnergyLevel,
  FocusWindowStats,
  Habit,
  InsightContext,
  InsightDayFilter,
  InsightPattern,
  InsightPatternId,
  InsightPatternResult,
  InsightsPeriod,
  InsightsSummary,
  Task,
} from "@/data/domain";
import { RepositoryError, type InsightsRepository, type Repositories } from "@/data/repositories";
import { addDaysToDay, parseDay } from "@/lib/dates/clock-time";
import { IRAN_WEEK } from "@/lib/dates/week";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { estimateAccuracy } from "../../rules/estimate-accuracy";
import { LocalUnavailableError } from "../errors";
import type { LocalRepoContext } from "../shared/context";
import type { InsightCoverage, InsightSourceName, InsightSourceStatus, WithCoverage } from "./types";
import { sliceSpan, zonedFields } from "./zoned";

/*
 * Local Insights: the Backend's pattern formulas (insights/application/insight-patterns.service.ts) over this
 * device's own records, mapped like the API adapter (src/data/api/api-insights-repository.ts). No sample data:
 * a source that is missing or refuses makes the tab "unavailable" and the answer's `coverage` says which; below a
 * threshold the tab reports progress ("collecting"). Reads only; nothing here writes.
 */

/** Days of use before the headline shows ("about 2 weeks"); same as the mock and the API adapter. */
export const INSIGHTS_REQUIRED_DAYS = 14;
const PERIOD_DAYS: Record<InsightsPeriod, number> = { "4w": 28, "3m": 91, year: 365 };
/** Backend thresholds. */
export const FOCUS_NEED = 5;
export const SIGNALS_NEED = 7;
export const HABITS_NEED = 10;
const FOCUS_DAY_MINUTES = 120;
const CONTEXTS: readonly InsightContext[] = ["personal", "projects", "teams", "companies", "other"];
const UNTRACKED: readonly InsightContext[] = ["projects", "teams", "companies", "other"];

const r1 = (value: number) => Math.round(value * 10) / 10;
const r2 = (value: number) => Math.round(value * 100) / 100;
const moodScore = (mood: number) => (mood - 1) * 2.5;
const ENERGY_SCORE: Record<EnergyLevel, number> = { low: 2.5, medium: 5, high: 8 };
const focusScore = (minutes: number) => Math.min(10, Math.round((minutes / 60) * 2.5 * 10) / 10);
const mean = (values: number[]) => (values.length ? r2(values.reduce((a, b) => a + b, 0) / values.length) : null);

type Source<T> = { status: "ok"; data: T } | { status: Exclude<InsightSourceStatus, "ok">; data: null };

interface EntryRow {
  id: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  taskId: string | null;
}
interface MoodDay {
  day: string;
  mood: number;
  energy: EnergyLevel;
}

async function attempt<T>(run: () => Promise<T>): Promise<Source<T>> {
  try {
    return { status: "ok", data: await run() };
  } catch (error) {
    if (error instanceof LocalUnavailableError) return { status: "refused", data: null };
    // Dexie: a table of a lane that is not installed in this schema.
    const name = (error as { name?: string } | null)?.name;
    if (name === "InvalidTableError" || name === "NotFoundError") return { status: "missing", data: null };
    throw error;
  }
}

interface Window {
  from: string;
  to: string;
  days: number;
  zone: string;
}

function windowOf(day: string, period: InsightsPeriod): Window {
  if (parseDay(day) === null) throw new RepositoryError("invalid", `Bad day "${day}"`);
  const days = PERIOD_DAYS[period];
  if (!days) throw new RepositoryError("invalid", `Bad period "${String(period)}"`);
  return { from: addDaysToDay(day, 1 - days), to: day, days, zone: getPlannerTimeZone() };
}

const inWindow = (day: string, w: Window) => day >= w.from && day <= w.to;

type Result = InsightPatternResult & WithCoverage;

export function createLocalInsights(
  db: LocalDb,
  _ctx: LocalRepoContext,
  repos: Pick<Repositories, "tasks" | "habits" | "journal">,
): InsightsRepository {
  const entriesIn = (w: Window) =>
    attempt(async () => {
      const rows = await db
        .table<EntryRow & { days: string[] }, string>("timeEntry")
        .where("days")
        .between(addDaysToDay(w.from, -1), addDaysToDay(w.to, 1), true, true)
        .distinct()
        .toArray();
      return rows.map(({ id, startMs, endMs, durationMs, taskId }) => ({ id, startMs, endMs, durationMs, taskId }));
    });

  const moodsIn = (w: Window) =>
    attempt(async (): Promise<MoodDay[]> => {
      const moods = await repos.journal.moods(w.from, w.to);
      // Only the numbers: reflection text never leaves the journal repository.
      return moods.map((entry) => ({ day: entry.day, mood: entry.mood, energy: entry.energy }));
    });

  const habitsAll = () => attempt(() => repos.habits.list());

  const doneTasksIn = (w: Window) =>
    attempt(async (): Promise<Task[]> => {
      const done = await repos.tasks.list({ view: "completed" });
      return done.filter(
        (task) => task.scope === "personal" && task.completedAt && inWindow(zonedFields(Date.parse(task.completedAt), w.zone).day, w),
      );
    });

  /** Entries with their in-window local-hour slices; entries wholly outside the window drop out. */
  function sliced(entries: EntryRow[], w: Window) {
    return entries
      .map((entry) => ({ entry, slices: sliceSpan(entry.startMs, entry.endMs, w.zone).filter((slice) => inWindow(slice.day, w)) }))
      .filter((row) => row.slices.length > 0);
  }

  function coverage(
    w: Window,
    sources: Partial<Record<InsightSourceName, { status: InsightSourceStatus; records: number }>>,
    dataDays: Iterable<string>,
    extra: Partial<InsightCoverage> = {},
  ): InsightCoverage {
    const missing = (Object.keys(sources) as InsightSourceName[]).filter((name) => sources[name]!.status !== "ok");
    return { from: w.from, to: w.to, days: w.days, daysWithData: new Set(dataDays).size, sources, missing, ...extra };
  }

  const unavailable = (cov: InsightCoverage): Result => ({ status: "unavailable", reason: "SOURCE_UNAVAILABLE", coverage: cov });

  function statsOf(grid: number[][], filter: InsightDayFilter, entries: number, allMinutes: number): FocusWindowStats {
    const days = filter === "all" ? null : new Set<number>(filter === "work" ? IRAN_WEEK.workDays : IRAN_WEEK.weekendDays);
    const rows = grid.filter((_, weekday) => !days || days.has(weekday));
    const minutesByHour = Array.from({ length: 24 }, (_, hour) => Math.round(rows.reduce((sum, row) => sum + row[hour]!, 0)));
    const total = minutesByHour.reduce((a, b) => a + b, 0);
    let best = -1;
    let bestMinutes = 0;
    for (let hour = 0; hour < 23; hour++) {
      const pair = minutesByHour[hour]! + minutesByHour[hour + 1]!;
      if (pair > bestMinutes) [best, bestMinutes] = [hour, pair];
    }
    const all = filter === "all";
    return {
      minutesByHour,
      totalMinutes: total,
      sessionsCompleted: all ? entries : null,
      sessionsStarted: null,
      averageSessionMinutes: all && entries > 0 ? Math.round(allMinutes / entries) : null,
      bestWindow: best >= 0 ? [best, best + 2] : null,
      bestShare: best >= 0 && total > 0 ? Math.round((bestMinutes / total) * 10_000) / 10_000 : null,
      interruptedHour: null,
    };
  }

  async function focus(w: Window): Promise<Result> {
    const source = await entriesIn(w);
    if (source.status !== "ok") return unavailable(coverage(w, { timeEntries: { status: source.status, records: 0 } }, []));
    const rows = sliced(source.data, w);
    const cov = coverage(w, { timeEntries: { status: "ok", records: rows.length } }, rows.flatMap((row) => row.slices.map((slice) => slice.day)));
    if (rows.length < FOCUS_NEED) return { status: "collecting", have: rows.length, need: FOCUS_NEED, coverage: cov };
    const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    let total = 0;
    for (const row of rows) {
      for (const slice of row.slices) {
        grid[slice.weekday]![slice.hour]! += slice.minutes;
        total += slice.minutes;
      }
    }
    const pattern: InsightPattern = {
      id: "focus",
      byDays: {
        all: statsOf(grid, "all", rows.length, total),
        work: statsOf(grid, "work", rows.length, total),
        weekend: statsOf(grid, "weekend", rows.length, total),
      },
    };
    return { status: "ready", pattern, coverage: cov };
  }

  async function time(w: Window): Promise<Result> {
    const previous: Window = { ...w, from: addDaysToDay(w.from, -w.days), to: addDaysToDay(w.from, -1) };
    const source = await entriesIn({ ...w, from: previous.from });
    if (source.status !== "ok") {
      return unavailable(coverage(w, { timeEntries: { status: source.status, records: 0 } }, [], { untrackedContexts: UNTRACKED }));
    }
    const tally = (win: Window) => {
      const days = Array.from({ length: 7 }, (_, weekday) => ({ weekday, minutes: 0 }));
      const dayKeys = new Set<string>();
      let entries = 0;
      for (const row of sliced(source.data, win)) {
        entries++;
        for (const slice of row.slices) {
          days[slice.weekday]!.minutes += slice.minutes;
          dayKeys.add(slice.day);
        }
      }
      return { days, total: days.reduce((sum, d) => sum + d.minutes, 0), dayKeys, entries };
    };
    const current = tally(w);
    const before = tally(previous);
    const cov = coverage(w, { timeEntries: { status: "ok", records: current.entries } }, current.dayKeys, { untrackedContexts: UNTRACKED });
    if (current.total === 0) return { status: "collecting", have: 0, need: 1, coverage: cov };
    const zero = () => Object.fromEntries(CONTEXTS.map((id) => [id, 0])) as Record<InsightContext, number>;
    // Week order (first = the planner week start): Saturday first for the Iranian week.
    const order = Array.from({ length: 7 }, (_, index) => (IRAN_WEEK.weekStartsOn + index) % 7);
    const pattern: InsightPattern = {
      id: "time",
      days: order.map((weekday) => ({ weekday, minutes: { ...zero(), personal: Math.round(current.days[weekday]!.minutes) } })),
      // One tracked context only, so its share is 1 whenever the previous period had any time.
      previousShare: before.total > 0 ? { ...zero(), personal: 1 } : null,
      topProject: null,
    };
    return { status: "ready", pattern, coverage: cov };
  }

  async function signals(w: Window): Promise<Result> {
    const [moods, entries] = await Promise.all([moodsIn(w), entriesIn(w)]);
    if (moods.status !== "ok" || entries.status !== "ok") {
      return unavailable(coverage(w, { journal: { status: moods.status, records: 0 }, timeEntries: { status: entries.status, records: 0 } }, []));
    }
    const rows = sliced(entries.data, w);
    const byDay = new Map<string, number>();
    for (const row of rows) for (const slice of row.slices) byDay.set(slice.day, (byDay.get(slice.day) ?? 0) + slice.minutes);
    const moodDays = moods.data.filter((m) => inWindow(m.day, w));
    const cov = coverage(
      w,
      { journal: { status: "ok", records: moodDays.length }, timeEntries: { status: "ok", records: rows.length } },
      moodDays.map((m) => m.day),
    );
    if (moodDays.length < SIGNALS_NEED) return { status: "collecting", have: moodDays.length, need: SIGNALS_NEED, coverage: cov };
    const days = [...moodDays].sort((a, b) => (a.day < b.day ? -1 : 1)).map((m) => ({ ...m, focusMinutes: Math.round(byDay.get(m.day) ?? 0) }));
    const scaled = (values: number[]) => {
      const m = mean(values);
      return m === null ? null : r1(moodScore(m));
    };
    const pattern: InsightPattern = {
      id: "signals",
      days: days.map((d) => ({ day: d.day, mood: moodScore(d.mood), energy: ENERGY_SCORE[d.energy] ?? null, focus: focusScore(d.focusMinutes) })),
      moodWithFocus: scaled(days.filter((d) => d.focusMinutes >= FOCUS_DAY_MINUTES).map((d) => d.mood)),
      moodWithoutFocus: scaled(days.filter((d) => d.focusMinutes < FOCUS_DAY_MINUTES).map((d) => d.mood)),
    };
    return { status: "ready", pattern, coverage: cov };
  }

  async function estimates(w: Window): Promise<Result> {
    const tasks = await doneTasksIn(w);
    if (tasks.status !== "ok") {
      return unavailable(coverage(w, { tasks: { status: tasks.status, records: 0 } }, []));
    }
    const ids = tasks.data.map((task) => task.id);
    const minutes = new Map<string, number>();
    const entries = await attempt(async () => {
      if (!ids.length) return null;
      const rows = await db.table<EntryRow, string>("timeEntry").where("taskId").anyOf(ids).toArray();
      for (const row of rows) if (row.taskId) minutes.set(row.taskId, (minutes.get(row.taskId) ?? 0) + row.durationMs / 60_000);
      return null;
    });
    const states = { tasks: { status: "ok" as const, records: tasks.data.length }, timeEntries: { status: entries.status, records: minutes.size } };
    if (entries.status !== "ok") return unavailable(coverage(w, states, []));
    const dayKeys = tasks.data.map((task) => zonedFields(Date.parse(task.completedAt!), w.zone).day);
    const result = estimateAccuracy(
      tasks.data.map((task) => ({ category: task.category ?? null, estimatedMinutes: task.durationMinutes, actualMinutes: minutes.get(task.id) ?? 0 })),
    );
    if (result.status === "collecting") return { ...result, coverage: coverage(w, states, dayKeys) };
    const { excluded, categories, suggestion } = result.pattern;
    const pattern: InsightPattern = { id: "estimates", categories: categories.map(({ id, ratio }) => ({ id, ratio })), suggestion };
    return { status: "ready", pattern, coverage: coverage(w, states, dayKeys, { excluded }) };
  }

  async function habits(w: Window): Promise<Result> {
    const [moods, list] = await Promise.all([moodsIn(w), habitsAll()]);
    if (moods.status !== "ok" || list.status !== "ok") {
      return unavailable(coverage(w, { journal: { status: moods.status, records: 0 }, habits: { status: list.status, records: 0 } }, []));
    }
    const moodByDay = new Map(moods.data.filter((m) => inWindow(m.day, w)).map((m) => [m.day, m.mood]));
    const note = "Archived habits are not counted.";
    const cov = coverage(w, { journal: { status: "ok", records: moodByDay.size }, habits: { status: "ok", records: list.data.length } }, moodByDay.keys(), { note });
    if (moodByDay.size < HABITS_NEED) return { status: "collecting", have: moodByDay.size, need: HABITS_NEED, coverage: cov };
    const rows = list.data
      .map((habit: Habit) => {
        const done = new Set(habit.doneDays.filter((d) => inWindow(d, w)));
        const doneMood = mean([...moodByDay].filter(([day]) => done.has(day)).map(([, mood]) => mood));
        const notDoneMood = mean([...moodByDay].filter(([day]) => !done.has(day)).map(([, mood]) => mood));
        return { habitId: habit.id, title: habit.title, doneMood, notDoneMood };
      })
      .filter((row): row is { habitId: string; title: string; doneMood: number; notDoneMood: number } => row.doneMood !== null && row.notDoneMood !== null)
      .map((row) => ({ ...row, doneMood: r1(moodScore(row.doneMood)), notDoneMood: r1(moodScore(row.notDoneMood)) }))
      .sort((a, b) => b.doneMood - b.notDoneMood - (a.doneMood - a.notDoneMood));
    // No habit has both done and not-done mood days yet: progress, not an empty chart.
    if (!rows.length) {
      return { status: "collecting", have: 0, need: 1, coverage: { ...cov, note: `${note} Needs a habit with mood check-ins on days done and not done.` } };
    }
    return { status: "ready", pattern: { id: "habits", rows }, coverage: cov };
  }

  const build = { focus, time, signals, estimates, habits } satisfies Record<InsightPatternId, (w: Window) => Promise<Result>>;

  return {
    // No honest source for "today's deep work already sits in the window" without the day's blocks: the API adapter
    // returns null too, and a guessed `bookedToday` would be invented.
    async highlight() {
      return null;
    },

    async summary(day, period): Promise<InsightsSummary & WithCoverage> {
      const w = windowOf(day, period);
      const [entries, moods, done, focusResult, habitsResult] = await Promise.all([entriesIn(w), moodsIn(w), doneTasksIn(w), focus(w), habits(w)]);
      const dayKeys = new Set<string>();
      if (entries.status === "ok") for (const row of sliced(entries.data, w)) for (const slice of row.slices) dayKeys.add(slice.day);
      if (moods.status === "ok") for (const m of moods.data) if (inWindow(m.day, w)) dayKeys.add(m.day);
      if (done.status === "ok") for (const task of done.data) dayKeys.add(zonedFields(Date.parse(task.completedAt!), w.zone).day);
      const sources = {
        timeEntries: { status: entries.status, records: entries.data?.length ?? 0 },
        journal: { status: moods.status, records: moods.data?.filter((m) => inWindow(m.day, w)).length ?? 0 },
        tasks: { status: done.status, records: done.data?.length ?? 0 },
      };
      const window = focusResult.status === "ready" ? (focusResult.pattern as Extract<InsightPattern, { id: "focus" }>).byDays.all.bestWindow : null;
      const topHabit = habitsResult.status === "ready" ? (habitsResult.pattern as Extract<InsightPattern, { id: "habits" }>).rows[0] : undefined;
      const headline = dayKeys.size >= INSIGHTS_REQUIRED_DAYS && window && topHabit ? { focusWindow: window, habitId: topHabit.habitId, habitTitle: topHabit.title } : null;
      return { period, activeDays: dayKeys.size, requiredDays: INSIGHTS_REQUIRED_DAYS, headline, coverage: coverage(w, sources, dayKeys) };
    },

    async pattern(id, day, period) {
      const w = windowOf(day, period);
      const run = build[id];
      if (!run) throw new RepositoryError("invalid", `Unknown pattern "${String(id)}"`);
      // The generic return cannot be inferred from the dispatch table.
      return (await run(w)) as never;
    },
  };
}
