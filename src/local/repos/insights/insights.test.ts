import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InsightPatternId, InsightsPeriod } from "@/data/domain";
import type { Repositories } from "@/data/repositories";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone, setPlannerTimeZone } from "@/lib/dates/zone";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createLocalRepositories } from "../create";
import { makeRepoContext } from "../shared/context";
import { unavailableRepository } from "../unavailable";
import { createInsightsSlots } from "./index";
import type { WithCoverage } from "./types";

const TODAY = "2026-10-13"; // Tuesday
const NOW = "2026-10-13T14:35:00+03:30";
const ZONE = getPlannerTimeZone();

let counter = 0;
let db: LocalDb;
let repos: Repositories;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let seq = 0;

const options = () => ({ today: () => TODAY, now: () => NOW, clock: () => 10_000 + ++seq });

/** A recorded work span starting at `iso` for `minutes`, filed under the planner days it touches (Tehran). */
async function entry(startIso: string, minutes: number, taskId: string | null = null) {
  const startMs = Date.parse(startIso);
  const endMs = startMs + minutes * 60_000;
  const day = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran" }).format(ms);
  seq += 1;
  await db.table("timeEntry").add({
    id: `te-${seq}`, opId: `op-${seq}`, day: day(startMs), days: [...new Set([day(startMs), day(endMs - 1)])],
    startAt: new Date(startMs).toISOString(), endAt: new Date(endMs).toISOString(), startMs, endMs, durationMs: minutes * 60_000,
    timezone: "Asia/Tehran", cycle: 1, taskId, source: "focus", rev: 1, updatedAt: 1,
  });
}

const pattern = (id: InsightPatternId, period: InsightsPeriod = "4w", day = TODAY) => repos.insights.pattern(id, day, period) as Promise<ReturnType<Repositories["insights"]["pattern"]> extends Promise<infer R> ? R & WithCoverage : never>;

async function moodDays(count: number, mood: 1 | 2 | 3 | 4 | 5 = 3, from = TODAY) {
  for (let i = 0; i < count; i++) await repos.journal.checkIn(addDaysToDay(from, -i), { mood, energy: "medium" });
}

beforeEach(async () => {
  counter += 1;
  seq = 0;
  setPlannerTimeZone("Asia/Tehran");
  db = await openLocalDb(`acct-insights-${counter}`);
  repos = createLocalRepositories(db, options());
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(async () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  setPlannerTimeZone(ZONE);
  vi.restoreAllMocks();
});

describe("empty data", () => {
  it("every tab is collecting with zero progress (never throws, never a chart) and says what it read", async () => {
    const results = await Promise.all((["focus", "time", "signals", "estimates", "habits"] as const).map((id) => pattern(id)));
    expect(results.map((r) => r.status)).toEqual(["collecting", "collecting", "collecting", "collecting", "collecting"]);
    expect(results.map((r) => (r.status === "collecting" ? [r.have, r.need] : null))).toEqual([[0, 5], [0, 1], [0, 7], [0, 5], [0, 10]]);
    for (const r of results) {
      expect(r.coverage).toMatchObject({ from: "2026-09-16", to: TODAY, days: 28, daysWithData: 0, missing: [] });
    }
  });

  it("summary: no active days, no headline, no highlight, every source ok and empty", async () => {
    const summary = (await repos.insights.summary(TODAY, "4w")) as Awaited<ReturnType<Repositories["insights"]["summary"]>> & WithCoverage;
    expect(summary).toMatchObject({ period: "4w", activeDays: 0, requiredDays: 14, headline: null });
    expect(summary.coverage.sources).toEqual({ timeEntries: { status: "ok", records: 0 }, journal: { status: "ok", records: 0 }, tasks: { status: "ok", records: 0 } });
    expect(await repos.insights.highlight(TODAY)).toBeNull();
  });

  it("reads never write: no outbox ops", async () => {
    await repos.insights.summary(TODAY, "year");
    await pattern("focus", "year");
    expect(await listOutbox(db)).toHaveLength(0);
  });

  it("rejects a bad day", async () => {
    await expect(repos.insights.summary("2026-13-40", "4w")).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("focus (Backend threshold 5 entries)", () => {
  it("4 entries collect, exactly 5 is ready", async () => {
    for (let i = 0; i < 4; i++) await entry(`2026-10-0${i + 1}T06:30:00Z`, 40); // 10:00 Tehran
    expect(await pattern("focus")).toMatchObject({ status: "collecting", have: 4, need: 5 });
    await entry("2026-10-05T06:30:00Z", 40);
    const ready = await pattern("focus");
    expect(ready.status).toBe("ready");
    if (ready.status !== "ready" || ready.pattern.id !== "focus") throw new Error("expected focus");
    const all = ready.pattern.byDays.all;
    expect(all.totalMinutes).toBe(200);
    expect(all.minutesByHour[10]).toBe(200);
    expect(all.bestWindow).toEqual([9, 11]); // ties go to the earliest pair, like the Backend
    expect(all.bestShare).toBe(1);
    expect(all.sessionsCompleted).toBe(5);
    expect(all.averageSessionMinutes).toBe(40);
    expect(all.sessionsStarted).toBeNull();
    expect(ready.coverage).toMatchObject({ daysWithData: 5, sources: { timeEntries: { status: "ok", records: 5 } } });
  });

  it("splits work days from weekend (Friday) by weekday; Thursday is in neither filter", async () => {
    // 2026-10-13 Tue, 2026-10-15 Thu, 2026-10-16 Fri, 2026-10-10 Sat (Tehran 10:00 each)
    for (const d of ["2026-10-13", "2026-10-13", "2026-10-10", "2026-10-15"]) await entry(`${d}T06:30:00Z`, 60);
    await entry("2026-10-16T06:30:00Z", 30);
    const r = await pattern("focus", "4w", "2026-10-16");
    if (r.status !== "ready" || r.pattern.id !== "focus") throw new Error("expected focus");
    expect(r.pattern.byDays.all.totalMinutes).toBe(270);
    expect(r.pattern.byDays.work.totalMinutes).toBe(180);
    expect(r.pattern.byDays.weekend.totalMinutes).toBe(30);
    expect(r.pattern.byDays.work.sessionsCompleted).toBeNull();
  });

  it("only the period's days count: an entry before the window is ignored; 3m reaches further back", async () => {
    for (let i = 0; i < 5; i++) await entry("2026-08-20T06:30:00Z", 30);
    expect(await pattern("focus", "4w")).toMatchObject({ status: "collecting", have: 0 });
    expect(await pattern("focus", "3m")).toMatchObject({ status: "ready" });
  });

  it("the window edge: the first day of a 4w period counts, the day before does not", async () => {
    // TODAY 2026-10-13, 4w -> from 2026-09-16
    for (let i = 0; i < 5; i++) await entry("2026-09-16T06:30:00Z", 30);
    expect(await pattern("focus")).toMatchObject({ status: "ready" });
    await db.table("timeEntry").clear();
    for (let i = 0; i < 5; i++) await entry("2026-09-15T06:30:00Z", 30);
    expect(await pattern("focus")).toMatchObject({ status: "collecting", have: 0 });
  });
});

describe("time (Saturday-start Iran week)", () => {
  it("is collecting (0/1) with no tracked time", async () => {
    expect(await pattern("time")).toMatchObject({ status: "collecting", have: 0, need: 1 });
  });

  it("orders days Saturday first and splits a Friday-night span at local midnight", async () => {
    // Fri 23:30 -> Sat 00:30 Tehran
    await entry("2026-10-16T20:00:00Z", 60);
    const r = await pattern("time", "4w", "2026-10-20");
    if (r.status !== "ready" || r.pattern.id !== "time") throw new Error("expected time");
    expect(r.pattern.days.map((d) => d.weekday)).toEqual([6, 0, 1, 2, 3, 4, 5]);
    expect(r.pattern.days[0]!.minutes.personal).toBe(30); // Saturday
    expect(r.pattern.days[6]!.minutes.personal).toBe(30); // Friday
    expect(r.pattern.days[0]!.minutes).toMatchObject({ projects: 0, teams: 0, companies: 0, other: 0 });
    expect(r.pattern.previousShare).toBeNull();
    expect(r.pattern.topProject).toBeNull();
    expect(r.coverage.untrackedContexts).toEqual(["projects", "teams", "companies", "other"]);
  });

  it("previousShare is set once the previous period had time", async () => {
    await entry("2026-09-01T06:30:00Z", 30);
    await entry("2026-10-10T06:30:00Z", 30);
    const r = await pattern("time");
    if (r.status !== "ready" || r.pattern.id !== "time") throw new Error("expected time");
    expect(r.pattern.previousShare).toMatchObject({ personal: 1 });
  });

  it("DST: a London fall-back day (25 hours) keeps every minute of a day-long span", async () => {
    setPlannerTimeZone("Europe/London");
    const start = Date.UTC(2026, 9, 24, 23, 0); // 00:00 BST on the 25th
    const mins = 25 * 60;
    seq += 1;
    await db.table("timeEntry").add({
      id: "dst", opId: "dst", day: "2026-10-25", days: ["2026-10-25"], startAt: "", endAt: "", startMs: start, endMs: start + mins * 60_000,
      durationMs: mins * 60_000, timezone: "Europe/London", cycle: 1, taskId: null, source: "focus", rev: 1, updatedAt: 1,
    });
    const r = await pattern("time", "4w", "2026-10-25");
    if (r.status !== "ready" || r.pattern.id !== "time") throw new Error("expected time");
    const total = r.pattern.days.reduce((sum, d) => sum + d.minutes.personal, 0);
    expect(total).toBe(1500);
  });
});

describe("signals (Backend threshold 7 mood days)", () => {
  it("6 mood days collect, exactly 7 is ready; focus >= 120 min splits the days", async () => {
    await moodDays(6, 4);
    expect(await pattern("signals")).toMatchObject({ status: "collecting", have: 6, need: 7 });
    await repos.journal.checkIn(addDaysToDay(TODAY, -6), { mood: 2, energy: "high" });
    // two hours of focus on TODAY only
    await entry("2026-10-13T06:30:00Z", 120);
    const r = await pattern("signals");
    if (r.status !== "ready" || r.pattern.id !== "signals") throw new Error("expected signals");
    expect(r.pattern.days).toHaveLength(7);
    expect(r.pattern.days.at(-1)).toMatchObject({ day: TODAY, mood: 7.5, energy: 5, focus: 5 });
    expect(r.pattern.days[0]).toMatchObject({ mood: 2.5, energy: 8, focus: 0 });
    expect(r.pattern.moodWithFocus).toBe(7.5);
    expect(r.pattern.moodWithoutFocus).toBe(6.7); // (5*4 + 2) / 6 = 3.67 -> (3.67-1)*2.5
    expect(r.coverage.sources).toEqual({ journal: { status: "ok", records: 7 }, timeEntries: { status: "ok", records: 1 } });
  });

  it("never carries journal text", async () => {
    await repos.journal.checkIn(TODAY, { mood: 3, energy: "low", note: "very private note" });
    await moodDays(6, 3, addDaysToDay(TODAY, -1));
    expect(JSON.stringify(await pattern("signals"))).not.toContain("private");
  });
});

describe("habits (Backend threshold 10 mood days)", () => {
  it("9 mood days collect; 10 with a habit done on some days is ready; the mood gap sorts rows", async () => {
    const habit = await repos.habits.create({ title: "Read" });
    await moodDays(9, 3);
    expect(await pattern("habits")).toMatchObject({ status: "collecting", have: 9, need: 10 });
    // 10th day: mood 5 and the habit done that day only
    await repos.journal.checkIn(addDaysToDay(TODAY, -9), { mood: 5, energy: "medium" });
    await repos.habits.setDone(habit.id, addDaysToDay(TODAY, -9), true);
    const r = await pattern("habits");
    if (r.status !== "ready" || r.pattern.id !== "habits") throw new Error("expected habits");
    expect(r.pattern.rows).toEqual([{ habitId: habit.id, title: "Read", doneMood: 10, notDoneMood: 5 }]);
    expect(r.coverage.sources.habits).toEqual({ status: "ok", records: 1 });
  });

  it("with no habit (or one never done / always done) it reports progress toward one usable habit", async () => {
    await moodDays(10, 3);
    expect(await pattern("habits")).toMatchObject({ status: "collecting", have: 0, need: 1 });
  });
});

describe("estimates (ported Backend rule)", () => {
  async function doneTask(category: "design" | "admin", estimate: number, actual: number) {
    const task = await repos.tasks.create({ title: "t", durationMinutes: estimate });
    await repos.tasks.update(task.id, { category });
    await repos.tasks.setDone(task.id, true);
    if (actual > 0) await entry("2026-10-13T06:30:00Z", actual, task.id);
  }

  it("4 measured tasks collect, 5 are ready with the buffer suggestion and the exclusions", async () => {
    for (let i = 0; i < 4; i++) await doneTask("design", 60, 90);
    expect(await pattern("estimates")).toMatchObject({ status: "collecting", have: 4, need: 5 });
    await doneTask("design", 60, 90);
    await doneTask("admin", 30, 0); // untracked
    const r = await pattern("estimates");
    if (r.status !== "ready" || r.pattern.id !== "estimates") throw new Error("expected estimates");
    expect(r.pattern.categories).toEqual([{ id: "design", ratio: 1.5 }]);
    expect(r.pattern.suggestion).toEqual({ category: "design", bufferPercent: 50 });
    expect(r.coverage.excluded).toEqual({ uncategorized: 0, unestimated: 0, untracked: 1 });
    expect(r.coverage.sources.tasks).toEqual({ status: "ok", records: 6 });
  });
});

describe("summary and headline", () => {
  it("activeDays is the union of focus, check-in and completed-task days; headline needs 14 days + focus + a habit", async () => {
    const habit = await repos.habits.create({ title: "Walk" });
    for (let i = 0; i < 14; i++) {
      const day = addDaysToDay(TODAY, -i);
      await repos.journal.checkIn(day, { mood: i % 2 ? 2 : 5, energy: "medium" });
      if (i % 2 === 0) await repos.habits.setDone(habit.id, day, true);
    }
    expect((await repos.insights.summary(TODAY, "4w")).headline).toBeNull(); // no focus yet
    for (let i = 0; i < 5; i++) await entry(`2026-10-0${i + 1}T06:30:00Z`, 40);
    const summary = await repos.insights.summary(TODAY, "4w");
    expect(summary.activeDays).toBe(14 + 0); // all focus days are also check-in days
    expect(summary.headline).toEqual({ focusWindow: [9, 11], habitId: habit.id, habitTitle: "Walk" });
  });

  it("13 active days: no headline (exactly-below the threshold); 14: headline", async () => {
    const habit = await repos.habits.create({ title: "Walk" });
    for (let i = 0; i < 13; i++) {
      await repos.journal.checkIn(addDaysToDay(TODAY, -i), { mood: i % 2 ? 2 : 5, energy: "medium" });
      if (i % 2 === 0) await repos.habits.setDone(habit.id, addDaysToDay(TODAY, -i), true);
    }
    for (let i = 0; i < 5; i++) await entry(`2026-10-0${i + 1}T06:30:00Z`, 40);
    expect(await repos.insights.summary(TODAY, "4w")).toMatchObject({ activeDays: 13, headline: null });
    await repos.journal.checkIn(addDaysToDay(TODAY, -13), { mood: 3, energy: "medium" });
    expect((await repos.insights.summary(TODAY, "4w")).headline).not.toBeNull();
  });
});

describe("a source that refuses or is missing", () => {
  it("refused habits: the habits tab is unavailable and names the source; summary still answers", async () => {
    const slots = createInsightsSlots(db, makeRepoContext(options()), {
      tasks: repos.tasks, blocks: repos.blocks, goals: repos.goals, habits: unavailableRepository<never>("habits"), journal: repos.journal, finance: repos.finance, plan: repos.plan,
    });
    const tab = (await slots.insights.pattern("habits", TODAY, "4w")) as unknown as { status: string; reason: string } & WithCoverage;
    expect(tab).toMatchObject({ status: "unavailable", reason: "SOURCE_UNAVAILABLE" });
    expect(tab.coverage.missing).toEqual(["habits"]);
    expect(tab.coverage.sources.habits).toEqual({ status: "refused", records: 0 });
    expect(await slots.insights.pattern("focus", TODAY, "4w")).toMatchObject({ status: "collecting" });
    expect(await slots.insights.summary(TODAY, "4w")).toMatchObject({ activeDays: 0, headline: null });
  });

  it("refused journal: signals unavailable and summary lists the journal as refused", async () => {
    const slots = createInsightsSlots(db, makeRepoContext(options()), {
      tasks: repos.tasks, blocks: repos.blocks, goals: repos.goals, habits: repos.habits, journal: unavailableRepository<never>("journal"), finance: repos.finance, plan: repos.plan,
    });
    const tab = (await slots.insights.pattern("signals", TODAY, "4w")) as unknown as { status: string } & WithCoverage;
    expect(tab.status).toBe("unavailable");
    expect(tab.coverage.missing).toEqual(["journal"]);
    const summary = (await slots.insights.summary(TODAY, "4w")) as unknown as WithCoverage;
    expect(summary.coverage.missing).toEqual(["journal"]);
  });

  it("refused tasks: estimates unavailable", async () => {
    const slots = createInsightsSlots(db, makeRepoContext(options()), {
      tasks: unavailableRepository<never>("tasks"), blocks: repos.blocks, goals: repos.goals, habits: repos.habits, journal: repos.journal, finance: repos.finance, plan: repos.plan,
    });
    const tab = (await slots.insights.pattern("estimates", TODAY, "4w")) as unknown as { status: string } & WithCoverage;
    expect(tab).toMatchObject({ status: "unavailable" });
    expect(tab.coverage.missing).toEqual(["tasks"]);
  });
});
