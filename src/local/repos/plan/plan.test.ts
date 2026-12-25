import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimeBlock } from "@/data/domain";
import { RepositoryError, type Repositories } from "@/data/repositories";
import { setPlannerTimeZone } from "@/lib/dates/zone";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../db";
import { createLocalRepositories } from "../index";
import { makeRepoContext } from "../shared/context";
import type { TaskChange } from "../shared/coupling";
import type { TaskRow } from "../shared/task-rows";
import { createBlocksCoupling, createLocalCalendarBlocks } from "./index";
import { blockTombstones, blocksTable, prioritiesTable } from "./rows";

const TODAY = "2026-10-13";
const TOMORROW = "2026-10-14";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let profile: string;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let ids = 0;

const opts = () => ({ today: () => TODAY, now: () => NOW, clock: () => 1_000 + ids, newId: () => `id-${++ids}` });
function repos(target: LocalDb = db): Repositories {
  return createLocalRepositories(target, opts());
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  profile = `acct-plan-${counter}`;
  db = await openLocalDb(profile);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  setPlannerTimeZone("Asia/Tehran");
  // Local repositories must never touch the network.
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

const outboxOps = async () => (await listOutbox(db)).map((o) => [o.entityType, o.op, o.entityId, o.baseRev] as const);

async function snapshotState() {
  return {
    blocks: await db.table("planBlocks").toArray(),
    tombstones: await db.table("planTombstones").toArray(),
    tasks: await db.table("tasks").toArray(),
    outbox: await listOutbox(db),
  };
}

async function task(input: { title?: string; date?: string; time?: string; durationMinutes?: number } = {}) {
  return repos().tasks.create({ title: input.title ?? "Review", date: input.date ?? TODAY, ...input });
}

describe("blocks.schedule", () => {
  it("creates a task block, syncs the task and writes one block create + one task update", async () => {
    const t = await task({ title: "Review October expenses", durationMinutes: 30 });
    const before = (await listOutbox(db)).length;
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "18:30" });
    expect(block).toMatchObject({
      title: "Review October expenses",
      kind: "task",
      taskId: t.id,
      start: "2026-10-13T18:30:00+03:30",
      end: "2026-10-13T19:00:00+03:30",
    });
    expect(block).not.toHaveProperty("rev");
    expect(await repos().tasks.get(t.id)).toMatchObject({ date: TODAY, time: "18:30", durationMinutes: 30 });
    const added = (await listOutbox(db)).slice(before);
    expect(added.map((o) => [o.entityType, o.op])).toEqual([["block", "create"], ["task", "update"]]);
    expect(added[0]).toMatchObject({ entityId: block.id, payload: block });
    expect(added[1]).toMatchObject({ entityId: t.id, baseRev: 1 });
    expect(await db.table("planBlocks").get(block.id)).toMatchObject({ rev: 1 });
    expect((await repos().blocks.listForDay(TODAY)).map((b) => b.id)).toEqual([block.id]);
  });

  it("falls back to 30 minutes and moves an existing block across days instead of duplicating it", async () => {
    const t = await task();
    const first = await repos().blocks.schedule(t.id, { day: TODAY, start: "18:30" });
    expect(first.end).toBe("2026-10-13T19:00:00+03:30");
    const second = await repos().blocks.schedule(t.id, { day: TOMORROW, start: "09:00", durationMinutes: 45 });
    expect(second.id).toBe(first.id);
    expect(await blocksTable(db).count()).toBe(1);
    expect((await repos().blocks.listForDay(TODAY)).map((b) => b.id)).toEqual([]);
    expect((await repos().blocks.listForDay(TOMORROW)).map((b) => b.id)).toEqual([first.id]);
    expect(await repos().tasks.get(t.id)).toMatchObject({ date: TOMORROW, time: "09:00", durationMinutes: 45 });
    expect(await db.table("planBlocks").get(first.id)).toMatchObject({ rev: 2 });
    expect((await outboxOps()).filter(([type]) => type === "block").map(([, op, , baseRev]) => [op, baseRev])).toEqual([["create", undefined], ["update", 1]]);
  });

  it("rejects unknown tasks and bad placements and leaves rows and outbox untouched", async () => {
    const t = await task({ durationMinutes: 60 });
    const before = await snapshotState();
    for (const [id, placement, code] of [
      ["nope", { day: TODAY, start: "10:00" }, "not-found"],
      [t.id, { day: TODAY, start: "23:30" }, "invalid"],
      [t.id, { day: TODAY, start: "25:00" }, "invalid"],
      [t.id, { day: TODAY, start: "10:00", durationMinutes: 0 }, "invalid"],
      [t.id, { day: "2026-13-40", start: "10:00" }, "invalid"],
    ] as const) {
      const error = await repos().blocks.schedule(id, placement).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RepositoryError);
      expect((error as RepositoryError).code).toBe(code);
    }
    expect(await snapshotState()).toEqual(before);
  });

  it("a block can end exactly at midnight and stays on its own day", async () => {
    const t = await task();
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "23:00", durationMinutes: 60 });
    expect(block.end).toBe("2026-10-14T00:00:00+03:30");
    expect((await repos().blocks.listForDay(TOMORROW)).map((b) => b.id)).toEqual([]);
    expect((await repos().blocks.listForDay(TODAY)).map((b) => b.id)).toEqual([block.id]);
  });

  it("a done task gets a done block", async () => {
    const t = await task();
    await repos().tasks.setDone(t.id, true);
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "10:00" });
    expect(block.done).toBe(true);
  });
});

describe("blocks.move / unschedule / setDone", () => {
  it("move shifts and resizes a task block and syncs its task; an event keeps its length", async () => {
    const t = await task({ durationMinutes: 120 });
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "14:00" });
    const moved = await repos().blocks.move(block.id, { day: TODAY, start: "18:30", durationMinutes: 90 });
    expect(moved).toMatchObject({ start: "2026-10-13T18:30:00+03:30", end: "2026-10-13T20:00:00+03:30" });
    expect(await repos().tasks.get(t.id)).toMatchObject({ time: "18:30", durationMinutes: 90 });

    const event = await createLocalCalendarBlocks(db, makeRepoContext(opts())).create({ title: "Call", day: TODAY, start: "10:00", durationMinutes: 30 });
    const call = await repos().blocks.move(event.id, { day: TOMORROW, start: "10:00" });
    expect(call).toMatchObject({ start: "2026-10-14T10:00:00+03:30", end: "2026-10-14T10:30:00+03:30" });
    expect(call.calendarSchedule).toMatchObject({ kind: "TIMED", localStart: "2026-10-14T10:00", localEnd: "2026-10-14T10:30" });
    const error = await repos().blocks.move("nope", { day: TODAY, start: "10:00" }).catch((e: unknown) => e);
    expect((error as RepositoryError).code).toBe("not-found");
  });

  it("refuses to move one occurrence of a recurring event (series editor)", async () => {
    await blocksTable(db).put({ id: "rec", title: "Standup", start: "2026-10-13T09:00:00+03:30", end: "2026-10-13T09:15:00+03:30", scope: "personal", kind: "event", recurrenceKey: "rk", rev: 1, updatedAt: 1 });
    const error = await repos().blocks.move("rec", { day: TODAY, start: "10:00" }).catch((e: unknown) => e);
    expect((error as RepositoryError).code).toBe("unsupported");
    expect((await blocksTable(db).get("rec"))?.start).toBe("2026-10-13T09:00:00+03:30");
  });

  it("unschedule removes a task block (tombstone + delete op) and keeps the task's date; other kinds are forbidden", async () => {
    const t = await task();
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "14:00" });
    const before = (await listOutbox(db)).length;
    await repos().blocks.unschedule(block.id);
    expect(await blocksTable(db).get(block.id)).toBeUndefined();
    expect(await blockTombstones(db).get(block.id)).toMatchObject({ rev: 1, entityType: "block" });
    expect(await repos().tasks.get(t.id)).toMatchObject({ date: TODAY, time: null });
    const added = (await listOutbox(db)).slice(before);
    expect(added.map((o) => [o.entityType, o.op, o.baseRev])).toEqual([["block", "delete", 1], ["task", "update", 2]]);
    expect(added[0]!.payload).toEqual({ id: block.id });

    const event = await createLocalCalendarBlocks(db, makeRepoContext(opts())).create({ title: "Lunch", kind: "break", day: TODAY, start: "13:00", durationMinutes: 45 });
    const error = await repos().blocks.unschedule(event.id).catch((e: unknown) => e);
    expect((error as RepositoryError).code).toBe("forbidden");
  });

  it("setDone cascades to the task with the planner clock, and undoing clears it; events just flip", async () => {
    const t = await task();
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "14:00" });
    expect((await repos().blocks.setDone(block.id, true)).done).toBe(true);
    expect(await repos().tasks.get(t.id)).toMatchObject({ status: "done", completedAt: NOW });
    await repos().blocks.setDone(block.id, false);
    const reopened = await repos().tasks.get(t.id);
    expect(reopened?.status).toBe("open");
    expect(reopened?.completedAt).toBeUndefined();
    const event = await createLocalCalendarBlocks(db, makeRepoContext(opts())).create({ title: "Call", day: TODAY, start: "10:00", durationMinutes: 30 });
    expect((await repos().blocks.setDone(event.id, true)).done).toBe(true);
  });
});

describe("snapshot / restore (Reschedule undo)", () => {
  it("puts tasks and blocks back exactly: created blocks removed, removed ones return with a continued rev", async () => {
    const a = await task({ title: "A", durationMinutes: 60 });
    const b = await task({ title: "B" });
    const blockA = await repos().blocks.schedule(a.id, { day: TODAY, start: "09:00" });
    const snapshot = await repos().blocks.snapshot({ taskIds: [a.id, b.id], blockIds: ["ghost"] });
    expect(snapshot.blocks.map((x) => x.id)).toEqual([blockA.id]);
    expect(snapshot.blockIds).toEqual(["ghost"]);

    // Changes since: A unscheduled, B scheduled.
    await repos().blocks.unschedule(blockA.id);
    const blockB = await repos().blocks.schedule(b.id, { day: TOMORROW, start: "11:00" });
    const before = (await listOutbox(db)).length;
    await repos().blocks.restore(snapshot);

    expect(await repos().tasks.get(a.id)).toMatchObject({ date: TODAY, time: "09:00", durationMinutes: 60 });
    expect(await repos().tasks.get(b.id)).toMatchObject({ date: TODAY, time: null, durationMinutes: null });
    expect(await blocksTable(db).get(blockB.id)).toBeUndefined();
    expect(await db.table("planBlocks").get(blockA.id)).toMatchObject({ rev: 2 }); // tombstone rev 1 + 1
    expect(await blockTombstones(db).get(blockA.id)).toBeUndefined();
    expect(await blockTombstones(db).get(blockB.id)).toMatchObject({ rev: 1 });
    // One op per changed entity, no delete+create churn.
    const added = (await listOutbox(db)).slice(before);
    expect(added.map((o) => [o.entityType, o.op, o.entityId]).sort()).toEqual(
      [["block", "create", blockA.id], ["block", "delete", blockB.id], ["task", "update", a.id], ["task", "update", b.id]].sort(),
    );
  });

  it("a second restore changes nothing; a block of a task deleted since stays gone", async () => {
    const a = await task({ title: "A" });
    const block = await repos().blocks.schedule(a.id, { day: TODAY, start: "09:00" });
    const snapshot = await repos().blocks.snapshot({ taskIds: [a.id] });
    await repos().blocks.restore(snapshot);
    const settled = (await listOutbox(db)).length;
    await repos().blocks.restore(snapshot);
    expect((await listOutbox(db)).length).toBe(settled);

    // Delete the task and its block through the coupling, then restore the schedule snapshot.
    await removeTaskWithCoupling(a.id);
    await repos().blocks.restore(snapshot);
    expect(await blocksTable(db).get(block.id)).toBeUndefined();
  });
});

describe("all-day and calendar blocks", () => {
  it("listForDay hides all-day items, listCalendarForDay shows them on exactly their days", async () => {
    const cal = createLocalCalendarBlocks(db, makeRepoContext(opts()));
    const holiday = await cal.create({ title: "Trip", allDay: true, day: TODAY, endDay: TOMORROW });
    const timed = await cal.create({ title: "Dentist", day: TODAY, start: "09:00", durationMinutes: 60 });
    expect(holiday).toMatchObject({ allDay: true, calendarSchedule: { kind: "ALL_DAY", startDate: TODAY, endDate: "2026-10-15" } });
    expect((await repos().blocks.listForDay(TODAY)).map((b) => b.id)).toEqual([timed.id]);
    const calendar = repos().blocks.listCalendarForDay!;
    expect((await calendar(TODAY)).map((b) => b.id).sort()).toEqual([holiday.id, timed.id].sort());
    expect((await calendar(TOMORROW)).map((b) => b.id)).toEqual([holiday.id]);
    expect(await calendar("2026-10-15")).toEqual([]);
    expect(await calendar("2026-10-12")).toEqual([]);
  });

  it("a block spanning midnight is on both days; same-start ties sort by id", async () => {
    const put = (id: string, start: string, end: string) =>
      blocksTable(db).put({ id, title: id, start, end, scope: "personal", kind: "event", rev: 1, updatedAt: 1 });
    await put("late", "2026-10-13T19:30:00Z", "2026-10-13T20:30:00Z"); // 23:00-24:00 Tehran
    await put("span", "2026-10-13T23:30:00+03:30", "2026-10-14T00:30:00+03:30");
    await put("b", "2026-10-13T09:00:00+03:30", "2026-10-13T10:00:00+03:30");
    await put("a", "2026-10-13T09:00:00+03:30", "2026-10-13T10:00:00+03:30");
    expect((await repos().blocks.listForDay(TODAY)).map((b) => b.id)).toEqual(["a", "b", "late", "span"]);
    expect((await repos().blocks.listForDay(TOMORROW)).map((b) => b.id)).toEqual(["span"]);
  });

  it("validates new calendar items and removes them with a tombstone", async () => {
    const cal = createLocalCalendarBlocks(db, makeRepoContext(opts()));
    for (const input of [
      { title: " ", day: TODAY, start: "10:00", durationMinutes: 30 },
      { title: "x", day: "nope", start: "10:00", durationMinutes: 30 },
      { title: "x", allDay: true as const, day: TOMORROW, endDay: TODAY },
      { title: "x", day: TODAY, start: "23:30", durationMinutes: 60 },
    ]) {
      expect(((await cal.create(input).catch((e: unknown) => e)) as RepositoryError).code).toBe("invalid");
    }
    expect(await blocksTable(db).count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
    const event = await cal.create({ title: "x", day: TODAY, start: "10:00", durationMinutes: 30 });
    await cal.remove(event.id);
    expect(await blockTombstones(db).get(event.id)).toMatchObject({ rev: 1 });
    expect((await outboxOps()).map(([, op]) => op)).toEqual(["create", "delete"]);
  });
});

describe("DST and the planner zone", () => {
  it("refuses a wall-clock time that does not exist (spring forward) and a length ending in the gap", async () => {
    setPlannerTimeZone("Europe/Berlin");
    const t = await task({ date: "2026-03-29" });
    for (const placement of [
      { day: "2026-03-29", start: "02:30" },
      { day: "2026-03-29", start: "01:30", durationMinutes: 60 },
    ]) {
      const error = await repos().blocks.schedule(t.id, placement).catch((e: unknown) => e);
      expect((error as RepositoryError).code).toBe("invalid");
    }
    expect(await blocksTable(db).count()).toBe(0);
    const ok = await repos().blocks.schedule(t.id, { day: "2026-03-29", start: "03:30", durationMinutes: 60 });
    expect(ok).toMatchObject({ start: "2026-03-29T03:30:00+02:00", end: "2026-03-29T04:30:00+02:00" });
  });

  it("keeps wall-clock length across the fall-back day and lists the block on its own day only", async () => {
    setPlannerTimeZone("Europe/Berlin");
    const t = await task({ date: "2026-10-25" });
    const block = await repos().blocks.schedule(t.id, { day: "2026-10-25", start: "01:00", durationMinutes: 120 });
    expect(block).toMatchObject({ start: "2026-10-25T01:00:00+02:00", end: "2026-10-25T03:00:00+01:00" }); // 3 real hours
    // Moving without a length keeps 120 wall minutes (the elapsed 180 would grow the block).
    const moved = await repos().blocks.move(block.id, { day: "2026-10-26", start: "01:00" });
    expect(moved).toMatchObject({ start: "2026-10-26T01:00:00+01:00", end: "2026-10-26T03:00:00+01:00" });
    expect(await repos().tasks.get(t.id)).toMatchObject({ date: "2026-10-26", time: "01:00", durationMinutes: 120 });
    expect((await repos().blocks.listForDay("2026-10-25")).map((b) => b.id)).toEqual([]);
  });

  it("an ambiguous fall-back time (02:30 happens twice) is accepted and round-trips", async () => {
    setPlannerTimeZone("Europe/Berlin");
    const t = await task({ date: "2026-10-25" });
    const block = await repos().blocks.schedule(t.id, { day: "2026-10-25", start: "02:30", durationMinutes: 30 });
    expect(block.start.startsWith("2026-10-25T02:30:00")).toBe(true);
    expect(await repos().tasks.get(t.id)).toMatchObject({ time: "02:30" });
  });
});

describe("rollback and races", () => {
  it("a failing task write rolls the block write back (rows and outbox)", async () => {
    const t = await task();
    const before = await snapshotState();
    // Blocks are written first; the task write then throws.
    const proto = Object.getPrototypeOf(db.table("tasks")) as { put: (...args: unknown[]) => Promise<unknown> };
    const original = proto.put;
    vi.spyOn(proto, "put").mockImplementation(function (this: { name: string }, ...args: unknown[]) {
      if (this.name === "tasks") return Promise.reject(new Error("task write failed"));
      return original.apply(this, args);
    });
    await expect(repos().blocks.schedule(t.id, { day: TODAY, start: "10:00" })).rejects.toBeTruthy();
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await snapshotState()).toEqual(before);
  });

  it("an outbox failure leaves rows and outbox unchanged", async () => {
    const t = await task();
    const before = await snapshotState();
    vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(repos().blocks.schedule(t.id, { day: TODAY, start: "10:00" })).rejects.toBeTruthy();
    await expect(repos().plan.setPriorities(TODAY, [{ kind: "task", id: t.id }])).rejects.toBeTruthy();
    await expect(repos().workingHours.update(() => weekdays())).rejects.toBeTruthy();
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await snapshotState()).toEqual(before);
    expect(await prioritiesTable(db).count()).toBe(0);
  });

  it("two connections scheduling the same task at once leave exactly one block with a clean rev history", async () => {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = repos(db2 as unknown as LocalDb);
    const t = await task({ durationMinutes: 30 });
    await Promise.all([
      repos().blocks.schedule(t.id, { day: TODAY, start: "10:00" }),
      other.blocks.schedule(t.id, { day: TOMORROW, start: "11:00" }),
    ]);
    const blocks = await blocksTable(db).toArray();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.rev).toBe(2);
    const taskRow = await db.table("tasks").get(t.id);
    // The task ends up where its single block is.
    expect(taskRow.date).toBe(blocks[0]!.start.slice(0, 10));
    expect((await outboxOps()).filter(([type]) => type === "block").map(([, op]) => op)).toEqual(["create", "update"]);
    db2.close();
  });

  it("restore racing a delete across two connections continues the block rev from the tombstone", async () => {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = repos(db2 as unknown as LocalDb);
    const t = await task();
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "10:00" });
    const snapshot = await repos().blocks.snapshot({ taskIds: [t.id] });
    await other.blocks.unschedule(block.id); // tombstone rev 1
    await repos().blocks.restore(snapshot); // back: rev 2
    await other.blocks.unschedule(block.id); // tombstone rev 2
    await repos().blocks.restore(snapshot); // back: rev 3
    expect(await db.table("planBlocks").get(block.id)).toMatchObject({ rev: 3 });
    db2.close();
  });
});

function weekdays() {
  return { intervalsByWeekday: Array.from({ length: 7 }, () => [{ start: "09:00", end: "17:00" }]), exceptions: [] };
}

/** What the Tasks repository does for a delete: remove the rows, then call the composed coupling in the same transaction. */
async function removeTaskWithCoupling(taskId: string, snapshot?: { blocks: TimeBlock[] }) {
  const coupling = createBlocksCoupling(makeRepoContext(opts()))!;
  const row = (await db.table("tasks").get(taskId)) as TaskRow;
  await writeAtomic(db, [db.tasks, db.tombstones, ...(coupling.tableNames.map((n) => db.table(n)))], async (_tx, emit) => {
    await db.tasks.delete(taskId);
    await db.tombstones.put({ id: taskId, entityType: "task", updatedAt: 1, rev: row.rev });
    await coupling.afterTaskWrite!({ db, changes: [{ before: row, after: null }], now: 5_000, emit, ...(snapshot ? { snapshot: snapshot as never } : {}) });
  });
}

describe("block follow (createBlocksCoupling)", () => {
  const apply = async (changes: TaskChange[], extra: { snapshot?: never } = {}) => {
    const coupling = createBlocksCoupling(makeRepoContext(opts()))!;
    await writeAtomic(
      db,
      [db.tasks, ...coupling.tableNames.map((n) => db.table(n))],
      async (_tx, emit) => {
        for (const change of changes) if (change.after) await db.tasks.put(change.after as never);
        await coupling.afterTaskWrite!({ db, changes, now: 9_000, emit, ...extra });
      },
    );
  };
  const rowOf = async (id: string) => (await db.table("tasks").get(id)) as TaskRow;
  const scheduled = async (input: { durationMinutes?: number } = {}) => {
    const t = await task({ durationMinutes: input.durationMinutes ?? 60 });
    const block = await repos().blocks.schedule(t.id, { day: TODAY, start: "14:00" });
    return { t, block };
  };
  const change = async (id: string, patch: Partial<TaskRow>): Promise<TaskChange> => {
    const before = await rowOf(id);
    return { before, after: { ...before, ...patch, rev: before.rev + 1 } };
  };

  it("declares the tables it joins and lists the blocks of tasks", async () => {
    const coupling = createBlocksCoupling(makeRepoContext(opts()))!;
    expect(coupling.tableNames).toEqual(["planBlocks", "planTombstones"]);
    const { t, block } = await scheduled();
    expect(await coupling.blocksOfTasks!(db, [t.id, "other"])).toEqual([block]);
  });

  it("a new day moves the block to that day at the same time; a new time and length move and resize it", async () => {
    const { t, block } = await scheduled();
    await apply([await change(t.id, { date: TOMORROW })]);
    expect(await db.table("planBlocks").get(block.id)).toMatchObject({ start: "2026-10-14T14:00:00+03:30", end: "2026-10-14T15:00:00+03:30", rev: 2 });
    await apply([await change(t.id, { time: "15:00", durationMinutes: 30 })]);
    expect(await db.table("planBlocks").get(block.id)).toMatchObject({ start: "2026-10-14T15:00:00+03:30", end: "2026-10-14T15:30:00+03:30", rev: 3 });
    const last = (await listOutbox(db)).at(-1)!;
    expect([last.entityType, last.op, last.baseRev]).toEqual(["block", "update", 2]);
  });

  it("no time or no date removes the block; a time on a task without a block stays task-only", async () => {
    const { t, block } = await scheduled();
    await apply([await change(t.id, { time: null })]);
    expect(await blocksTable(db).get(block.id)).toBeUndefined();
    expect(await blockTombstones(db).get(block.id)).toMatchObject({ rev: 1 });
    const free = await task();
    const before = await snapshotState();
    await apply([await change(free.id, { time: "18:30" })]);
    expect((await snapshotState()).blocks).toEqual(before.blocks);
  });

  it("title, scope and done follow; nothing is written when the block already matches", async () => {
    const { t, block } = await scheduled();
    await apply([await change(t.id, { title: "Renamed", scope: "team", status: "done" })]);
    expect(await db.table("planBlocks").get(block.id)).toMatchObject({ title: "Renamed", scope: "team", done: true });
    const before = (await listOutbox(db)).length;
    await apply([await change(t.id, { priority: "high" })]);
    expect((await listOutbox(db)).length).toBe(before);
  });

  it("rejects a length that would run past midnight and rolls the task write back with it", async () => {
    const { t } = await scheduled();
    const before = await snapshotState();
    const bad = await change(t.id, { time: "23:30" });
    // writeAtomic wraps a thrown error as a LocalStorageError whose cause is the RepositoryError.
    await expect(apply([bad])).rejects.toMatchObject({ cause: { code: "invalid" } });
    expect(await snapshotState()).toEqual(before);
  });

  it("deleting a task removes its blocks (tombstone + delete op); restore puts the snapshot's blocks back with the next rev", async () => {
    const { t, block } = await scheduled();
    const kept = (await repos().blocks.snapshot({ taskIds: [t.id] })).blocks;
    const row = await rowOf(t.id);
    await removeTaskWithCoupling(t.id);
    expect(await blocksTable(db).get(block.id)).toBeUndefined();
    const last = (await listOutbox(db)).at(-1)!;
    expect([last.entityType, last.op, last.baseRev, last.entityId]).toEqual(["block", "delete", 1, block.id]);
    // Restore: the task row returns and the coupling re-inserts the block.
    const coupling = createBlocksCoupling(makeRepoContext(opts()))!;
    await writeAtomic(db, [db.tasks, ...coupling.tableNames.map((n) => db.table(n))], async (_tx, emit) => {
      await db.tasks.put(row as never);
      await coupling.afterTaskWrite!({ db, changes: [{ before: null, after: row }], now: 9_000, emit, snapshot: { tasks: [row], blocks: kept, positions: [0] } });
    });
    expect(await db.table("planBlocks").get(block.id)).toMatchObject({ rev: 2, title: block.title });
    expect(await blockTombstones(db).get(block.id)).toBeUndefined();
    const created = (await listOutbox(db)).at(-1)!;
    expect([created.op, created.entityType]).toEqual(["create", "block"]);
  });

  it("a plain create (no snapshot) writes no block", async () => {
    const free = await task({ date: TODAY, time: "09:00" });
    expect(await blocksTable(db).count()).toBe(0);
    await apply([{ before: null, after: await rowOf(free.id) }]);
    expect(await blocksTable(db).count()).toBe(0);
  });
});

describe("plan.priorities", () => {
  it("resolves ranks against current tasks and blocks, skips dangling refs and follows moves", async () => {
    const a = await task({ title: "A", durationMinutes: 60 });
    const b = await task({ title: "B" });
    const block = await repos().blocks.schedule(a.id, { day: TODAY, start: "14:00" });
    const saved = await repos().plan.setPriorities(TODAY, [
      { kind: "task", id: b.id },
      { kind: "block", id: block.id },
    ]);
    expect(saved).toEqual([
      { rank: 1, kind: "task", id: b.id, title: "B", scope: "personal", time: null, durationMinutes: null, energy: null },
      { rank: 2, kind: "block", id: block.id, title: "A", scope: "personal", time: "14:00", durationMinutes: 60, energy: null },
    ]);
    await repos().blocks.move(block.id, { day: TODAY, start: "13:00" });
    expect((await repos().plan.priorities(TODAY))[1]?.time).toBe("13:00");
    expect(await repos().plan.priorities(TOMORROW)).toEqual([]);
    // A deleted target drops out and the remaining rank closes up; the ref survives for an Undo.
    const { restore } = await repos().tasks.remove([b.id]);
    expect((await repos().plan.priorities(TODAY)).map((p) => [p.rank, p.id])).toEqual([[1, block.id]]);
    await repos().tasks.restore(restore);
    expect((await repos().plan.priorities(TODAY)).map((p) => p.id)).toEqual([b.id, block.id]);
  });

  it("validates (max 3, no duplicates, targets exist) and writes nothing on error", async () => {
    const t = await task();
    const before = await snapshotState();
    const four = Array.from({ length: 4 }, (_, i) => ({ kind: "task" as const, id: `t${i}` }));
    const dup = [{ kind: "task" as const, id: t.id }, { kind: "task" as const, id: t.id }];
    for (const [refs, code] of [
      [four, "invalid"],
      [dup, "invalid"],
      [[{ kind: "task" as const, id: "nope" }], "not-found"],
      [[{ kind: "block" as const, id: "nope" }], "not-found"],
    ] as const) {
      expect(((await repos().plan.setPriorities(TODAY, refs).catch((e: unknown) => e)) as RepositoryError).code).toBe(code);
    }
    expect(await snapshotState()).toEqual(before);
  });

  it("writes one dayPriorities op per change (create, then update with baseRev) and none for a no-op or empty first set", async () => {
    const a = await task({ title: "A" });
    const b = await task({ title: "B" });
    const before = (await listOutbox(db)).length;
    await repos().plan.setPriorities(TODAY, []);
    expect((await listOutbox(db)).length).toBe(before);
    await repos().plan.setPriorities(TODAY, [{ kind: "task", id: a.id }]);
    await repos().plan.setPriorities(TODAY, [{ kind: "task", id: a.id }]);
    await repos().plan.setPriorities(TODAY, [{ kind: "task", id: b.id }, { kind: "task", id: a.id }]); // manual re-rank
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((o) => [o.entityType, o.entityId, o.op, o.baseRev])).toEqual([
      ["dayPriorities", TODAY, "create", undefined],
      ["dayPriorities", TODAY, "update", 1],
    ]);
    expect(ops[1]!.payload).toEqual({ day: TODAY, refs: [{ kind: "task", id: b.id }, { kind: "task", id: a.id }] });
    expect(await repos().plan.setPriorities(TODAY, [])).toEqual([]);
  });

  it("delegates focus to the Focus lane and never invents a summary", async () => {
    const { createPlanSlots } = await import("./index");
    const alone = createPlanSlots(db, makeRepoContext(opts()), {});
    for (const call of [() => alone.plan.focusToday(TODAY), () => alone.plan.recordFocusSessions(TODAY, { count: 1, cycle: 1 })]) {
      expect(((await call().catch((e: unknown) => e)) as Error).name).toBe("LocalUnavailableError");
    }
    const focus = { focusToday: vi.fn().mockResolvedValue({ sessionsCompleted: 2, cycle: 1 }), recordFocusSessions: vi.fn().mockResolvedValue({ sessionsCompleted: 3, cycle: 2 }) };
    const slots = createPlanSlots(db, makeRepoContext(opts()), { focus });
    expect(await slots.plan.focusToday(TODAY)).toEqual({ sessionsCompleted: 2, cycle: 1 });
    expect(await slots.plan.recordFocusSessions(TODAY, { count: 1, cycle: 2 })).toEqual({ sessionsCompleted: 3, cycle: 2 });
    expect(slots.plan.focusRecovery).toBeUndefined();
  });
});

describe("workingHours", () => {
  it("starts unconfigured with the planner zone, saves with revision + 1 and one op, and capacity is UNKNOWN until configured", async () => {
    const { workingHours } = repos();
    expect(await workingHours.get()).toEqual({ workingHours: null, revision: 1, timezone: "Asia/Tehran", firstDayOfWeek: 6 });
    const saved = await workingHours.update((current) => {
      expect(current).toBeNull();
      return weekdays();
    });
    expect(saved).toMatchObject({ revision: 2, workingHours: weekdays() });
    // Read-modify-write: apply sees the latest hours; exceptions survive an unrelated edit.
    const again = await workingHours.update((current) => ({ ...current!, exceptions: [{ date: TODAY, intervals: [] }] }));
    expect(again.revision).toBe(3);
    expect(again.workingHours?.intervalsByWeekday[0]).toEqual([{ start: "09:00", end: "17:00" }]);
    expect((await outboxOps()).map(([, op, , baseRev]) => [op, baseRev])).toEqual([["create", undefined], ["update", 2]]);
    expect(await workingHours.update(() => null)).toMatchObject({ workingHours: null, revision: 4 });
    expect(await workingHours.capacity({ date: TODAY })).toMatchObject({ state: "UNKNOWN", availableMinutes: null, remainingMinutes: null, days: [{ date: TODAY, state: "UNKNOWN", busyMinutes: 0 }] });
  });

  it("capacity is the API's arithmetic over the hours and the profile's blocks (the figures My Day and the week view read)", async () => {
    const { workingHours, blocks, tasks } = repos();
    await workingHours.update(() => weekdays());
    const task = await tasks.create({ title: "Report", date: TODAY });
    await blocks.schedule(task.id, { day: TODAY, start: "10:00", durationMinutes: 60 });
    expect(await workingHours.capacity({ date: TODAY })).toMatchObject({ state: "CONFIGURED", availableMinutes: 480, reservedMinutes: 60, remainingMinutes: 420, overbookedMinutes: 0, days: [{ date: TODAY, busyMinutes: 60 }] });
    // A week must start on the account's week start (Saturday here); a bad day is invalid.
    await expect(workingHours.capacity({ weekStartDate: TODAY })).rejects.toMatchObject({ code: "invalid" });
    await expect(workingHours.capacity({ date: "nope" })).rejects.toMatchObject({ code: "invalid" });
    const week = await workingHours.capacity({ weekStartDate: "2026-10-10" });
    expect(week?.days).toHaveLength(7);
    expect(week?.state).toBe("CONFIGURED");
  });

  it("zone follows the planner zone and bad hours are rejected without a write", async () => {
    setPlannerTimeZone("Europe/Berlin");
    expect((await repos().workingHours.get()).timezone).toBe("Europe/Berlin");
    const before = await snapshotState();
    const bad = [
      { ...weekdays(), intervalsByWeekday: [] },
      { ...weekdays(), intervalsByWeekday: Array.from({ length: 7 }, () => [{ start: "17:00", end: "09:00" }]) },
      { ...weekdays(), intervalsByWeekday: Array.from({ length: 7 }, () => [{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }]) },
      { ...weekdays(), exceptions: [{ date: "x", intervals: [] }] },
    ];
    for (const hours of bad) {
      expect(((await repos().workingHours.update(() => hours).catch((e: unknown) => e)) as RepositoryError).code).toBe("invalid");
    }
    expect(await snapshotState()).toEqual(before);
    expect(await db.table("planWorkingHours").count()).toBe(0);
  });

  it("two connections updating at once serialize: both edits apply on top of each other", async () => {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = repos(db2 as unknown as LocalDb);
    await repos().workingHours.update(() => weekdays());
    await Promise.all([
      repos().workingHours.update((c) => ({ ...c!, exceptions: [...c!.exceptions, { date: "2026-10-20", intervals: [] }] })),
      other.workingHours.update((c) => ({ ...c!, exceptions: [...c!.exceptions, { date: "2026-10-21", intervals: [] }] })),
    ]);
    const final = await repos().workingHours.get();
    expect(final.revision).toBe(4);
    expect(final.workingHours?.exceptions.map((e) => e.date).sort()).toEqual(["2026-10-20", "2026-10-21"]);
    db2.close();
  });
});
