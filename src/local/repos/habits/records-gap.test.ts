import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { habitStats } from "./entries";
import { createLocalHabitsRepository } from "./habits-repo";
import { createLocalHabitRecordsGap } from "./records-gap";


const TODAY = "2026-10-13";
let counter = 0;
let tick = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const ctx = () => makeRepoContext({ today: () => TODAY, now: () => `${TODAY}T10:00:00+03:30`, clock: () => 1_000 + ++tick, newId: () => `id-${++tick}` });
const setup = (target: LocalDb = db) => {
  const c = ctx();
  const repo = createLocalHabitsRepository(target, c);
  return { repo, gap: createLocalHabitRecordsGap(target, c, repo) };
};

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-habit-records-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const header = (revision: number) => ({ "If-Match": `"${revision}"` });

describe("habit records (local personalGap.habits)", () => {
  it("serves the habit, a synthesized schedule and entries derived from the row", async () => {
    const { repo, gap } = setup();
    const habit = await repo.create({ title: "Read", restWeekdays: [5], target: { amount: 10, unit: "pages" } });
    await repo.logAmount(habit.id, "2026-10-12", 4);
    await repo.setDayMark(habit.id, "2026-10-11", "skip");
    await repo.setDayMark(habit.id, "2026-10-10", "rest");
    const dto = await gap.habits.getById({ path: { id: habit.id } });
    expect(dto).toMatchObject({ id: habit.id, type: "QUANTITY", unit: "PAGES", purpose: "GENERIC", revision: 4 });
    const schedules = await gap.habits.getByIdSchedules({ path: { id: habit.id } });
    expect(schedules.items[0]).toMatchObject({ effectiveFrom: TODAY, target: "10", status: "ACTIVE", schedule: { rule: { kind: "WEEKDAYS", weekdays: [1, 2, 3, 4, 6, 7] } } });
    const entries = await gap.habits.getByIdEntries({ path: { id: habit.id }, query: { from: "2026-10-01", to: "2026-10-13" } });
    expect(entries.items.map((e) => [e.localDate, e.kind, e.value, e.state, e.revision])).toEqual([
      ["2026-10-12", "QUANTITY", "4", "RECORDED", 1],
      ["2026-10-11", "SKIP", null, "RECORDED", 1],
      ["2026-10-10", "REST", null, "RECORDED", 1],
    ]);
    await expect(gap.habits.getById({ path: { id: "nope" } })).rejects.toMatchObject({ status: 404 });
  });

  it("corrects a value and keeps revision history; void keeps the last kind and value", async () => {
    const { repo, gap } = setup();
    const habit = await repo.create({ title: "Read", target: { amount: 10, unit: "pages" } });
    await repo.logAmount(habit.id, "2026-10-12", 4);
    let row = await gap.habits.getById({ path: { id: habit.id } });
    const before = (await listOutbox(db)).length;
    await gap.habits.updateByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" }, header: header(1), body: { habitRevision: row.revision, value: "12" } });
    row = await gap.habits.getById({ path: { id: habit.id } });
    // Exactly one outbox op per correction.
    expect((await listOutbox(db)).length).toBe(before + 1);
    expect(row.revision).toBe(3);
    const entry = await gap.habits.getByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" } });
    expect(entry).toMatchObject({ revision: 2, value: "12", state: "RECORDED", current: true });
    await gap.habits.updateByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" }, header: header(2), body: { habitRevision: row.revision, void: true } });
    const voided = await gap.habits.getByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" } });
    expect(voided).toMatchObject({ revision: 3, state: "VOID", kind: "QUANTITY", value: "12" });
    const history = await gap.habits.getByIdEntriesByEntryIdHistory({ path: { id: habit.id, entryId: "2026-10-12" } });
    expect(history.items.map((e) => [e.revision, e.state, e.value, e.current])).toEqual([
      [3, "VOID", "12", true],
      [2, "RECORDED", "12", false],
      [1, "RECORDED", "4", false],
    ]);
    // The void entry stays listed (as online) and the day is no longer logged on the habit row.
    const list = await gap.habits.getByIdEntries({ path: { id: habit.id }, query: { from: "2026-10-01", to: "2026-10-13" } });
    expect(list.items).toHaveLength(1);
    expect((await repo.list())[0]!.amounts?.["2026-10-12"]).toBeUndefined();
  });

  it("refuses stale revisions (409), bad values (400), values on skip/rest and voided entries; writes nothing", async () => {
    const { repo, gap } = setup();
    const habit = await repo.create({ title: "Read", target: { amount: 10, unit: "pages" } });
    await repo.logAmount(habit.id, "2026-10-12", 4);
    await repo.setDayMark(habit.id, "2026-10-11", "skip");
    const { revision } = await gap.habits.getById({ path: { id: habit.id } });
    const outbox = (await listOutbox(db)).length;
    const patch = (entryId: string, rev: number, habitRevision: number, body: object) =>
      gap.habits.updateByIdEntriesByEntryId({ path: { id: habit.id, entryId }, header: header(rev), body: { habitRevision, ...body } as never });
    await expect(patch("2026-10-12", 1, revision - 1, { value: "5" })).rejects.toMatchObject({ status: 409 });
    await expect(patch("2026-10-12", 9, revision, { value: "5" })).rejects.toMatchObject({ status: 409 });
    await expect(patch("2026-10-12", 1, revision, { value: "abc" })).rejects.toMatchObject({ status: 400 });
    await expect(patch("2026-10-11", 1, revision, { value: "5" })).rejects.toMatchObject({ status: 400 });
    await expect(patch("2026-10-01", 1, revision, { void: true })).rejects.toMatchObject({ status: 404 });
    expect((await listOutbox(db)).length).toBe(outbox);
    expect((await gap.habits.getById({ path: { id: habit.id } })).revision).toBe(revision);
    await patch("2026-10-12", 1, revision, { void: true });
    await expect(patch("2026-10-12", 2, revision + 1, { value: "5" })).rejects.toMatchObject({ status: 400 });
  });

  it("two connections correcting the same entry: one wins, the other gets 409", async () => {
    const first = setup();
    const habit = await first.repo.create({ title: "Read", target: { amount: 10, unit: "pages" } });
    await first.repo.logAmount(habit.id, "2026-10-12", 4);
    const second = setup(await openLocalDb(`acct-habit-records-${counter}`));
    const { revision } = await first.gap.habits.getById({ path: { id: habit.id } });
    const call = (gap: typeof first.gap, value: string) =>
      gap.habits.updateByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" }, header: header(1), body: { habitRevision: revision, value } });
    const results = await Promise.allSettled([call(first.gap, "5"), call(second.gap, "6")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    const history = await first.gap.habits.getByIdEntriesByEntryIdHistory({ path: { id: habit.id, entryId: "2026-10-12" } });
    expect(history.items.map((e) => e.revision)).toEqual([2, 1]);
  });

  it("an outbox failure rolls back the row and the revision history", async () => {
    const { repo, gap } = setup();
    const habit = await repo.create({ title: "Read", target: { amount: 10, unit: "pages" } });
    await repo.logAmount(habit.id, "2026-10-12", 4);
    const { revision } = await gap.habits.getById({ path: { id: habit.id } });
    const revisions = await db.table("habitEntryRevisions").count();
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("quota"));
    await expect(gap.habits.updateByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" }, header: header(1), body: { habitRevision: revision, value: "7" } })).rejects.toBeDefined();
    spy.mockRestore();
    expect(await db.table("habitEntryRevisions").count()).toBe(revisions);
    expect((await repo.list())[0]!.amounts?.["2026-10-12"]).toBe(4);
  });

  it("history of a day that existed before the history table starts with a synthesized revision 1", async () => {
    const { repo, gap } = setup();
    const habit = await repo.create({ title: "Run" });
    await repo.setDone(habit.id, "2026-10-12", true);
    await db.table("habitEntryRevisions").clear(); // as if recorded before this table existed
    const history = await gap.habits.getByIdEntriesByEntryIdHistory({ path: { id: habit.id, entryId: "2026-10-12" } });
    expect(history.items).toMatchObject([{ revision: 1, kind: "CHECKBOX", value: "1", state: "RECORDED", current: true }]);
    const { revision } = await gap.habits.getById({ path: { id: habit.id } });
    await gap.habits.updateByIdEntriesByEntryId({ path: { id: habit.id, entryId: "2026-10-12" }, header: header(1), body: { habitRevision: revision, void: true } });
    const after = await gap.habits.getByIdEntriesByEntryIdHistory({ path: { id: habit.id, entryId: "2026-10-12" } });
    expect(after.items.map((e) => [e.revision, e.state])).toEqual([[2, "VOID"], [1, "RECORDED"]]);
  });

  it("water summary: only ML habits, [from, to) sums", async () => {
    const { repo, gap } = setup();
    const water = await repo.create({ title: "Water", icon: "water", target: { amount: 2000, unit: "ml" } });
    await repo.create({ title: "Read", target: { amount: 10, unit: "pages" } });
    await repo.logAmount(water.id, "2026-10-11", 500);
    await repo.logAmount(water.id, "2026-10-12", 2000);
    expect((await gap.habits.getById({ path: { id: water.id } }))).toMatchObject({ unit: "ML", purpose: "WATER" });
    const summary = await gap.habits.getWaterSummary({ query: { from: "2026-10-11", to: "2026-10-13", habitId: water.id } });
    expect(summary.totalML).toBe("2500");
    expect(summary.days).toEqual([{ localDate: "2026-10-11", totalML: "500" }, { localDate: "2026-10-12", totalML: "2000" }]);
    expect(summary.habits).toHaveLength(1);
  });
});

describe("habit statistics (Backend rules, `to` exclusive)", () => {
  it("counts streaks, skipped, missed, pending, rest and upcoming", async () => {
    const { repo, gap } = setup();
    const habit = await repo.create({ title: "Run", restWeekdays: [0] });
    // startDay is TODAY (2026-10-13); move it back so the range has history.
    await db.table("habits").update(habit.id, { startDay: "2026-10-05" });
    for (const day of ["2026-10-05", "2026-10-06", "2026-10-08", "2026-10-09"]) await repo.setDone(habit.id, day, true);
    await repo.setDayMark(habit.id, "2026-10-07", "skip");
    await repo.setDayMark(habit.id, "2026-10-10", "rest");
    const stats = await gap.statistics.getHabitsByIdStats({ path: { id: habit.id }, query: { from: "2026-10-04", to: "2026-10-15", asOfDate: TODAY } });
    const outcomes = Object.fromEntries(stats.days.map((d) => [d.localDate, d.outcome]));
    expect(outcomes).toMatchObject({
      "2026-10-04": "REST", // Sunday: rest weekday (and before start)
      "2026-10-05": "COMPLETED",
      "2026-10-07": "SKIPPED",
      "2026-10-10": "REST",
      "2026-10-11": "REST", // Sunday
      "2026-10-12": "MISSED",
      "2026-10-13": "PENDING",
      "2026-10-14": "UPCOMING",
    });
    expect(stats).toMatchObject({ completed: 4, skipped: 1, missed: 1, pending: 1, due: 7, longestStreak: 4, currentStreak: 0, completionRate: { numerator: 4, denominator: 6 } });
    // `to` is exclusive, like the Backend.
    expect(stats.days.at(-1)!.localDate).toBe("2026-10-14");
    expect((await gap.statistics.getHabitsByIdStats({ path: { id: habit.id }, query: { from: "2026-10-12", to: "2026-10-12" } })).days).toEqual([]);
  });

  it("an archived habit maps due days to ARCHIVED; a quantity habit completes at the target", () => {
    const habit = { id: "h", title: "x", pinned: false, doneDays: ["2026-10-05"], restWeekdays: [], startDay: "2026-10-05", archived: true, target: { amount: 2, unit: "l" }, amounts: { "2026-10-06": 1.5 } };
    const stats = habitStats(habit, "s", "Asia/Tehran", "2026-10-05", "2026-10-08", "2026-10-07");
    expect(stats.days.map((d) => d.outcome)).toEqual(["ARCHIVED", "ARCHIVED", "ARCHIVED"]);
    const live = habitStats({ ...habit, archived: false }, "s", "Asia/Tehran", "2026-10-05", "2026-10-08", "2026-10-07");
    expect(live.days.map((d) => [d.outcome, d.total])).toEqual([["COMPLETED", "2"], ["MISSED", "1.5"], ["PENDING", "0"]]);
  });
});
