import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { Repositories } from "@/data/repositories";
import { setPlannerTimeZone } from "@/lib/dates/zone";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createLocalCalendarPersonalGap } from "../../routes/screens/calendar-personal-gap";
import { createLocalRepositories } from "../index";
import { makeRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { createLocalCalendarGap } from "./calendar-gap";
import { createLocalPlanningGap } from "./planning-gap";
import { blocksTable } from "./rows";

const TODAY = "2026-10-13";
const NEXT = "2026-10-14";
const NOW = "2026-10-13T14:35:00+03:30";
const TZ = "Asia/Tehran";

let counter = 0;
let profile: string;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let ids = 0;

const opts = () => ({ today: () => TODAY, now: () => NOW, clock: () => 1_000 + ids, newId: () => `id-${++ids}` });
const ctx = () => makeRepoContext(opts());
const gapOn = (target: LocalDb = db) => createLocalPlanningGap(target, ctx());
const calendarOn = () => createLocalCalendarGap(db, ctx());
const repos = (target: LocalDb = db, extra: object = {}): Repositories => createLocalRepositories(target, { ...opts(), ...extra });
const match = (revision: number) => ({ "If-Match": `"${revision}"` });
const timed = (day: string, start: string, end: string, timezone = TZ) => ({ kind: "TIMED" as const, timezone, localStart: `${day}T${start}`, localEnd: `${day}T${end}` });

beforeEach(async () => {
  counter += 1;
  ids = 0;
  profile = `acct-planning-${counter}`;
  db = await openLocalDb(profile);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  setPlannerTimeZone(TZ);
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

async function status(promise: Promise<unknown>): Promise<number | string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof ApiHttpError ? error.status : error instanceof Error ? error.name : "?";
  }
}

const outbox = async () => (await listOutbox(db)).map((o) => [o.entityType, o.op, o.entityId, o.baseRev] as const);
const snapshot = async () => ({ days: await db.table("planDays").toArray(), weeks: await db.table("planWeeks").toArray(), tasks: await db.table("tasks").toArray(), blocks: await db.table("planBlocks").toArray(), outbox: await listOutbox(db) });
const rawTask = async (id: string) => (await tasksTable(db).get(id))!;

async function newTask(title: string, extra: object = {}) {
  return repos().tasks.create({ title, ...extra });
}

/** A source day plan holding `taskIds` at their current revisions. */
async function planDay(date: string, taskIds: string[], minutes: number | null = 30) {
  const gap = gapOn();
  let plan = await gap.planning.createDaysByDate({ path: { date }, header: {}, body: {} } as never);
  for (const taskId of taskIds) {
    plan = await gap.planning.setDaysByDateItemsByTaskId({ path: { date, taskId }, header: match(plan.revision), body: { taskRevision: (await rawTask(taskId)).rev, plannedMinutes: minutes } });
  }
  return plan;
}

describe("day plans", () => {
  it("a day without a plan is 404; create makes an empty one (one create op); a second create is 409", async () => {
    expect(await status(gapOn().planning.getDaysByDate({ path: { date: TODAY } }))).toBe(404);
    const created = await gapOn().planning.createDaysByDate({ path: { date: TODAY }, body: {} } as never);
    expect(created).toMatchObject({ id: "id-1", revision: 1, localDate: TODAY, items: [], blockedItems: [] });
    expect(await outbox()).toEqual([["planDay", "create", TODAY, undefined]]);
    expect(await status(gapOn().planning.createDaysByDate({ path: { date: TODAY }, body: {} } as never))).toBe(409);
    expect((await gapOn().planning.getDaysByDate({ path: { date: TODAY } })).id).toBe("id-1");
    expect(await status(gapOn().planning.getDaysByDate({ path: { date: "2026-13-40" } }))).toBe(400);
  });

  it("selects a task at its revision (one update op), keeps manual order, and reports dispositions from the live task", async () => {
    const [a, b, c] = [await newTask("A"), await newTask("B"), await newTask("C")];
    const plan = await planDay(TODAY, [a.id, b.id, c.id]);
    expect(plan.items.map((item) => [item.taskId, item.position, item.disposition, item.selectedTaskRevision, item.plannedMinutes])).toEqual([[a.id, 0, "READY", 1, 30], [b.id, 1, "READY", 1, 30], [c.id, 2, "READY", 1, 30]]);
    expect((await outbox()).filter(([type]) => type === "planDay")).toHaveLength(4);
    // Reorder and re-position.
    const moved = await gapOn().planning.updateDaysByDate({ path: { date: TODAY }, header: match(plan.revision), body: { taskIds: [c.id, a.id, b.id] } });
    expect(moved.items.map((item) => item.taskId)).toEqual([c.id, a.id, b.id]);
    expect(await status(gapOn().planning.updateDaysByDate({ path: { date: TODAY }, header: match(moved.revision), body: { taskIds: [c.id, a.id] } }))).toBe(400);
    // The task changed after selection: STALE; done: COMPLETED; deleted: DELETED with no task.
    await repos().tasks.update(a.id, { title: "A2" });
    await repos().tasks.setDone(b.id, true);
    await repos().tasks.remove([c.id]);
    const live = await gapOn().planning.getDaysByDate({ path: { date: TODAY } });
    expect(Object.fromEntries(live.items.map((item) => [item.taskId, item.disposition]))).toEqual({ [a.id]: "STALE", [b.id]: "COMPLETED", [c.id]: "DELETED" });
    expect(live.items.find((item) => item.taskId === c.id)!.task).toBeNull();
    expect(live.items.find((item) => item.taskId === a.id)!.task).toMatchObject({ title: "A2", revision: 2, scheduledDate: null, status: "OPEN" });
  });

  it("refuses a stale day revision, a stale or unknown task and bad minutes (409 / 404 / 400) and writes nothing", async () => {
    const a = await newTask("A");
    const plan = await planDay(TODAY, []);
    const before = await snapshot();
    const put = (header: Record<string, string>, taskId: string, body: { taskRevision: number; plannedMinutes: number | null; position?: number }) => gapOn().planning.setDaysByDateItemsByTaskId({ path: { date: TODAY, taskId }, header: header as { "If-Match": string }, body });
    expect(await status(put(match(plan.revision + 1), a.id, { taskRevision: 1, plannedMinutes: 10 }))).toBe(409);
    expect(await status(put(match(plan.revision), a.id, { taskRevision: 2, plannedMinutes: 10 }))).toBe(409);
    expect(await status(put(match(plan.revision), "nope", { taskRevision: 1, plannedMinutes: 10 }))).toBe(404);
    expect(await status(put(match(plan.revision), a.id, { taskRevision: 1, plannedMinutes: 0 }))).toBe(400);
    expect(await status(put({}, a.id, { taskRevision: 1, plannedMinutes: 10 }))).toBe(400);
    expect(await status(gapOn().planning.removeDaysByDateItemsByTaskId({ path: { date: TODAY, taskId: a.id }, header: match(plan.revision), body: {} }))).toBe(404);
    expect(await snapshot()).toEqual(before);
    // Removing a planned task is one more update op.
    const set = await put(match(plan.revision), a.id, { taskRevision: 1, plannedMinutes: null });
    const removed = await gapOn().planning.removeDaysByDateItemsByTaskId({ path: { date: TODAY, taskId: a.id }, header: match(set.revision), body: {} });
    expect(removed.items).toEqual([]);
    expect((await outbox()).filter(([type, , , base]) => type === "planDay" && base !== undefined).map(([, , , base]) => base)).toEqual([1, 2]);
  });
});

describe("rollover", () => {
  it("preview of a day without a plan is 200 with no items (revision 0); preview lists dispositions", async () => {
    expect(await gapOn().rollover.createPlanningRolloverPreview({ body: { fromDate: TODAY, toDate: NEXT } })).toEqual({ fromDate: TODAY, toDate: NEXT, sourceRevision: 0, targetRevision: 0, settingsRevision: 1, items: [] });
    const [a, b, c, d] = [await newTask("A"), await newTask("B"), await newTask("C"), await newTask("D")];
    await planDay(TODAY, [a.id, b.id, c.id, d.id], 45);
    await planDay(NEXT, [d.id]);
    await repos().tasks.update(b.id, { title: "B2" });
    await repos().tasks.setDone(c.id, true);
    const preview = await gapOn().rollover.createPlanningRolloverPreview({ body: { fromDate: TODAY, toDate: NEXT } });
    expect(preview).toMatchObject({ sourceRevision: 5, targetRevision: 2, settingsRevision: 1 });
    expect(preview.items.map((item) => [item.taskId, item.disposition, item.taskRevision, item.plannedMinutes])).toEqual([[a.id, "READY", 1, 45], [b.id, "STALE", 2, 45], [c.id, "COMPLETED", 2, 45], [d.id, "ALREADY_SELECTED", 1, 45]]);
    expect(await status(gapOn().rollover.createPlanningRolloverPreview({ body: { fromDate: TODAY, toDate: TODAY } }))).toBe(400);
  });

  async function setup() {
    const [a, b] = [await newTask("A"), await newTask("B")];
    await planDay(TODAY, [a.id, b.id], 20);
    const preview = await gapOn().rollover.createPlanningRolloverPreview({ body: { fromDate: TODAY, toDate: NEXT } });
    const commit = (items: { taskId: string; taskRevision: number; itemRevision: number }[], over: Partial<{ sourceRevision: number; targetRevision: number; settingsRevision: number; mode: "COPY" | "MOVE" }> = {}) =>
      gapOn().rollover.createPlanningRolloverCommit({
        header: { "Idempotency-Key": "k" },
        body: { fromDate: TODAY, toDate: NEXT, sourceRevision: preview.sourceRevision, targetRevision: preview.targetRevision, settingsRevision: preview.settingsRevision, mode: "MOVE", items, ...over },
      });
    const all = preview.items.map((item) => ({ taskId: item.taskId, taskRevision: item.taskRevision!, itemRevision: item.itemRevision }));
    return { a, b, preview, commit, all };
  }

  it("MOVE: one transaction moves the selections (target created, source updated), tasks untouched, one op per plan", async () => {
    const { a, b, commit, all } = await setup();
    const opsBefore = (await outbox()).length;
    const done = await commit(all);
    expect(done).toMatchObject({ mode: "MOVE", succeeded: 2, skipped: 0, items: [{ taskId: a.id, outcome: "APPLIED", reason: null }, { taskId: b.id, outcome: "APPLIED", reason: null }] });
    expect(done.source.items).toEqual([]);
    expect(done.target!.items.map((item) => [item.taskId, item.selectedTaskRevision, item.plannedMinutes, item.disposition])).toEqual([[a.id, 1, 20, "READY"], [b.id, 1, 20, "READY"]]);
    expect((await outbox()).slice(opsBefore)).toEqual([["planDay", "create", NEXT, undefined], ["planDay", "update", TODAY, 3]]);
    // No task row was written: the revision the user confirmed is still valid for the schedule write.
    expect((await rawTask(a.id)).rev).toBe(1);
    expect((await outbox()).filter(([type]) => type === "task")).toHaveLength(2);
  });

  it("COPY keeps the source selection", async () => {
    const { commit, all } = await setup();
    const done = await commit(all, { mode: "COPY" });
    expect(done.source.items).toHaveLength(2);
    expect(done.target!.items).toHaveLength(2);
    expect((await db.table("planDays").get(TODAY)).rev).toBe(3);
  });

  it("a stale plan or settings revision is a 409 that writes nothing (no retry against the newer revision)", async () => {
    const { commit, all, preview } = await setup();
    const before = await snapshot();
    expect(await status(commit(all, { sourceRevision: preview.sourceRevision - 1 }))).toBe(409);
    expect(await status(commit(all, { targetRevision: 1 }))).toBe(409);
    expect(await status(commit(all, { settingsRevision: 2 }))).toBe(409);
    expect(await status(commit([...all, all[0]!]))).toBe(400);
    expect(await snapshot()).toEqual(before);
    // A working-hours save after the preview moves settingsRevision: the confirmed commit refuses.
    await calendarOn().planning.setWorkingHours({ header: match(1), body: { workingHours: null } });
    expect(await status(commit(all))).toBe(409);
  });

  it("a task or item edited after the preview is a per-item STALE outcome and only the rest moves", async () => {
    const { a, b, commit, all } = await setup();
    await repos().tasks.update(a.id, { title: "A edited" });
    const done = await commit(all);
    expect(done.items).toEqual([{ taskId: a.id, outcome: "STALE", reason: "STALE" }, { taskId: b.id, outcome: "APPLIED", reason: null }]);
    expect(done).toMatchObject({ succeeded: 1, skipped: 1 });
    expect(done.source.items.map((item) => item.taskId)).toEqual([a.id]);
    expect(done.target!.items.map((item) => item.taskId)).toEqual([b.id]);
  });

  it("skips completed, deleted and already selected tasks with their reason", async () => {
    const { a, b, commit, all } = await setup();
    await repos().tasks.setDone(a.id, true);
    await repos().tasks.remove([b.id]);
    const stalePreviewItems = all.map((item) => ({ ...item, taskRevision: item.taskRevision }));
    const done = await commit(stalePreviewItems);
    expect(done.items).toEqual([{ taskId: a.id, outcome: "SKIPPED", reason: "COMPLETED" }, { taskId: b.id, outcome: "SKIPPED", reason: "DELETED" }]);
    expect(done.target).toBeNull();
    expect(await db.table("planDays").get(NEXT)).toBeUndefined();
  });

  it("rolls back: an outbox failure, and a throw after the first plan row was written, leave plans and outbox unchanged", async () => {
    const { commit, all } = await setup();
    const before = await snapshot();
    vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    expect(await status(commit(all))).not.toBe("ok");
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await snapshot()).toEqual(before);

    // The target is added first; the source update then fails.
    const proto = Object.getPrototypeOf(db.table("planDays")) as { put: (...args: unknown[]) => Promise<unknown> };
    const original = proto.put;
    vi.spyOn(proto, "put").mockImplementation(function (this: { name: string }, ...args: unknown[]) {
      if (this.name === "planDays") return Promise.reject(new Error("plan write failed"));
      return original.apply(this, args);
    });
    expect(await status(commit(all))).not.toBe("ok");
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await snapshot()).toEqual(before);
  });

  it("two connections committing the same confirmed rollover: one applies, the other is 409", async () => {
    const { commit, all } = await setup();
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const second = () =>
      gapOn(db2 as unknown as LocalDb).rollover.createPlanningRolloverCommit({
        header: { "Idempotency-Key": "k" },
        body: { fromDate: TODAY, toDate: NEXT, sourceRevision: 3, targetRevision: 0, settingsRevision: 1, mode: "MOVE", items: all },
      });
    const results = await Promise.all([status(commit(all)), status(second())]);
    expect([...results].sort()).toEqual([409, "ok"].sort());
    expect((await db.table("planDays").get(NEXT)).items).toHaveLength(2);
    db2.close();
  });
});

describe("tasks.updateScheduleAtRevision (the exact-revision schedule write of a confirmed rollover)", () => {
  async function scheduled(title: string, day: string, time: string) {
    const task = await newTask(title, { date: day, time, durationMinutes: 60 });
    await repos().blocks.schedule(task.id, { day, start: time, durationMinutes: 60 });
    return task;
  }

  it("moves the task and its block in ONE transaction at the confirmed revision", async () => {
    const task = await scheduled("Review", TODAY, "09:00");
    const rev = (await rawTask(task.id)).rev;
    const opsBefore = (await outbox()).length;
    const moved = await repos().tasks.updateScheduleAtRevision!(task.id, { date: NEXT, time: "09:00" }, rev);
    expect(moved).toMatchObject({ date: NEXT, time: "09:00" });
    expect((await rawTask(task.id)).rev).toBe(rev + 1);
    expect((await blocksTable(db).toArray())[0]).toMatchObject({ start: "2026-10-14T09:00:00+03:30", end: "2026-10-14T10:00:00+03:30" });
    expect((await outbox()).slice(opsBefore).map(([type, op]) => `${type}:${op}`)).toEqual(["task:update", "block:update"]);
  });

  it("a stale revision is a conflict and writes nothing (never retried against the newer row)", async () => {
    const task = await scheduled("Review", TODAY, "09:00");
    const rev = (await rawTask(task.id)).rev;
    await repos().tasks.update(task.id, { title: "Edited elsewhere" });
    const before = await snapshot();
    await expect(repos().tasks.updateScheduleAtRevision!(task.id, { date: NEXT }, rev)).rejects.toMatchObject({ code: "conflict" });
    expect(await snapshot()).toEqual(before);
    await expect(repos().tasks.updateScheduleAtRevision!("nope", { date: NEXT }, 1)).rejects.toMatchObject({ code: "not-found" });
  });

  it("an unchanged schedule is a no-op (no write, no op)", async () => {
    const task = await scheduled("Review", TODAY, "09:00");
    const before = await snapshot();
    expect((await repos().tasks.updateScheduleAtRevision!(task.id, { date: TODAY, time: "09:00" }, (await rawTask(task.id)).rev)).date).toBe(TODAY);
    expect(await snapshot()).toEqual(before);
  });

  it("a task edited on another connection between planning and commit is a conflict, the other write survives", async () => {
    const task = await scheduled("Review", TODAY, "09:00");
    const rev = (await rawTask(task.id)).rev;
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = repos(db2 as unknown as LocalDb).tasks;
    let interleaved = false;
    const first = repos(db, {
      beforeCommit: async () => {
        if (interleaved) return;
        interleaved = true;
        await other.update(task.id, { title: "From tab 2" });
      },
    }).tasks;
    await expect(first.updateScheduleAtRevision!(task.id, { date: NEXT }, rev)).rejects.toMatchObject({ code: "conflict" });
    expect(await repos().tasks.get(task.id)).toMatchObject({ title: "From tab 2", date: TODAY });
    expect((await blocksTable(db).toArray())[0]).toMatchObject({ start: "2026-10-13T09:00:00+03:30" });
    db2.close();
  });

  it("DST: a task rolled onto the spring-forward day keeps its wall time; a time that does not exist there is refused and nothing moves", async () => {
    setPlannerTimeZone("Europe/Berlin");
    const ok = await scheduled("Nine", "2026-03-28", "09:00");
    const gap = await scheduled("Half past two", "2026-03-28", "02:30");
    expect((await blocksTable(db).toArray()).find((b) => b.taskId === ok.id)).toMatchObject({ start: "2026-03-28T09:00:00+01:00" });
    await repos().tasks.updateScheduleAtRevision!(ok.id, { date: "2026-03-29" }, (await rawTask(ok.id)).rev);
    expect((await blocksTable(db).toArray()).find((b) => b.taskId === ok.id)).toMatchObject({ start: "2026-03-29T09:00:00+02:00", end: "2026-03-29T10:00:00+02:00" });
    const before = await snapshot();
    await expect(repos().tasks.updateScheduleAtRevision!(gap.id, { date: "2026-03-29" }, (await rawTask(gap.id)).rev)).rejects.toMatchObject({ code: "invalid" });
    expect(await snapshot()).toEqual(before);
  });
});

describe("week plans and capacity", () => {
  // 2026-10-10 is a Saturday (the account's first day of week), 2026-10-13 the Tuesday after it.
  const WEEK = "2026-10-10";
  const interval = (start: string, end: string) => [{ start, end }];

  it("a week plan is 404 until created (400 for a day that is not the week start), then lists its seven days with selection counts", async () => {
    expect(await status(gapOn().planning.getWeeksByDate({ path: { date: WEEK } }))).toBe(404);
    expect(await status(gapOn().planning.getWeeksByDate({ path: { date: TODAY } }))).toBe(400);
    expect(await status(gapOn().planning.createWeeksByDate({ path: { date: TODAY }, body: {} } as never))).toBe(400);
    const a = await newTask("A");
    await planDay(TODAY, [a.id]);
    const created = await gapOn().planning.createWeeksByDate({ path: { date: WEEK }, body: {} } as never);
    expect(created).toMatchObject({ revision: 1, weekStartDate: WEEK, firstDayOfWeek: 6 });
    expect(created.days.map((d) => d.localDate)).toEqual(["2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"]);
    expect(created.days[3]).toMatchObject({ localDate: TODAY, revision: 2, selectionCount: 1, blockedCount: 0 });
    expect(created.days[0]).toMatchObject({ planId: null, revision: 0, timezone: null });
    expect((await outbox()).filter(([type]) => type === "planWeek")).toEqual([["planWeek", "create", WEEK, undefined]]);
    expect(await status(gapOn().planning.createWeeksByDate({ path: { date: WEEK }, body: {} } as never))).toBe(409);
    expect((await gapOn().planning.getWeeksByDate({ path: { date: WEEK } })).id).toBe(created.id);
  });

  it("capacity is UNKNOWN (null figures, busy still reported) without working hours", async () => {
    await calendarOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Dentist", schedule: timed(TODAY, "10:00", "11:00") } });
    const week = await gapOn().planning.getCapacitySchedule({ query: { weekStartDate: WEEK } });
    expect(week).toMatchObject({ state: "UNKNOWN", revision: 1, availableMinutes: null, reservedMinutes: null, remainingMinutes: null, overbookedMinutes: null, timezone: TZ });
    expect(week.days).toHaveLength(7);
    expect(week.days[3]).toMatchObject({ date: TODAY, state: "UNKNOWN", availableMinutes: null, busyMinutes: 60 });
    expect(await status(gapOn().planning.getCapacitySchedule({ query: { weekStartDate: TODAY } }))).toBe(400);
    expect(await status(gapOn().planning.getCapacitySchedule({ query: {} }))).toBe(400);
  });

  it("capacity unions blocks, clips them to the day and to working hours, and counts overbooking like the API", async () => {
    const day = (n: number) => (n === 2 ? interval("09:00", "17:00") : n === 3 ? interval("09:00", "10:00") : []);
    await calendarOn().planning.setWorkingHours({ header: match(1), body: { workingHours: { intervalsByWeekday: [0, 1, 2, 3, 4, 5, 6].map(day), exceptions: [] } } });
    const cal = calendarOn().calendar;
    // Tuesday: an event, an overlapping time block (counted once) and one partly after hours.
    await cal.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Standup", schedule: timed(TODAY, "10:00", "11:30") } });
    await cal.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title: "Focus", schedule: timed(TODAY, "11:00", "12:00") } });
    await cal.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title: "Late", schedule: timed(TODAY, "16:30", "18:00") } });
    // Wednesday: 09:00-10:00 available, 09:30-11:00 busy.
    await cal.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Overrun", schedule: timed(NEXT, "09:30", "11:00") } });
    // Not busy: all-day and canceled items.
    await cal.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Trip", schedule: { kind: "ALL_DAY", timezone: TZ, startDate: TODAY, endDate: NEXT } } });

    const tuesday = await gapOn().planning.getCapacitySchedule({ query: { date: TODAY } });
    expect(tuesday).toMatchObject({ state: "CONFIGURED", revision: 2, days: [{ date: TODAY, availableMinutes: 480, busyMinutes: 210, reservedMinutes: 150, remainingMinutes: 330, overbookedMinutes: 0 }] });
    const week = await gapOn().planning.getCapacitySchedule({ query: { weekStartDate: WEEK } });
    expect(week.days[4]).toMatchObject({ date: NEXT, availableMinutes: 60, busyMinutes: 90, reservedMinutes: 30, remainingMinutes: 30, overbookedMinutes: 30 });
    expect(week).toMatchObject({ state: "CONFIGURED", availableMinutes: 540, reservedMinutes: 180, remainingMinutes: 360, overbookedMinutes: 30 });
  });

  it("an interval end point inside a DST gap makes the day (and the week) DST_GAP, never an invented figure", async () => {
    setPlannerTimeZone("Europe/Berlin");
    const sunday = "2026-03-29";
    await calendarOn().planning.setWorkingHours({ header: match(1), body: { workingHours: { intervalsByWeekday: [0, 1, 2, 3, 4, 5, 6].map(() => interval("09:00", "17:00")), exceptions: [{ date: sunday, intervals: interval("02:30", "03:30") }] } } });
    const day = await gapOn().planning.getCapacitySchedule({ query: { date: sunday } });
    expect(day).toMatchObject({ state: "DST_GAP", availableMinutes: null, days: [{ date: sunday, state: "DST_GAP", availableMinutes: null, reservedMinutes: null }] });
    // The day after is fine, and the spring-forward day itself is 23 hours long.
    expect(await gapOn().planning.getCapacitySchedule({ query: { date: "2026-03-30" } })).toMatchObject({ state: "CONFIGURED", availableMinutes: 480 });
    await calendarOn().planning.setWorkingHours({ header: match(2), body: { workingHours: { intervalsByWeekday: [0, 1, 2, 3, 4, 5, 6].map(() => interval("00:00", "23:59")), exceptions: [] } } });
    expect((await gapOn().planning.getCapacitySchedule({ query: { date: sunday } })).availableMinutes).toBe(23 * 60 + 59 - 60);
  });
});

describe("task records (read-only over the tasks table, revision token = local rev)", () => {
  it("getById serves revision, schedule and status; unknown or deleted tasks are 404", async () => {
    const task = await newTask("Write", { date: TODAY, time: "09:30" });
    expect(await gapOn().taskRecords.getById({ path: { id: task.id } })).toMatchObject({ id: task.id, title: "Write", revision: 1, status: "OPEN", scheduledDate: TODAY, deletedAt: null, description: null });
    await repos().tasks.update(task.id, { description: "notes" });
    expect(await gapOn().taskRecords.getById({ path: { id: task.id } })).toMatchObject({ revision: 2, description: { content: "notes" } });
    await repos().tasks.setDone(task.id, true);
    expect(await gapOn().taskRecords.getById({ path: { id: task.id } })).toMatchObject({ revision: 3, status: "DONE" });
    await repos().tasks.remove([task.id]);
    expect(await status(gapOn().taskRecords.getById({ path: { id: task.id } }))).toBe(404);
  });

  it("getAll lists in creation order with filters and cursor paging (what the time-block task picker reads)", async () => {
    const [a, b, c] = [await newTask("A"), await newTask("B", { date: TODAY }), await newTask("C")];
    await repos().tasks.setDone(c.id, true);
    const gap = gapOn().taskRecords;
    expect((await gap.getAll({ query: {} })).items.map((t) => t.id)).toEqual([a.id, b.id, c.id]);
    expect((await gap.getAll({ query: { status: "OPEN" } })).items.map((t) => t.id)).toEqual([a.id, b.id]);
    expect((await gap.getAll({ query: { scheduledDate: TODAY } })).items.map((t) => t.id)).toEqual([b.id]);
    expect((await gap.getAll({ query: { deleted: "true" } })).items).toEqual([]);
    const first = await gap.getAll({ query: { limit: "2" } });
    expect(first.nextCursor).toBe("2");
    expect((await gap.getAll({ query: { limit: "2", cursor: first.nextCursor! } })).items.map((t) => t.id)).toEqual([c.id]);
  });
});

describe("the scoped personalGap", () => {
  it("serves the planning members next to working hours, and still refuses work tasks and day-item move honestly (no online screen calls the move or getCapacity endpoints)", async () => {
    const gap = createLocalCalendarPersonalGap(db, ctx());
    expect((await gap.planning.getWorkingHours({})).revision).toBe(1);
    expect(await status(gap.planning.getDaysByDate({ path: { date: TODAY } }))).toBe(404);
    expect((await gap.rollover.createPlanningRolloverPreview({ body: { fromDate: TODAY, toDate: NEXT } })).items).toEqual([]);
    expect((await gap.taskRecords.getAll({ query: {} })).items).toEqual([]);
    for (const call of [
      () => gap.work.getTasks({ query: {} }),
      () => gap.planning.createDaysByDateItemsByTaskIdMove({ path: { date: TODAY, taskId: "x" }, header: match(1), body: { targetDate: NEXT, targetRevision: 1, taskRevision: 1 } } as never),
    ]) {
      expect(await status(call())).toBe("LocalUnavailableError");
    }
  });
});
