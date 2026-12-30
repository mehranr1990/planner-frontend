import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createHabitsSlots } from "./index";
import { makeRepoContext } from "../shared/context";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let tick = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const options = () => ({ today: () => TODAY, now: () => NOW, clock: () => 1_000 + ++tick });
const repos = (target: LocalDb = db) => createHabitsSlots(target, makeRepoContext(options()));
const habits = (target: LocalDb = db) => repos(target).habits;

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-habits-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("habits (ported from the mock repository tests)", () => {
  it("creates (starting today), validates and updates without touching other habits", async () => {
    const h = habits();
    await expect(h.create({ title: " " })).rejects.toMatchObject({ code: "invalid" });
    await expect(h.create({ title: "Stretch", restWeekdays: [0, 1, 2, 3, 4, 5, 6] })).rejects.toMatchObject({ code: "invalid" });
    await expect(h.create({ title: "Stretch", reminder: { time: "25:00", ifNotDone: true } })).rejects.toMatchObject({ code: "invalid" });
    expect(await db.table("habits").count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
    const created = await h.create({
      title: " Stretch ",
      icon: "default",
      restWeekdays: [5, 5],
      target: { amount: 10, unit: "min" },
      preferredTime: "07:30",
      reminder: { time: "07:30", ifNotDone: true },
    });
    const other = await h.create({ title: "Read" });
    expect(created).toMatchObject({ title: "Stretch", startDay: TODAY, restWeekdays: [5], doneDays: [], pinned: false });
    expect(created).not.toHaveProperty("rev");
    expect(created).not.toHaveProperty("rank");
    const updated = await h.update(created.id, { title: "Stretch more", target: null, reminder: null });
    expect(updated).toMatchObject({ title: "Stretch more", target: null, reminder: null, preferredTime: "07:30" });
    await expect(h.update(created.id, { title: "" })).rejects.toMatchObject({ code: "invalid" });
    expect((await h.list()).map((habit) => habit.title)).toEqual(["Stretch more", "Read"]); // user order
    expect((await h.list()).find((habit) => habit.id === other.id)).toEqual(other);
    await expect(h.update("nope", { title: "x" })).rejects.toMatchObject({ code: "not-found" });
  });

  it("archives out of the list and restores (Undo)", async () => {
    const h = habits();
    const read = await h.create({ title: "Read" });
    await h.setArchived(read.id, true);
    expect((await h.list()).map((habit) => habit.id)).not.toContain(read.id);
    const restored = await h.setArchived(read.id, false);
    expect(restored).toMatchObject({ archived: false });
    expect((await h.list()).map((habit) => habit.id)).toContain(read.id);
    expect((await listOutbox(db)).map((op) => [op.op, op.baseRev])).toEqual([["create", undefined], ["update", 1], ["update", 2]]);
  });

  it("keeps a day in one state: skip / rest / done, and the full logged target is done", async () => {
    const h = habits();
    const read = await h.create({ title: "Read", target: { amount: 20, unit: "pages" } });
    const day = TODAY;
    let habit = await h.setDayMark(read.id, day, "skip");
    expect(habit.skippedDays).toContain(day);
    habit = await h.setDayMark(read.id, day, "rest");
    expect(habit.skippedDays).not.toContain(day);
    expect(habit.restDays).toContain(day);
    habit = await h.setDone(read.id, day, true);
    expect(habit.restDays).not.toContain(day);
    expect(habit.doneDays).toContain(day);
    habit = await h.logAmount(read.id, day, 12);
    expect(habit.amounts?.[day]).toBe(12);
    expect(habit.doneDays).not.toContain(day);
    habit = await h.logAmount(read.id, day, 20);
    expect(habit.doneDays).toContain(day);
    habit = await h.setDone(read.id, day, false);
    expect(habit.amounts?.[day]).toBeUndefined();
    const plain = await h.create({ title: "Meditate" });
    await expect(h.logAmount(plain.id, day, 3)).rejects.toMatchObject({ code: "invalid" });
    await expect(h.logAmount(read.id, day, -1)).rejects.toMatchObject({ code: "invalid" });
    await expect(h.setDayMark(read.id, "nope", "skip")).rejects.toMatchObject({ code: "invalid" });
    await expect(h.setDone("missing", day, true)).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("habits outbox and atomicity", () => {
  it("writes exactly one op per change with the habit DTO and baseRev, and nothing for a no-op", async () => {
    const h = habits();
    const habit = await h.create({ title: "Water" });
    await h.setDone(habit.id, TODAY, true);
    await h.setDone(habit.id, TODAY, true); // same result: no rev bump
    const ops = await listOutbox(db);
    expect(ops.map((op) => [op.entityType, op.entityId, op.op, op.baseRev])).toEqual([
      ["habit", habit.id, "create", undefined],
      ["habit", habit.id, "update", 1],
    ]);
    expect(ops[1]!.payload).toMatchObject({ id: habit.id, doneDays: [TODAY] });
    expect(ops[1]!.payload).not.toHaveProperty("rev");
    expect(await db.table("habits").get(habit.id)).toMatchObject({ rev: 2 });
  });

  it("an outbox failure rolls the habit row back", async () => {
    const h = habits();
    const habit = await h.create({ title: "Water" });
    const before = await db.table("habits").get(habit.id);
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(h.setDone(habit.id, TODAY, true)).rejects.toThrow();
    await expect(h.create({ title: "Second" })).rejects.toThrow();
    spy.mockRestore();
    expect(await db.table("habits").get(habit.id)).toEqual(before);
    expect(await db.table("habits").count()).toBe(1);
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("two connections marking different days of one habit both land, with consecutive baseRevs", async () => {
    const habit = await habits().create({ title: "Race" });
    const db2 = new Dexie(dbNameFor(`acct-habits-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const other = habits(db2 as unknown as LocalDb);
    await Promise.all([habits().setDone(habit.id, "2026-10-10", true), other.setDone(habit.id, "2026-10-11", true)]);
    const row = await db.table("habits").get(habit.id);
    expect(row.rev).toBe(3);
    expect([...row.doneDays].sort()).toEqual(["2026-10-10", "2026-10-11"]);
    expect((await listOutbox(db)).map((op) => op.baseRev)).toEqual([undefined, 1, 2]);
    db2.close();
  });

  it("two connections creating at once never share a rank", async () => {
    const db2 = new Dexie(dbNameFor(`acct-habits-${counter}`));
    applyMigrations(db2);
    await db2.open();
    await Promise.all([habits().create({ title: "A" }), habits(db2 as unknown as LocalDb).create({ title: "B" })]);
    const ranks = (await db.table("habits").toArray()).map((row) => row.rank).sort();
    expect(ranks).toEqual([0, 1]);
    db2.close();
  });
});

describe("a change of type or unit keeps what logged days meant (Sync off)", () => {
  it("checkbox to an amount with a blank unit and back; a cleared day takes the current measure", async () => {
    const h = habits();
    const habit = await h.create({ title: "Read" });
    await h.setDone(habit.id, TODAY, true);
    const amount = await h.update(habit.id, { target: { amount: 20, unit: "" } });
    expect(amount.pastTargets).toEqual({ [TODAY]: null });
    const day = "2026-10-12";
    await h.logAmount(habit.id, day, 7);
    const back = await h.update(habit.id, { target: null });
    expect(back.pastTargets).toMatchObject({ [TODAY]: null, [day]: { amount: 20, unit: "" } });
    expect(back.amounts).toEqual({ [day]: 7 });
    const cleared = await h.setDone(habit.id, day, false);
    expect(cleared.pastTargets).toEqual({ [TODAY]: null });
  });
});
