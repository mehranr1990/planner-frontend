import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import Dexie from "dexie";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../db";
import { createLocalRepositories } from "./index";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function repos(extra: { clock?: () => number; beforeCommit?: () => Promise<void> } = {}) {
  return createLocalRepositories(db, { today: () => TODAY, now: () => NOW, ...extra }).tasks;
}

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-tasks-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  // Local repositories must never touch the network.
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("create", () => {
  it("stores a task with a uuid id, rev 1 and exactly one create op", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "  Write report  ", date: TODAY, time: "09:30", priority: "high" });
    expect(task.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(task).toMatchObject({ title: "Write report", scope: "personal", status: "open", date: TODAY, time: "09:30", createdAt: NOW, order: 0 });
    expect(task).not.toHaveProperty("rev");
    expect(await db.tasks.get(task.id)).toMatchObject({ rev: 1, done: 0 });
    const outbox = await listOutbox(db);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ entityType: "task", entityId: task.id, op: "create", status: "pending", payload: task });
    expect(outbox[0]!.baseRev).toBeUndefined();
  });

  it("rejects invalid input like the mock and writes nothing", async () => {
    const tasks = repos();
    for (const input of [
      { title: "   " },
      { title: "x", date: "2026-13-40" },
      { title: "x", time: "09:00" },
      { title: "x", date: TODAY, time: "25:00" },
      { title: "x", durationMinutes: 0 },
    ]) {
      const error = await rejection(tasks.create(input));
      expect(error).toBeInstanceOf(RepositoryError);
      expect((error as RepositoryError).code).toBe("invalid");
    }
    expect(await db.tasks.count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
  });

  it("refuses linking a goal that does not exist (goals are real locally since P14-C)", async () => {
    const error = await rejection(repos().create({ title: "x", goalId: "g1" }));
    expect(error).toMatchObject({ name: "RepositoryError", code: "not-found" });
    expect(await db.tasks.count()).toBe(0);
  });

  it("orders new tasks after the last manual order", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a" });
    const b = await tasks.create({ title: "b" });
    expect([a.order, b.order]).toEqual([0, 1]);
  });
});

describe("read", () => {
  it("get/list/counts/listAreas/listUnscheduled follow the mock semantics", async () => {
    const tasks = repos();
    const area = { id: "area-1", name: "Home" };
    const a = await tasks.create({ title: "Dated", date: TODAY, time: "10:00", priority: "low", area });
    const b = await tasks.create({ title: "Overdue", date: "2026-10-10", priority: "urgent" });
    const c = await tasks.create({ title: "Undated" });
    const d = await tasks.create({ title: "Next week", date: "2026-10-15" });
    await tasks.setDone(c.id, true);

    expect(await tasks.get("nope")).toBeNull();
    expect((await tasks.get(a.id))?.category).toBeNull();
    expect((await tasks.list({ view: "today" })).map((t) => t.title)).toEqual(["Overdue", "Dated"]);
    expect((await tasks.list({ view: "completed" })).map((t) => t.title)).toEqual(["Undated"]);
    expect((await tasks.list()).map((t) => t.title)).toEqual(["Overdue", "Dated", "Next week", "Undated"]);
    expect(await tasks.counts()).toEqual({ today: 2, upcoming: 1, all: 4, completed: 1 });
    expect(await tasks.listAreas()).toEqual([area]);
    expect((await tasks.listUnscheduled({ day: TODAY, range: "overdue" })).map((t) => t.id)).toEqual([b.id]);
    expect((await tasks.listUnscheduled({ day: TODAY, range: "today" })).map((t) => t.id)).toEqual([b.id]);
    expect((await tasks.listUnscheduled({ day: TODAY, range: "week" })).map((t) => t.id)).toEqual([d.id]);
  });

  it("returns copies: mutating a result never changes the store", async () => {
    const tasks = repos();
    const created = await tasks.create({ title: "x" });
    created.title = "mutated";
    expect((await tasks.get(created.id))?.title).toBe("x");
  });
});

describe("update / setDone / addNote", () => {
  it("update bumps rev and writes one update op with baseRev", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "a", date: TODAY, time: "08:00", labels: ["x"] });
    const updated = await tasks.update(task.id, { title: " b ", time: null, labels: [], deadline: "2026-10-20", description: " d " });
    expect(updated).toMatchObject({ title: "b", time: null, deadline: "2026-10-20", description: "d" });
    expect(updated.labels).toBeUndefined();
    expect(await db.tasks.get(task.id)).toMatchObject({ rev: 2 });
    const outbox = await listOutbox(db);
    expect(outbox.map((o) => [o.op, o.entityId, o.baseRev])).toEqual([
      ["create", task.id, undefined],
      ["update", task.id, 1],
    ]);
    expect(outbox[1]!.payload).toEqual(updated);
  });

  it("clearing the date clears the time; a time needs a date", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "a", date: TODAY, time: "08:00" });
    expect(await tasks.update(task.id, { date: null })).toMatchObject({ date: null, time: null });
    const error = await rejection(tasks.update(task.id, { time: "09:00" }));
    expect((error as RepositoryError).code).toBe("invalid");
  });

  it("rejects not-found and invalid without changing anything", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "a" });
    expect(((await rejection(tasks.update("missing", { title: "b" }))) as RepositoryError).code).toBe("not-found");
    expect(((await rejection(tasks.update(task.id, { title: " " }))) as RepositoryError).code).toBe("invalid");
    expect((await tasks.get(task.id))?.title).toBe("a");
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("setDone stamps completedAt from the planner clock and reopens", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "a" });
    const done = await tasks.setDone(task.id, true);
    expect(done).toMatchObject({ status: "done", completedAt: NOW });
    expect(await db.tasks.get(task.id)).toMatchObject({ done: 1, rev: 2 });
    const reopened = await tasks.setDone(task.id, false);
    expect(reopened.status).toBe("open");
    expect(reopened.completedAt).toBeUndefined();
    expect(await db.tasks.get(task.id)).toMatchObject({ done: 0, rev: 3 });
    expect(((await rejection(tasks.setDone("missing", true))) as RepositoryError).code).toBe("not-found");
  });

  it("addNote trims, appends and rejects an empty body", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "a" });
    const noted = await tasks.addNote(task.id, "  first ");
    expect(noted.notes).toMatchObject([{ body: "first", createdAt: NOW }]);
    expect(((await rejection(tasks.addNote(task.id, "  "))) as RepositoryError).code).toBe("invalid");
    expect(((await rejection(tasks.addNote("missing", "x"))) as RepositoryError).code).toBe("not-found");
    expect(await listOutbox(db)).toHaveLength(2);
  });
});

describe("reorder", () => {
  it("reuses the same order values when all are distinct, one op per moved task", async () => {
    const tasks = repos();
    const [a, b, c] = [await tasks.create({ title: "a" }), await tasks.create({ title: "b" }), await tasks.create({ title: "c" })] as const;
    await tasks.reorder({ ids: [c.id, a.id] }); // a:0 c:2 -> c:0 a:2, b untouched
    expect((await tasks.get(c.id))?.order).toBe(0);
    expect((await tasks.get(a.id))?.order).toBe(2);
    expect((await tasks.get(b.id))?.order).toBe(1);
    const ops = (await listOutbox(db)).filter((o) => o.op === "update");
    expect(ops.map((o) => o.entityId).sort()).toEqual([a.id, c.id].sort());
  });

  it("rejects unknown and duplicate ids and changes nothing", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a" });
    expect(((await rejection(tasks.reorder({ ids: [a.id, "missing"] }))) as RepositoryError).code).toBe("not-found");
    expect(((await rejection(tasks.reorder({ ids: [a.id, a.id] }))) as RepositoryError).code).toBe("invalid");
    expect(await listOutbox(db)).toHaveLength(1);
  });
});

describe("remove / restore", () => {
  it("remove writes a tombstone and one delete op per task; restore brings them back", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a" });
    const b = await tasks.create({ title: "b" });
    const { restore } = await tasks.remove([a.id, b.id]);
    expect(restore.tasks.map((t) => t.id).sort()).toEqual([a.id, b.id].sort());
    expect(restore.blocks).toEqual([]);
    expect(await db.tasks.count()).toBe(0);
    expect((await db.tombstones.toArray()).map((t) => [t.id, t.rev]).sort()).toEqual([[a.id, 1], [b.id, 1]].sort());
    const deletes = (await listOutbox(db)).filter((o) => o.op === "delete");
    expect(deletes.map((o) => [o.entityId, o.baseRev, o.payload]).sort()).toEqual(
      [[a.id, 1, { id: a.id }], [b.id, 1, { id: b.id }]].sort(),
    );

    await tasks.restore(restore);
    expect(await db.tombstones.count()).toBe(0);
    expect((await tasks.get(a.id))?.title).toBe("a");
    expect(await db.tasks.get(a.id)).toMatchObject({ rev: 2 });
    const ops = await listOutbox(db);
    expect(ops.filter((o) => o.op === "create" && o.entityId === a.id)).toHaveLength(2);
  });

  it("an unknown id rejects not-found and deletes nothing", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a" });
    expect(((await rejection(tasks.remove([a.id, "missing"]))) as RepositoryError).code).toBe("not-found");
    expect(await db.tasks.count()).toBe(1);
    expect(await db.tombstones.count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("restore skips ids that exist again and writes nothing for them", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a" });
    const { restore } = await tasks.remove([a.id]);
    await tasks.restore(restore);
    const before = (await listOutbox(db)).length;
    await tasks.restore(restore);
    expect((await listOutbox(db)).length).toBe(before);
    expect(await db.tasks.count()).toBe(1);
  });
});

describe("bulkUpdate", () => {
  it("applies one patch to many tasks, one update op each, in id order", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a" });
    const b = await tasks.create({ title: "b" });
    const result = await tasks.bulkUpdate([b.id, a.id], { priority: "urgent", date: TODAY });
    expect(result.map((t) => t.id)).toEqual([b.id, a.id]);
    expect(result.every((t) => t.priority === "urgent" && t.date === TODAY)).toBe(true);
    const updates = (await listOutbox(db)).filter((o) => o.op === "update");
    expect(updates.map((o) => [o.entityId, o.baseRev])).toEqual([[b.id, 1], [a.id, 1]]);
  });

  it("is all-or-nothing: a bad id or a failing patch leaves rows and outbox untouched", async () => {
    const tasks = repos();
    const a = await tasks.create({ title: "a", scope: "personal" });
    const b = await tasks.create({ title: "b", scope: "project" });
    const snapshot = await db.tasks.toArray();
    const outboxBefore = await listOutbox(db);

    // category is Personal-only: applies to a, fails on b after a was patched in memory.
    const failing = await rejection(tasks.bulkUpdate([a.id, b.id], { category: "design" }));
    expect((failing as RepositoryError).code).toBe("invalid");
    expect(((await rejection(tasks.bulkUpdate([a.id, "missing"], { priority: "low" }))) as RepositoryError).code).toBe("not-found");
    expect(((await rejection(tasks.bulkUpdate([a.id, a.id], { priority: "low" }))) as RepositoryError).code).toBe("invalid");

    expect(await db.tasks.toArray()).toEqual(snapshot);
    expect(await listOutbox(db)).toEqual(outboxBefore);
  });
});

describe("atomicity", () => {
  it("rolls the task write back when the outbox write fails", async () => {
    const tasks = repos();
    const kept = await tasks.create({ title: "kept" });
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(tasks.create({ title: "lost" })).rejects.toBeTruthy();
    await expect(tasks.update(kept.id, { title: "changed" })).rejects.toBeTruthy();
    await expect(tasks.remove([kept.id])).rejects.toBeTruthy();
    spy.mockRestore();
    expect((await db.tasks.toArray()).map((t) => t.title)).toEqual(["kept"]);
    expect(await db.tasks.get(kept.id)).toMatchObject({ rev: 1 });
    expect(await db.tombstones.count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("replans when a row changed between read and write (no lost update)", async () => {
    const tasks = repos();
    const task = await tasks.create({ title: "a" });
    // Two concurrent updates: both must land, revs 2 and 3, two update ops.
    await Promise.all([tasks.update(task.id, { priority: "high" }), tasks.update(task.id, { energy: "low" })]);
    const row = await db.tasks.get(task.id);
    expect(row).toMatchObject({ rev: 3, priority: "high", energy: "low" });
    expect((await listOutbox(db)).filter((o) => o.op === "update")).toHaveLength(2);
  });
});

describe("restore vs delete across two connections (tombstone read inside the transaction)", () => {
  it("a delete+restore on another connection between planning and commit cannot produce a duplicate rev", async () => {
    const profile = `acct-tasks-${counter}`;
    const db2 = new Dexie(dbNameFor(profile)); // a second, independent connection to the same database
    applyMigrations(db2);
    await db2.open();
    const other = createLocalRepositories(db2 as unknown as LocalDb, { today: () => TODAY, now: () => NOW }).tasks;

    const task = await repos().create({ title: "race" });
    const { restore: snapshot } = await repos().remove([task.id]); // tombstone rev 1

    let interleaved = false;
    const first = repos({
      beforeCommit: async () => {
        if (interleaved) return;
        interleaved = true;
        // After connection 1 planned its restore (it saw tombstone rev 1), connection 2 restores and deletes again.
        await other.restore(snapshot); // row rev 2, tombstone cleared
        await other.remove([task.id]); // tombstone rev 2
      },
    });
    await first.restore(snapshot);

    const raw = await (db.table("tasks") as Dexie.Table<{ id: string; rev: number }, string>).get(task.id);
    expect(raw?.rev).toBe(3); // continues after tombstone rev 2, not the stale rev 1+1 = 2
    expect(await (db.table("tombstones") as Dexie.Table<unknown, string>).get(task.id)).toBeUndefined(); // cleared by the restore
    expect((await listOutbox(db)).map((o) => o.op)).toEqual(["create", "delete", "create", "delete", "create"]);
    expect((await repos().get(task.id))?.title).toBe("race");
    db2.close();
  });

  it("a restore racing a concurrent restore of the same task writes it once", async () => {
    const profile = `acct-tasks-${counter}`;
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const other = createLocalRepositories(db2 as unknown as LocalDb, { today: () => TODAY, now: () => NOW }).tasks;
    const task = await repos().create({ title: "twice" });
    const { restore: snapshot } = await repos().remove([task.id]);
    let interleaved = false;
    await repos({
      beforeCommit: async () => {
        if (interleaved) return;
        interleaved = true;
        await other.restore(snapshot);
      },
    }).restore(snapshot);
    const ops = (await listOutbox(db)).map((o) => o.op);
    expect(ops).toEqual(["create", "delete", "create"]); // the second restore found the task present and skipped
    expect((await db.table("tasks").toArray()).length).toBe(1);
    db2.close();
  });
});
