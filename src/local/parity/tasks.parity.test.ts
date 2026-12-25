import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { listOutbox, openLocalDb, type LocalDb } from "../db";
import { createLocalRepositories } from "../repos/index";
import { loadFixture } from "./index";

/*
 * The REAL local tasks repository driven with the shared date-boundary vectors.
 * Plan and Finance repositories still refuse (stub slots), so they get no
 * parity test here yet.
 */

const NOW = "2026-10-13T14:35:00+03:30";
let counter = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const tasksOn = (today: string) => createLocalRepositories(db, { today: () => today, now: () => NOW }).tasks;

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-parity-tasks-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

const fx = loadFixture("date-boundaries");

describe("local tasks accept and reject the shared Gregorian vectors", () => {
  it.each(fx.gregorian.valid)("stores %s unchanged", async (day) => {
    const task = await tasksOn("2026-10-13").create({ title: "x", date: day });
    expect(task.date).toBe(day);
    expect((await db.tasks.get(task.id))?.date).toBe(day);
  });

  it.each(fx.gregorian.invalid)("rejects %s and writes nothing", async (day) => {
    await expect(tasksOn("2026-10-13").create({ title: "x", date: day })).rejects.toMatchObject({ name: RepositoryError.name, code: "invalid" });
    expect(await db.tasks.count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
  });

  it("rejects 24:00 and accepts 23:59 (HH:mm boundary)", async () => {
    const tasks = tasksOn("2026-10-13");
    await expect(tasks.create({ title: "x", date: "2026-10-13", time: "24:00" })).rejects.toMatchObject({ code: "invalid" });
    expect((await tasks.create({ title: "x", date: "2026-10-13", time: "23:59" })).time).toBe("23:59");
  });
});

describe("local task views follow day rollovers", () => {
  it.each(fx.gregorian.addDays.filter((c) => c.days === 1))("a task due $to is upcoming (not today) on $from", async (c) => {
    const tasks = tasksOn(c.from);
    await tasks.create({ title: "tomorrow", date: c.to });
    expect(await tasks.counts()).toMatchObject({ today: 0, upcoming: 1 });
    // The next local day the same task is today's.
    expect(await tasksOn(c.to).counts()).toMatchObject({ today: 1, upcoming: 0 });
  });

  it("a task dated in the past is overdue (in today) across a leap day", async () => {
    await tasksOn("2024-03-01").create({ title: "overdue", date: "2024-02-29" });
    expect(await tasksOn("2024-03-01").counts()).toMatchObject({ today: 1 });
  });
});
