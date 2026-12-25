import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError, type TasksRepository } from "@/data/repositories";
import type { TimeBlock } from "@/data/domain";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createLocalTasksRepository } from "../tasks-repo";
import type { TaskCouplingPart, TaskChange } from "../shared/coupling";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";
let counter = 0;
let db: LocalDb;

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-tasks-coupling-${counter}`);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function make(coupling?: TaskCouplingPart): TasksRepository {
  return createLocalTasksRepository(db, { today: () => TODAY, now: () => NOW, ...(coupling ? { coupling } : {}) });
}

const block = (taskId: string): TimeBlock =>
  ({ id: `b-${taskId}`, title: "t", start: "2026-10-13T09:00:00+03:30", end: "2026-10-13T10:00:00+03:30", scope: "personal", kind: "task", taskId }) as TimeBlock;

describe("afterTaskWrite", () => {
  it("sees create, update, delete and restore (with the snapshot) inside the transaction", async () => {
    const seen: { changes: readonly TaskChange[]; snapshot?: unknown }[] = [];
    const part: TaskCouplingPart = {
      tableNames: [],
      blocksOfTasks: async (_db, ids) => ids.map(block),
      afterTaskWrite: async ({ changes, snapshot }) => {
        seen.push({ changes, snapshot });
      },
    };
    const tasks = make(part);
    const task = await tasks.create({ title: "a" });
    await tasks.update(task.id, { title: "b" });
    const { restore } = await tasks.remove([task.id]);
    expect(restore.blocks.map((b) => b.id)).toEqual([`b-${task.id}`]);
    await tasks.restore(restore);

    expect(seen).toHaveLength(4);
    expect(seen[0]!.changes[0]).toMatchObject({ before: null, after: { id: task.id, rev: 1 } });
    expect(seen[1]!.changes[0]).toMatchObject({ before: { rev: 1, title: "a" }, after: { rev: 2, title: "b" } });
    expect(seen[2]!.changes[0]).toMatchObject({ before: { id: task.id }, after: null });
    expect(seen[3]!.changes[0]).toMatchObject({ before: null, after: { id: task.id } });
    expect(seen[3]!.snapshot).toBe(restore);
  });

  it("a throwing part rolls back the task write and its outbox row", async () => {
    let fail = false;
    const tasks = make({
      tableNames: [],
      afterTaskWrite: async () => {
        if (fail) throw new Error("part failed");
      },
    });
    const task = await tasks.create({ title: "keep" });
    fail = true;
    await expect(tasks.update(task.id, { title: "changed" })).rejects.toThrow();
    await expect(tasks.create({ title: "never" })).rejects.toThrow();
    await expect(tasks.remove([task.id])).rejects.toThrow();
    await expect(tasks.setDone(task.id, true)).rejects.toThrow();
    expect((await tasks.get(task.id))?.title).toBe("keep");
    expect(await db.tasks.count()).toBe(1);
    expect(await db.tombstones.count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(1);
  });

  it("the part's own table joins the transaction (its writes roll back with the task)", async () => {
    // Any existing table works as the "part table": drafts is real in v1.
    const tasks = make({
      tableNames: ["drafts"],
      afterTaskWrite: async ({ db: handle }) => {
        await handle.table("drafts").put({ key: "x", value: 1 });
        throw new Error("late failure");
      },
    });
    await expect(tasks.create({ title: "a" })).rejects.toThrow();
    expect(await db.table("drafts").count()).toBe(0);
    expect(await db.tasks.count()).toBe(0);
  });
});

describe("resolveGoal", () => {
  const goals: TaskCouplingPart = {
    tableNames: ["drafts"],
    resolveGoal: async (_db, id) => (id === "g1" ? { title: "Launch" } : null),
  };

  it("copies the goal title on create and update, into the row and the outbox payload", async () => {
    const tasks = make(goals);
    const created = await tasks.create({ title: "a", goalId: "g1" });
    expect(created).toMatchObject({ goalId: "g1", goalTitle: "Launch" });
    const plain = await tasks.create({ title: "b" });
    const linked = await tasks.update(plain.id, { goalId: "g1" });
    expect(linked.goalTitle).toBe("Launch");
    expect((await listOutbox(db)).map((o) => (o.payload as { goalTitle?: string }).goalTitle)).toEqual(["Launch", undefined, "Launch"]);
    expect(await tasks.update(plain.id, { goalId: null })).not.toHaveProperty("goalId");
  });

  it("an unknown goal rejects not-found and writes nothing", async () => {
    const tasks = make(goals);
    const error = await tasks.create({ title: "a", goalId: "nope" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RepositoryError);
    expect((error as RepositoryError).code).toBe("not-found");
    expect(await db.tasks.count()).toBe(0);
    expect(await listOutbox(db)).toHaveLength(0);
  });

  it("without a goals part linking refuses honestly", async () => {
    for (const tasks of [make(), make({ tableNames: [], resolveGoal: async () => null })]) {
      const error = await tasks.create({ title: "a", goalId: "g1" }).catch((e: unknown) => e);
      expect((error as Error).name).toBe("LocalUnavailableError");
    }
    expect(await db.tasks.count()).toBe(0);
  });
});

describe("activity", () => {
  it("writes newest-first lines for schedule, priority, subtask, completion and reopen", async () => {
    const tasks = make();
    const task = await tasks.create({ title: "a", date: TODAY });
    await tasks.update(task.id, { time: "09:00", priority: "high", checklist: [{ id: "s1", title: "x", done: false }] });
    await tasks.update(task.id, { checklist: [{ id: "s1", title: "x", done: true }] });
    await tasks.setDone(task.id, true);
    const reopened = await tasks.setDone(task.id, false);
    expect(reopened.activity?.map((a) => a.kind)).toEqual(["reopened", "completed", "subtaskDone", "priority", "scheduled"]);
    expect(new Set(reopened.activity?.map((a) => a.id)).size).toBe(5);
  });
});
