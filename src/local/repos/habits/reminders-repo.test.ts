import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Habit } from "@/data/domain";
import type { ReminderInput, ReminderSchedule } from "@/data/personal-services";
import { APP_TIME_ZONE, setPlannerTimeZone } from "@/lib/dates/zone";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createHabitsSlots } from "./index";
import { makeRepoContext } from "../shared/context";
import { createReminderDelivery } from "./reminder-delivery";
import { dueReminders, latestOccurrence, nextOccurrence, type DueInput } from "./reminder-schedule";

const TODAY = "2026-10-13";
let now = "2026-10-13T14:35:00+03:30";
let counter = 0;
let tick = 0;
let db: LocalDb;

const clock = () => 1_000 + ++tick;
const ctx = () => makeRepoContext({ today: () => TODAY, now: () => now, clock });
const repos = () => createHabitsSlots(db, ctx());
const input = (schedule: ReminderSchedule, extra: Partial<ReminderInput> = {}): ReminderInput => ({
  title: "Call Sara", body: null, taskId: null, schedule, channels: ["inApp"], urgent: false, ...extra,
});
const at = (value: string): ReminderSchedule => ({ kind: "at", at: value });
const NOWMS = () => Date.parse(now);

async function putTask(fields: Record<string, unknown>) {
  const row = { id: "t1", title: "Task", status: "open", scope: "personal", date: null, time: null, rev: 1, updatedAt: 1, done: 0, ...fields };
  await db.table("tasks").put(row);
  return row;
}

beforeEach(async () => {
  counter += 1;
  now = "2026-10-13T14:35:00+03:30";
  db = await openLocalDb(`acct-reminders-${counter}`);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  setPlannerTimeZone(APP_TIME_ZONE);
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("reminders repository", () => {
  it("creates with a computed nextAt and one create op; validates like the API repo", async () => {
    const r = repos().reminders;
    for (const bad of [
      input(at("2026-10-14T09:00:00+03:30"), { title: " " }),
      input(at("2026-10-14T09:00:00+03:30"), { channels: [] }),
      input(at("2026-10-14T09:00:00+03:30"), { channels: ["email"] }),
      input(at("not a time")),
      input({ kind: "local", day: "2026-13-01", time: "09:00", repeat: null }),
      input({ kind: "task", field: "due", offsetMinutes: 0, time: null }), // needs a task
    ]) {
      await expect(r.create(bad)).rejects.toMatchObject({ code: "invalid" });
    }
    await expect(r.create(input({ kind: "task", field: "due", offsetMinutes: 0, time: null }, { taskId: "ghost" }))).rejects.toMatchObject({ code: "not-found" });
    expect(await db.table("habitReminders").count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);

    const created = await r.create(input(at("2026-10-14T09:00:00+03:30"), { title: " Call Sara ", body: " hi " }));
    expect(created).toMatchObject({ title: "Call Sara", body: "hi", revision: 1, state: "active", nextAt: "2026-10-14T09:00:00+03:30", exhausted: false });
    const ops = await listOutbox(db);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entityType: "reminder", entityId: created.id, op: "create", payload: { id: created.id, title: "Call Sara" } });
    expect(ops[0]!.payload).not.toHaveProperty("armedAt");
    const past = await r.create(input(at("2026-10-12T09:00:00+03:30")));
    expect(past).toMatchObject({ nextAt: null, exhausted: true });
  });

  it("update / pause / remove need the current revision and write one op each (remove tombstones)", async () => {
    const r = repos().reminders;
    const created = await r.create(input({ kind: "local", day: TODAY, time: "18:00", repeat: null }));
    const renamed = await r.update(created, { title: "Call Ali", urgent: true });
    expect(renamed).toMatchObject({ revision: 2, title: "Call Ali", urgent: true });
    await expect(r.update(created, { title: "stale" })).rejects.toMatchObject({ code: "conflict" });
    const paused = await r.setPaused(renamed, true);
    expect(paused).toMatchObject({ state: "paused", nextAt: null, exhausted: false, revision: 3 });
    const resumed = await r.setPaused(paused, false);
    expect(resumed.nextAt).toBe("2026-10-13T18:00:00+03:30");
    await r.remove(resumed);
    expect(await r.list()).toEqual([]);
    await expect(r.remove(resumed)).rejects.toMatchObject({ code: "not-found" });
    expect(await db.table("tombstones").get(created.id)).toMatchObject({ entityType: "reminder", rev: 4 });
    expect((await listOutbox(db)).map((op) => [op.op, op.baseRev])).toEqual([["create", undefined], ["update", 1], ["update", 2], ["update", 3], ["delete", 4]]);
  });

  it("task reminders follow the task's current date, never write the tasks table, and refuse a missing task", async () => {
    const r = repos().reminders;
    await putTask({ date: "2026-10-20", time: "10:00" });
    const created = await r.create(input({ kind: "task", field: "scheduled", offsetMinutes: -30, time: "10:00" }, { taskId: "t1" }));
    expect(created.nextAt).toBe("2026-10-20T09:30:00+03:30");
    const before = await db.table("tasks").get("t1");
    expect((await r.list({ taskId: "t1" }))).toHaveLength(1);
    await putTask({ date: "2026-10-22", time: "10:00", rev: 2 }); // the tasks lane moves the task
    expect((await r.list())[0]!.nextAt).toBe("2026-10-22T09:30:00+03:30");
    await putTask({ date: "2026-10-22", status: "done", rev: 3 });
    expect((await r.list())[0]).toMatchObject({ nextAt: null, exhausted: true });
    await db.table("tasks").delete("t1");
    expect((await r.list())[0]).toMatchObject({ nextAt: null, exhausted: false });
    expect(before).toMatchObject({ rev: 1, date: "2026-10-20" });
    expect((await listOutbox(db)).every((op) => op.entityType === "reminder")).toBe(true);
    expect(await r.list({ taskId: "other" })).toEqual([]);
  });

  it("a failing write rolls the reminder, its fire marks and the outbox back", async () => {
    const r = repos().reminders;
    const created = await r.create(input({ kind: "local", day: TODAY, time: "18:00", repeat: null }));
    const before = await listOutbox(db);
    const spy = vi.spyOn(db.table("tombstones"), "put").mockRejectedValue(new Error("tombstone write failed"));
    await expect(r.remove(created)).rejects.toThrow(); // after the reminder row was already deleted
    spy.mockRestore();
    expect(await db.table("habitReminders").get(created.id)).toBeTruthy();
    expect(await listOutbox(db)).toEqual(before);
    const outbox = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(r.update(created, { title: "x" })).rejects.toThrow();
    outbox.mockRestore();
    expect((await db.table("habitReminders").get(created.id)).title).toBe("Call Sara");
  });

  it("records real in-app deliveries once shown (never fabricated)", async () => {
    const reminders = repos().reminders;
    const created = await reminders.create(input({ kind: "local", day: "2026-10-13", time: "18:00", repeat: null }));
    expect(await reminders.deliveries(created.id)).toEqual([]);
    now = "2026-10-13T18:01:00+03:30";
    const delivery = createReminderDelivery(db, ctx());
    const due = await delivery.check();
    expect(due.map((item) => [item.kind, item.id, item.late])).toEqual([["reminder", created.id, false]]);
    await delivery.acknowledge(due);
    expect(await delivery.check()).toEqual([]);
    expect(await reminders.deliveries(created.id)).toMatchObject([{ channel: "inApp", state: "delivered", attempts: 1 }]);
    expect(await listOutbox(db)).toHaveLength(1); // acknowledging is device-local: no outbox op
  });
});

describe("pure scheduling and dueReminders", () => {
  const daily = (day = "2026-10-01", time = "09:00"): ReminderSchedule => ({
    kind: "local", day, time, repeat: { frequency: "daily", interval: 1, weekdays: [], until: null, count: null },
  });
  const base = (over: Partial<DueInput> = {}): DueInput => ({ reminders: [], tasks: new Map(), habits: [], acked: new Map(), ...over });
  const reminder = (id: string, schedule: ReminderSchedule, over = {}) => ({
    id, title: id, body: null, urgent: false, taskId: null, state: "active" as const, schedule, armedAt: 0, ...over,
  });

  it("nextOccurrence / latestOccurrence for one-off and repeating rules, bounded by until / count", () => {
    const t = Date.parse("2026-10-13T14:35:00+03:30");
    expect(nextOccurrence({ schedule: daily(), task: null }, t)).toBe("2026-10-14T09:00:00+03:30");
    expect(latestOccurrence({ schedule: daily(), task: null }, t)).toBe("2026-10-13T09:00:00+03:30");
    const until: ReminderSchedule = { kind: "local", day: "2026-10-01", time: "09:00", repeat: { frequency: "daily", interval: 1, weekdays: [], until: "2026-10-13", count: null } };
    expect(nextOccurrence({ schedule: until, task: null }, t)).toBeNull();
    const count: ReminderSchedule = { kind: "local", day: "2026-10-01", time: "09:00", repeat: { frequency: "daily", interval: 1, weekdays: [], until: null, count: 3 } };
    expect(nextOccurrence({ schedule: count, task: null }, t)).toBeNull();
    expect(latestOccurrence({ schedule: count, task: null }, t)).toBe("2026-10-03T09:00:00+03:30");
    expect(latestOccurrence({ schedule: at("2026-10-14T09:00:00+03:30"), task: null }, t)).toBeNull();
  });

  it("keeps the wall time across a DST change (instants differ by 23 h, not 24)", () => {
    setPlannerTimeZone("America/New_York");
    const schedule = daily("2026-03-01", "09:00");
    const before = nextOccurrence({ schedule, task: null }, Date.parse("2026-03-07T20:00:00-05:00"));
    expect(before).toBe("2026-03-08T09:00:00-04:00");
    expect(Date.parse(before!) - Date.parse("2026-03-07T09:00:00-05:00")).toBe(23 * 3_600_000);
    // 02:30 on the gap day does not exist: the instant moves forward, the next day is normal again.
    const gap = daily("2026-03-01", "02:30");
    expect(nextOccurrence({ schedule: gap, task: null }, Date.parse("2026-03-08T00:10:00-05:00"))).toBe("2026-03-08T03:30:00-04:00");
    expect(nextOccurrence({ schedule: gap, task: null }, Date.parse("2026-03-08T04:00:00-04:00"))).toBe("2026-03-09T02:30:00-04:00");
  });

  it("a repeating reminder yields one catch-up item, not a burst; acked and armed instants are skipped", () => {
    const rule = daily("2026-10-01", "09:00");
    const nowText = "2026-10-13T14:35:00+03:30";
    const items = dueReminders(nowText, base({ reminders: [reminder("a", rule)] }));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ plannedAt: "2026-10-13T09:00:00+03:30", late: true });
    expect(dueReminders(nowText, base({ reminders: [reminder("a", rule)], acked: new Map([["a", items[0]!.plannedMs]]) }))).toEqual([]);
    expect(dueReminders(nowText, base({ reminders: [reminder("a", rule, { armedAt: Date.parse(nowText) })] }))).toEqual([]);
    expect(dueReminders(nowText, base({ reminders: [reminder("a", rule, { state: "paused" })] }))).toEqual([]);
  });

  it("a missed one-off stays due; a not-yet-planned one does not; task reminders need an open task", () => {
    const nowText = "2026-10-13T14:35:00+03:30";
    const old = reminder("old", at("2026-10-01T09:00:00+03:30"));
    const later = reminder("later", at("2026-10-14T09:00:00+03:30"));
    expect(dueReminders(nowText, base({ reminders: [old, later] })).map((item) => item.id)).toEqual(["old"]);
    const rule: ReminderSchedule = { kind: "task", field: "due", offsetMinutes: -60, time: null };
    const onTask = reminder("onTask", rule, { taskId: "t1" });
    const task = { date: null, time: null, deadline: "2026-10-13", status: "open" as const };
    expect(dueReminders(nowText, base({ reminders: [onTask], tasks: new Map([["t1", task]]) }))).toHaveLength(1);
    expect(dueReminders(nowText, base({ reminders: [onTask], tasks: new Map([["t1", { ...task, status: "done" as const }]]) }))).toEqual([]);
    expect(dueReminders(nowText, base({ reminders: [onTask] }))).toEqual([]);
    expect(NOWMS()).toBeGreaterThan(0);
  });

  it("habit reminders: today only, only if not done, never on rest / skipped days", () => {
    const habit: Habit = { id: "h1", title: "Water", pinned: false, doneDays: [], restWeekdays: [], startDay: "2026-10-01", reminder: { time: "08:00", ifNotDone: true } };
    const nowText = "2026-10-13T14:35:00+03:30";
    const due = (h: Habit, armedAt = 0) => dueReminders(nowText, base({ habits: [{ habit: h, armedAt }] }));
    expect(due(habit).map((item) => [item.kind, item.id])).toEqual([["habit", "h1"]]);
    expect(due({ ...habit, doneDays: ["2026-10-13"] })).toEqual([]);
    expect(due({ ...habit, doneDays: ["2026-10-13"], reminder: { time: "08:00", ifNotDone: false } })).toHaveLength(1);
    expect(due({ ...habit, restWeekdays: [2] })).toEqual([]); // Tuesday
    expect(due({ ...habit, skippedDays: ["2026-10-13"] })).toEqual([]);
    expect(due({ ...habit, reminder: { time: "20:00", ifNotDone: true } })).toEqual([]);
    expect(due(habit, Date.parse(nowText))).toEqual([]); // created after the planned time
  });
});

describe("habit reminders through the delivery service", () => {
  it("shows a habit reminder once per day and skips archived habits", async () => {
    const r = repos();
    const habit = await r.habits.create({ title: "Stretch", reminder: { time: "08:00", ifNotDone: true } });
    await r.habits.create({ title: "Hidden", reminder: { time: "08:00", ifNotDone: true } }).then((h) => r.habits.setArchived(h.id, true));
    const delivery = createReminderDelivery(db, ctx());
    // Armed at creation (clock ticks are tiny epoch values here), so the 08:00 instant of today is after it.
    const due = await delivery.check();
    expect(due.map((item) => item.id)).toEqual([habit.id]);
    await delivery.acknowledge(due);
    expect(await delivery.check()).toEqual([]);
    now = "2026-10-14T14:35:00+03:30";
    expect((await delivery.check()).map((item) => item.id)).toEqual([habit.id]);
  });
});

describe("a reminder's task", () => {
  it("can be changed to a Project task; one whose task was deleted is edited only by giving it another", async () => {
    const r = repos().reminders;
    expect(r.moveTask).toBe(true);
    await putTask({ deadline: "2026-10-20" });
    await putTask({ id: "p1", scope: "project", projectTaskId: "p1", deadline: "2026-10-22" });
    const made = await r.create(input({ kind: "task", field: "due", offsetMinutes: 0, time: null }, { taskId: "t1" }));

    const moved = await r.update(made, { taskId: "p1" });
    expect(moved.taskId).toBe("p1");

    await db.table("tasks").delete("p1");
    // The cloud refuses any change that still names a deleted task.
    await expect(r.update(moved, { title: "Still here" })).rejects.toMatchObject({ code: "not-found" });
    await expect(r.update(moved, { taskId: "nowhere" })).rejects.toMatchObject({ code: "not-found" });
    expect(await r.update(moved, { taskId: "t1", title: "Still here" })).toMatchObject({ taskId: "t1", title: "Still here" });
  });
});
