import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoutineSchedule } from "@/data/personal-services";
import { APP_TIME_ZONE, setPlannerTimeZone } from "@/lib/dates/zone";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createHabitsSlots } from "./index";
import { makeRepoContext } from "../shared/context";

const TODAY = "2026-10-13"; // a Tuesday
let now = "2026-10-13T14:35:00+03:30";
let counter = 0;
let tick = 0;
let db: LocalDb;

const repos = () => createHabitsSlots(db, makeRepoContext({ today: () => TODAY, now: () => now, clock: () => 1_000 + ++tick }));
const daily = (startTime = "07:00", startDate = "2026-10-10"): RoutineSchedule => ({
  kind: "DAILY", startDate, endDate: null, weekdays: [], startTime, expectedMinutes: 20, reminder: false, timezone: "Asia/Tehran",
});

beforeEach(async () => {
  counter += 1;
  now = "2026-10-13T14:35:00+03:30";
  db = await openLocalDb(`acct-routines-${counter}`);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  setPlannerTimeZone(APP_TIME_ZONE);
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("routines", () => {
  it("creates over real habits, refuses unknown habits, and archives on remove", async () => {
    const r = repos();
    const read = await r.habits.create({ title: "Read" });
    const water = await r.habits.create({ title: "Water" });
    await expect(r.routines.create({ title: " ", habitIds: [] })).rejects.toMatchObject({ code: "invalid" });
    await expect(r.routines.create({ title: "Morning", habitIds: ["nope"] })).rejects.toMatchObject({ code: "not-found" });
    expect(await db.table("habitRoutines").count()).toBe(0);
    const routine = await r.routines.create({ title: " Morning ", habitIds: [read.id, water.id] });
    expect(routine).toMatchObject({ title: "Morning", revision: 1, habits: [{ id: read.id, title: "Read", archived: false }, { id: water.id, title: "Water", archived: false }] });
    const updated = await r.routines.update(routine, { habitIds: [water.id] });
    expect(updated).toMatchObject({ revision: 2, title: "Morning" });
    await r.habits.update(water.id, { title: "Water!" });
    await r.habits.setArchived(water.id, true);
    expect((await r.routines.list())[0]!.habits).toEqual([{ id: water.id, title: "Water!", archived: true }]);
    await r.routines.remove(updated);
    expect(await r.routines.list()).toEqual([]);
    const ops = (await listOutbox(db)).filter((op) => op.entityType === "routine");
    expect(ops.map((op) => [op.op, op.baseRev])).toEqual([["create", undefined], ["update", 1], ["update", 2]]);
    expect(ops[2]!.payload).toMatchObject({ archived: true });
  });

  it("setSchedule checks the revision and the same rules as the mock", async () => {
    const r = repos();
    const routine = await r.routines.create({ title: "Evening", habitIds: [] });
    await expect(r.routines.setSchedule(routine, { ...daily(), endDate: "2026-10-01" })).rejects.toMatchObject({ code: "invalid" });
    await expect(r.routines.setSchedule(routine, { ...daily(), kind: "WEEKDAYS", weekdays: [] })).rejects.toMatchObject({ code: "invalid" });
    const scheduled = await r.routines.setSchedule(routine, daily());
    expect(scheduled.revision).toBe(2);
    await expect(r.routines.setSchedule(routine, null)).rejects.toMatchObject({ code: "conflict" }); // stale revision
    expect(await r.routines.schedule(routine.id)).toMatchObject({ kind: "DAILY", startTime: "07:00" });
    expect((await r.routines.setSchedule(scheduled, null)).revision).toBe(3);
    expect(await r.routines.schedule(routine.id)).toBeNull();
  });

  it("lists due days; WEEKLY follows the start weekday; progress comes from the habit records", async () => {
    const r = repos();
    const read = await r.habits.create({ title: "Read" });
    const water = await r.habits.create({ title: "Water" });
    const routine = await r.routines.create({ title: "Morning", habitIds: [read.id, water.id] });
    await r.routines.setSchedule(routine, { ...daily(), kind: "WEEKLY", startDate: "2026-10-06" }); // Tuesday
    await r.habits.setDone(read.id, "2026-10-13", true);
    const days = await r.routines.occurrences(routine.id, "2026-10-05", "2026-10-20");
    expect(days.map((day) => day.date)).toEqual(["2026-10-06", "2026-10-13"]);
    expect(days[1]).toMatchObject({ state: "PENDING", linkedHabits: 2, completedHabits: 1, percent: 50, revision: 2, scheduledAt: "2026-10-13T07:00:00+03:30" });
    await expect(r.routines.occurrences(routine.id, "2026-01-01", "2027-06-01")).rejects.toMatchObject({ code: "invalid" });
  });

  it("executes START then COMPLETE with one op each; terminal and stale days conflict; future days refuse", async () => {
    const r = repos();
    const routine = await r.routines.setSchedule(await r.routines.create({ title: "Morning", habitIds: [] }), daily());
    const [today] = await r.routines.occurrences(routine.id, TODAY, "2026-10-14");
    const running = await r.routines.execute(today!, "START");
    expect(running).toMatchObject({ state: "RUNNING", revision: 3, startedAt: now });
    await expect(r.routines.execute(today!, "START")).rejects.toMatchObject({ code: "conflict" }); // stale occurrence
    await expect(r.routines.execute(running, "START")).rejects.toMatchObject({ code: "conflict" });
    const done = await r.routines.execute(running, "COMPLETE");
    expect(done).toMatchObject({ state: "COMPLETED", completedAt: now, startedAt: now });
    await expect(r.routines.execute(done, "SKIP")).rejects.toMatchObject({ code: "conflict" });
    const ops = (await listOutbox(db)).filter((op) => op.entityType === "routineDay");
    expect(ops.map((op) => [op.op, op.baseRev, op.entityId])).toEqual([
      ["create", undefined, `${routine.id}:${TODAY}`],
      ["update", 1, `${routine.id}:${TODAY}`],
    ]);
    expect((await r.routines.occurrences(routine.id, TODAY, "2026-10-14"))[0]).toMatchObject({ state: "COMPLETED" });
    const [tomorrow] = await r.routines.occurrences(routine.id, "2026-10-14", "2026-10-15");
    await expect(r.routines.execute(tomorrow!, "START")).rejects.toMatchObject({ code: "invalid" });
  });

  it("an outbox failure leaves the routine day and outbox unchanged", async () => {
    const r = repos();
    const routine = await r.routines.setSchedule(await r.routines.create({ title: "M", habitIds: [] }), daily());
    const [today] = await r.routines.occurrences(routine.id, TODAY, "2026-10-14");
    const before = await listOutbox(db);
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(r.routines.execute(today!, "START")).rejects.toThrow();
    spy.mockRestore();
    expect(await db.table("habitRoutineDays").count()).toBe(0);
    expect(await listOutbox(db)).toEqual(before);
  });

  it("marks a spring-forward gap day DST_GAP (no instant) and refuses to execute it", async () => {
    expect(setPlannerTimeZone("America/New_York")).toBe(true);
    now = "2026-03-09T12:00:00-04:00";
    const r = repos();
    const routine = await r.routines.setSchedule(await r.routines.create({ title: "Gap", habitIds: [] }), { ...daily("02:30", "2026-03-06"), timezone: "America/New_York" });
    const days = await r.routines.occurrences(routine.id, "2026-03-07", "2026-03-10");
    expect(days.map((day) => [day.date, day.state])).toEqual([["2026-03-07", "PENDING"], ["2026-03-08", "DST_GAP"], ["2026-03-09", "PENDING"]]);
    expect(days[1]!.scheduledAt).toBeNull();
    expect(days[2]!.scheduledAt).toBe("2026-03-09T02:30:00-04:00");
    await expect(r.routines.execute(days[1]!, "START")).rejects.toMatchObject({ code: "invalid" });
  });
});
