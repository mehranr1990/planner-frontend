import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectWorkflow } from "@/data/project-domain";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import { makeRepoContext, type LocalRepoContext } from "../../shared/context";
import { composeTaskCoupling } from "../../shared/coupling";
import type { TaskRow } from "../../shared/task-rows";
import { createLocalTasksRepository } from "../../tasks-repo";
import { createLocalTaskRecurrences } from "../../tasks/recurrence-repo";
import { isHiddenRecurrenceMaster } from "../../tasks/recurrence-markers";
import { remapProjectTaskStatusesInTx, PROJECT_TASK_TX_TABLES, createProjectTaskCoupling, createProjectTaskSlots, deleteProjectTasksInTx, restoreProjectTasksInTx, restoreRemovedProjectTasks } from "./index";
import { LOCAL_USER_ID } from "../shared";
import { createProjectTaskExtras } from "../extras";
import { dayNumber } from "./schedule-math";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";
const PROJECT = "p1";

const WORKFLOW: ProjectWorkflow = {
  version: 1,
  statuses: [
    { id: "todo", name: "To do", key: "todo", category: "todo" },
    { id: "in-progress", name: "In progress", key: "in-progress", category: "active" },
    { id: "in-review", name: "In review", key: "in-review", category: "review" },
    { id: "done", name: "Done", key: "done", category: "done" },
  ],
  transitions: { todo: ["in-progress"], "in-progress": ["in-review", "todo", "done"], "in-review": ["done", "in-progress"], done: ["in-review"] },
  wipLimits: { "in-progress": 1 },
};

let counter = 0;
let ids = 0;
let db: LocalDb;
const extraConnections: Dexie[] = [];

const context = (): LocalRepoContext => makeRepoContext({ today: () => TODAY, now: () => NOW, clock: () => 1000, newId: () => `id-${(ids += 1)}` });

async function seedProject(target: LocalDb, id = PROJECT, over: Record<string, unknown> = {}) {
  await target.table("projects").put({ id, name: "Website", key: "WEB", rev: 1, updatedAt: 1, status: "active", ...over });
  await target.table("projectWorkflows").put({ projectId: id, rev: 1, updatedAt: 1, workflow: WORKFLOW });
}

function setup(target: LocalDb = db) {
  const ctx = context();
  const part = createProjectTaskCoupling(target, ctx);
  const tasks = createLocalTasksRepository(target, { today: () => TODAY, now: () => NOW, clock: () => 1000, newId: () => `pid-${(ids += 1)}`, coupling: composeTaskCoupling(part) });
  const slots = createProjectTaskSlots(target, ctx);
  return { ctx, tasks, ...slots };
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-ptasks-${counter}`);
  await seedProject(db);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const extra of extraConnections.splice(0)) extra.close();
});

const rowsOf = (table: string) => db.table(table).toArray();
const ops = async () => (await listOutbox(db)).map((op) => `${op.entityType}:${op.op}:${op.entityId}${op.baseRev !== undefined ? `@${op.baseRev}` : ""}`);
const personal = (id: string) => db.table<TaskRow, string>("tasks").get(id);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function makeTask(s: ReturnType<typeof setup>, over: Partial<{ title: string; due: string; estimateHours: number }> = {}) {
  return s.projectTasks.create(PROJECT, { title: "Write spec", phaseId: "ph1", due: "2026-10-20", estimateHours: 2, ...over });
}

describe("create", () => {
  it("writes the ProjectTask row, its Personal projection and exactly two ops in one transaction", async () => {
    const s = setup();
    const task = await makeTask(s);
    expect(task).toMatchObject({ id: "id-1", projectId: PROJECT, title: "Write spec", statusId: "todo", phaseId: "ph1", priority: "medium", due: "2026-10-20", estimateHours: 2, revision: 1, blockedBy: [], subtasks: { done: 0, total: 0 }, commentCount: 0 });
    expect(task.assignees).toEqual([expect.objectContaining({ state: "accepted" })]);
    expect(await db.table("projectTasks").get("id-1")).toMatchObject({ id: "id-1", rev: 1, order: 0, start: null, createdAt: NOW });
    expect(await personal("id-1")).toMatchObject({
      id: "id-1", scope: "project", project: "Website", title: "Write spec", date: "2026-10-20", deadline: "2026-10-20", durationMinutes: 120,
      status: "open", priority: "medium", projectId: PROJECT, projectTaskId: "id-1", rev: 1, done: 0,
    });
    expect(await ops()).toEqual(["projectTask:create:id-1", "task:create:id-1"]);
    const [projectOp] = await listOutbox(db);
    expect(projectOp!.payload).toMatchObject({ id: "id-1", projectId: PROJECT, statusId: "todo", assigneeIds: [LOCAL_USER_ID], revision: 1 });
    expect(projectOp!.baseRev).toBeUndefined();
  });

  it("refuses invalid input and writes nothing; other assignees are not members", async () => {
    const s = setup();
    expect(await rejection(s.projectTasks.create(PROJECT, { title: "  ", phaseId: "ph1" }))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.projectTasks.create(PROJECT, { title: "x", phaseId: "ph1", due: "2026-02-30" }))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.projectTasks.create(PROJECT, { title: "x", phaseId: "ph1", assigneeId: "someone" }))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.projectTasks.create("nope", { title: "x", phaseId: "ph1" }))).toMatchObject({ code: "not-found" });
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await rowsOf("tasks")).toEqual([]);
    expect(await ops()).toEqual([]);
  });

  it("rolls back everything when the outbox add fails, and when the Personal row cannot be written", async () => {
    const s = setup();
    const add = vi.spyOn(db.outbox, "add");
    add.mockRejectedValueOnce(new Error("disk full"));
    await expect(makeTask(s)).rejects.toBeDefined();
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await rowsOf("tasks")).toEqual([]);
    expect(await ops()).toEqual([]);
    add.mockRestore();

    const hook = () => {
      throw new Error("projection write failed");
    };
    db.table("tasks").hook("creating", hook);
    await expect(makeTask(s)).rejects.toBeDefined();
    db.table("tasks").hook("creating").unsubscribe(hook);
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await ops()).toEqual([]);
  });

  it("a Project that is archived, held or deleted refuses the write", async () => {
    const s = setup();
    await db.table("projects").update(PROJECT, { status: "archived" });
    expect(await rejection(makeTask(s))).toMatchObject({ code: "forbidden" });
    await db.table("projects").update(PROJECT, { status: "active", held: { since: 1, reason: "became-collaborative" } });
    expect(await rejection(makeTask(s))).toMatchObject({ code: "forbidden" });
    await db.table("projects").update(PROJECT, { held: undefined, deletedAt: 5 });
    expect(await rejection(makeTask(s))).toMatchObject({ code: "not-found" });
    expect(await rowsOf("projectTasks")).toEqual([]);
  });
});

describe("update, transition and bulk update", () => {
  it("changes both rows consistently with baseRev ops; a stale revision is a conflict and writes nothing", async () => {
    const s = setup();
    const task = await makeTask(s);
    const updated = await s.projectTasks.update(PROJECT, task.id, { title: "Spec v2", due: "2026-10-25", estimateHours: 3, priority: "high" }, 1);
    expect(updated).toMatchObject({ revision: 2, title: "Spec v2", due: "2026-10-25", estimateHours: 3, priority: "high" });
    expect(await personal(task.id)).toMatchObject({ title: "Spec v2", date: "2026-10-25", deadline: "2026-10-25", durationMinutes: 180, priority: "high", rev: 2 });
    expect(await ops()).toEqual(["projectTask:create:id-1", "task:create:id-1", "projectTask:update:id-1@1", "task:update:id-1@1"]);
    const before = await ops();
    expect(await rejection(s.projectTasks.update(PROJECT, task.id, { title: "stale" }, 1))).toMatchObject({ code: "conflict" });
    expect(await ops()).toEqual(before);
    expect((await db.table("projectTasks").get(task.id)).title).toBe("Spec v2");
  });

  it("a date the user rescheduled in Personal is not overwritten by a due change; the deadline still follows", async () => {
    const s = setup();
    const task = await makeTask(s);
    await s.tasks.update(task.id, { date: "2026-10-15" });
    await s.projectTasks.update(PROJECT, task.id, { due: "2026-10-30" }, 1);
    expect(await personal(task.id)).toMatchObject({ date: "2026-10-15", deadline: "2026-10-30" });
  });

  it("an update that changes nothing writes nothing", async () => {
    const s = setup();
    const task = await makeTask(s);
    const before = await ops();
    expect((await s.projectTasks.update(PROJECT, task.id, { title: "Write spec" }, 1)).revision).toBe(1);
    expect(await ops()).toEqual(before);
  });

  it("transition follows the workflow, enforces WIP limits and completes the projection", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A" });
    const b = await makeTask(s, { title: "B" });
    expect(await rejection(s.projectTasks.transition(PROJECT, a.id, "done", 1))).toMatchObject({ code: "invalid", message: "transition" });
    await s.projectTasks.transition(PROJECT, a.id, "in-progress", 1);
    expect(await rejection(s.projectTasks.transition(PROJECT, b.id, "in-progress", 1))).toMatchObject({ code: "invalid", message: "wip-limit" });
    await s.projectTasks.transition(PROJECT, b.id, "in-progress", 1, { exceedWip: true });
    const done = await s.projectTasks.transition(PROJECT, a.id, "done", 2);
    expect(done).toMatchObject({ statusId: "done", completedAt: NOW, startedAt: NOW });
    expect(await personal(a.id)).toMatchObject({ status: "done", completedAt: NOW, done: 1 });
    expect(await db.table("projectTasks").get(a.id)).toMatchObject({ statusBeforeDone: "in-progress" });
    expect(await s.projectTasks.countByStatus(PROJECT)).toEqual({ todo: 0, "in-progress": 1, "in-review": 0, done: 1 });
    const { counts } = await s.projectTasks.list(PROJECT);
    expect(counts).toEqual({ all: 2, mine: 1, unassigned: 0, overdue: 0, completed: 1 });
  });

  it("bulkUpdate applies what it can in one transaction and reports the rest", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A" });
    const b = await makeTask(s, { title: "B" });
    await s.projectTasks.transition(PROJECT, b.id, "in-progress", 1);
    // todo -> in-progress is allowed, in-progress -> in-progress is a no-op; "in-review" is not allowed from todo.
    const result = await s.projectTasks.bulkUpdate(PROJECT, [a.id, b.id, "ghost"], { statusId: "in-review" });
    expect(result.failedIds).toEqual([a.id, "ghost"]);
    expect(result.updated.map((task) => [task.id, task.statusId])).toEqual([[b.id, "in-review"]]);
    const all = await ops();
    expect(all.filter((op) => op.startsWith("projectTask:update:id-2")).length).toBe(2);
  });

  it("reorder swaps the order slots with one op per changed task", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A" });
    const b = await makeTask(s, { title: "B" });
    await s.projectTasks.reorder(PROJECT, [b.id, a.id]);
    expect((await s.projectTasks.list(PROJECT)).tasks.map((task) => task.title)).toEqual(["B", "A"]);
    expect(await rejection(s.projectTasks.reorder(PROJECT, [a.id, "ghost"]))).toMatchObject({ code: "invalid" });
  });

  it("refuses to unassign or assign someone else (collaboration is not local)", async () => {
    const s = setup();
    const task = await makeTask(s);
    expect(await rejection(s.projectTasks.update(PROJECT, task.id, { assigneeIds: [] }, 1))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(s.projectTasks.update(PROJECT, task.id, { assigneeIds: ["sara"] }, 1))).toMatchObject({ code: "invalid" });
    await expect(s.projectTasks.update(PROJECT, task.id, { assigneeIds: [LOCAL_USER_ID] }, 1)).resolves.toMatchObject({ revision: 1 });
  });
});

describe("Personal <-> Project coupling", () => {
  it("completing in Personal completes the ProjectTask once (no duplicate ops, no ping-pong); reopen goes back", async () => {
    const s = setup();
    const task = await makeTask(s);
    await s.projectTasks.transition(PROJECT, task.id, "in-progress", 1);
    const before = await ops();
    await s.tasks.setDone(task.id, true);
    const after = (await ops()).slice(before.length);
    expect(after).toEqual(["task:update:id-1@1", "projectTask:update:id-1@2"]);
    expect(await db.table("projectTasks").get(task.id)).toMatchObject({ statusId: "done", rev: 3, completedAt: NOW });
    expect(await personal(task.id)).toMatchObject({ status: "done", rev: 2 });
    // A second identical write changes neither side.
    const settled = await ops();
    await s.tasks.setDone(task.id, true);
    expect((await ops()).slice(settled.length)).toEqual(["task:update:id-1@2"]); // the Tasks repo's own op only
    expect((await db.table("projectTasks").get(task.id)).rev).toBe(3);
    await s.tasks.setDone(task.id, false);
    expect(await db.table("projectTasks").get(task.id)).toMatchObject({ statusId: "in-progress" });
    expect((await db.table("projectTasks").get(task.id)).completedAt).toBeUndefined();
  });

  it("completing in Personal bypasses transition rules and WIP; the project mirrors the person's word", async () => {
    const s = setup();
    const task = await makeTask(s);
    await s.tasks.setDone(task.id, true); // todo -> done is not a workflow transition
    expect(await db.table("projectTasks").get(task.id)).toMatchObject({ statusId: "done" });
  });

  it("title, priority and deadline edits in Personal follow; scope, link and recurrence edits are refused", async () => {
    const s = setup();
    const task = await makeTask(s);
    await s.tasks.update(task.id, { title: "Renamed", priority: "urgent", deadline: "2026-11-01" });
    expect(await db.table("projectTasks").get(task.id)).toMatchObject({ title: "Renamed", priority: "urgent", due: "2026-11-01", rev: 2 });
    for (const patch of [{ scope: "personal" }, { project: "Other" }, { recurring: true }] as const) {
      const before = await ops();
      expect(await rejection(s.tasks.update(task.id, patch))).toMatchObject({ code: "invalid" });
      expect(await ops()).toEqual(before);
    }
    const row = (await personal(task.id))!;
    expect(isHiddenRecurrenceMaster(row)).toBe(false);
    expect(row.recurrenceSeriesId).toBeUndefined();
  });

  it("a planning edit (date, duration) does not touch the ProjectTask", async () => {
    const s = setup();
    const task = await makeTask(s);
    const before = await ops();
    await s.tasks.update(task.id, { date: "2026-10-14", durationMinutes: 45 });
    expect((await ops()).slice(before.length)).toEqual(["task:update:id-1@1"]);
    expect((await db.table("projectTasks").get(task.id)).rev).toBe(1);
  });

  it("an archived Project rolls the Personal completion back", async () => {
    const s = setup();
    const task = await makeTask(s);
    await db.table("projects").update(PROJECT, { status: "archived" });
    const before = await ops();
    expect(await rejection(s.tasks.setDone(task.id, true))).toMatchObject({ code: "forbidden" });
    expect(await ops()).toEqual(before);
    expect(await personal(task.id)).toMatchObject({ status: "open", rev: 1 });
    // A planning edit that the project does not mirror still works.
    await expect(s.tasks.update(task.id, { date: "2026-10-14" })).resolves.toBeDefined();
  });

  it("deleting in Personal deletes the ProjectTask; Undo brings both back with the same ids and continuing revs", async () => {
    const s = setup();
    const task = await makeTask(s);
    await s.projectTasks.update(PROJECT, task.id, { title: "v2" }, 1);
    const before = await ops();
    const { restore } = await s.tasks.remove([task.id]);
    expect((await ops()).slice(before.length)).toEqual(["task:delete:id-1@2", "projectTask:delete:id-1@2"]);
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await rowsOf("tasks")).toEqual([]);
    expect(await db.table("tombstones").get(task.id)).toMatchObject({ entityType: "task", rev: 2 });
    expect(await db.table("projectTaskTombstones").get(task.id)).toMatchObject({ reason: "personal", rev: 2 });
    await s.tasks.restore(restore);
    expect(await db.table("projectTasks").get(task.id)).toMatchObject({ id: task.id, title: "v2", rev: 3, projectId: PROJECT });
    expect(await personal(task.id)).toMatchObject({ id: task.id, title: "v2", rev: 3, projectTaskId: task.id });
    expect(await db.table("tombstones").get(task.id)).toBeUndefined();
    expect(await db.table("projectTaskTombstones").get(task.id)).toBeUndefined();
    expect((await ops()).slice(before.length + 2)).toEqual(["task:create:id-1", "projectTask:create:id-1"]);
    expect((await s.projectTasks.get(PROJECT, task.id)).title).toBe("v2");
  });

  it("deleting from the project side deletes both once; restoreRemovedProjectTasks recovers both", async () => {
    const s = setup();
    const task = await makeTask(s);
    const before = await ops();
    await s.projectTasks.remove(PROJECT, [task.id]);
    expect((await ops()).slice(before.length)).toEqual(["projectTask:delete:id-1@1", "task:delete:id-1@1"]);
    expect(await rowsOf("tasks")).toEqual([]);
    expect(await db.table("tombstones").get(task.id)).toMatchObject({ entityType: "task", rev: 1 });
    expect(await rejection(s.projectTasks.get(PROJECT, task.id))).toMatchObject({ code: "not-found" });
    await restoreRemovedProjectTasks(db, context(), PROJECT, [task.id]);
    expect(await db.table("projectTasks").get(task.id)).toMatchObject({ rev: 2 });
    expect(await personal(task.id)).toMatchObject({ rev: 2, projectTaskId: task.id });
    expect(await rejection(restoreRemovedProjectTasks(db, context(), PROJECT, [task.id]))).toMatchObject({ code: "not-found" });
  });

  it("two connections: the second update with the same revision is a conflict", async () => {
    const s = setup();
    const task = await makeTask(s);
    const other = new Dexie(dbNameFor(`acct-ptasks-${counter}`));
    applyMigrations(other);
    await other.open();
    extraConnections.push(other);
    const second = createProjectTaskSlots(other as unknown as LocalDb, context());
    const results = await Promise.allSettled([
      s.projectTasks.update(PROJECT, task.id, { title: "from tab 1" }, 1),
      second.projectTasks.update(PROJECT, task.id, { title: "from tab 2" }, 1),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: "conflict" });
    const row = await db.table("projectTasks").get(task.id);
    expect(row.rev).toBe(2);
    expect((await personal(task.id))!.title).toBe(row.title);
    expect((await ops()).filter((op) => op.startsWith("projectTask:update"))).toHaveLength(1);
  });
});

describe("Project delete / restore seams", () => {
  it("delete soft-deletes every task and projection with one op each; restore brings back only tasks deleted with the Project", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A" });
    const b = await makeTask(s, { title: "B" });
    const c = await makeTask(s, { title: "C" });
    await s.projectTasks.remove(PROJECT, [c.id]);
    const ctx = context();
    const before = await ops();
    const count = await writeAtomic(db, PROJECT_TASK_TX_TABLES(db), (_tx, emit) => deleteProjectTasksInTx(db, ctx, PROJECT, emit));
    expect(count).toBe(2);
    expect((await ops()).slice(before.length).sort()).toEqual([`projectTask:delete:${a.id}@1`, `projectTask:delete:${b.id}@1`, `task:delete:${a.id}@1`, `task:delete:${b.id}@1`].sort());
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await rowsOf("tasks")).toEqual([]);
    const restored = await writeAtomic(db, PROJECT_TASK_TX_TABLES(db), (_tx, emit) => restoreProjectTasksInTx(db, ctx, PROJECT, emit));
    expect(restored).toBe(2);
    expect((await rowsOf("projectTasks")).map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
    expect((await personal(a.id))!.rev).toBe(2);
    expect(await db.table("projectTaskTombstones").get(c.id)).toMatchObject({ reason: "task" });
  });
});

describe("task detail, comments, dependencies and schedule", () => {
  it("subtasks, calendar setting and comments write rows and ops without touching the task revision", async () => {
    const s = setup();
    const task = await makeTask(s);
    let detail = await s.taskDetails.addSubtask(PROJECT, task.id, "  outline ");
    expect(detail.subtasks).toEqual([{ id: "id-2", title: "outline", done: false }]);
    detail = await s.taskDetails.toggleSubtask(PROJECT, task.id, "id-2");
    expect(detail.subtasks[0]!.done).toBe(true);
    detail = await s.taskDetails.setShowInCalendar(PROJECT, task.id, false);
    expect(detail.showInCalendar).toBe(false);
    const comment = await s.comments.add(PROJECT, task.id, " hello ");
    expect(comment).toMatchObject({ body: "hello", at: NOW });
    detail = await s.taskDetails.get(PROJECT, task.id);
    expect(detail).toMatchObject({ task: { revision: 1, subtasks: { done: 1, total: 1 }, commentCount: 1 }, loggedHours: 0 });
    expect(detail.comments.map((item) => item.body)).toEqual(["hello"]);
    const all = await listOutbox(db);
    expect(all.filter((op) => op.entityType === "projectTaskDetail").map((op) => `${op.op}@${op.baseRev}`)).toEqual(["create@undefined", "update@1", "update@2"]);
    const commentOp = all.find((op) => op.entityType === "projectTaskComment")!;
    expect(commentOp.payload).not.toHaveProperty("body");
    expect(JSON.stringify(all)).not.toContain("hello");
    expect(await rejection(s.taskDetails.toggleSubtask(PROJECT, task.id, "ghost"))).toMatchObject({ code: "not-found" });
    expect(await rejection(s.comments.add(PROJECT, task.id, "   "))).toMatchObject({ code: "invalid" });
    await s.taskDetails.detachSubtask(PROJECT, task.id, "id-2");
    expect((await s.taskDetails.get(PROJECT, task.id)).subtasks).toEqual([]);
    expect(await rejection(s.taskDetails.downloadFile(PROJECT, task.id, "f"))).toBeInstanceOf(LocalUnavailableError);
  });

  it("dependencies reject cycles, self links and duplicates; blockedBy is derived; remove writes a delete op", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A" });
    const b = await makeTask(s, { title: "B" });
    const c = await makeTask(s, { title: "C" });
    const ab = await s.dependencies.add(PROJECT, b.id, { predecessorId: a.id, type: "FS", lagDays: 1 });
    expect(ab).toMatchObject({ predecessorId: a.id, predecessorTitle: "A", type: "FS", lagDays: 1 });
    await s.dependencies.add(PROJECT, c.id, { predecessorId: b.id, type: "SS", lagDays: 0 });
    const before = await ops();
    expect(await rejection(s.dependencies.add(PROJECT, a.id, { predecessorId: c.id, type: "FS", lagDays: 0 }))).toMatchObject({ code: "invalid", message: "cycle" });
    expect(await rejection(s.dependencies.add(PROJECT, a.id, { predecessorId: a.id, type: "FS", lagDays: 0 }))).toMatchObject({ message: "cycle" });
    expect(await rejection(s.dependencies.add(PROJECT, b.id, { predecessorId: a.id, type: "FF", lagDays: 0 }))).toMatchObject({ message: "duplicate" });
    expect(await rejection(s.dependencies.add(PROJECT, b.id, { predecessorId: "ghost", type: "FS", lagDays: 0 }))).toMatchObject({ code: "not-found" });
    expect(await ops()).toEqual(before);
    expect((await s.projectTasks.get(PROJECT, c.id)).blockedBy).toEqual([b.id]);
    expect((await s.taskDetails.get(PROJECT, b.id)).dependencies).toEqual([ab]);
    await s.dependencies.remove(PROJECT, b.id, ab.id);
    expect((await ops()).at(-1)).toBe(`projectTaskDependency:delete:${ab.id}@1`);
    expect((await s.projectTasks.get(PROJECT, b.id)).blockedBy).toEqual([]);
    expect(await db.table("tombstones").get(ab.id)).toMatchObject({ entityType: "projectTaskDependency" });
  });

  it("schedule: links share the table, preview cascades, apply is all-or-nothing and moves the projection", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A", due: "2026-10-20", estimateHours: 2 });
    const b = await makeTask(s, { title: "B", due: "2026-10-22", estimateHours: 2 });
    const link = await s.schedule.addLink(PROJECT, { predecessorId: a.id, successorId: b.id, type: "FS", lagDays: 0 });
    expect(await rejection(s.schedule.addLink(PROJECT, { predecessorId: b.id, successorId: a.id, type: "FS", lagDays: 0 }))).toMatchObject({ message: "cycle" });
    expect((await s.schedule.graph(PROJECT)).links).toEqual([link]);
    expect((await s.projectTasks.get(PROJECT, b.id)).blockedBy).toEqual([a.id]);
    expect(await s.schedule.criticalPath(PROJECT)).toEqual([a.id, b.id]);
    const graph = await s.schedule.graph(PROJECT);
    const itemA = graph.items.find((item) => item.id === a.id)!;
    const preview = await s.schedule.preview(PROJECT, { itemId: a.id, start: itemA.start, end: "2026-10-23" }, "cascade");
    expect(preview.moves.map((move) => move.id)).toEqual([a.id, b.id]);
    const before = await ops();
    // One stale revision: nothing moves.
    const stale = preview.moves.map((move) => (move.id === b.id ? { ...move, revision: 9 } : move));
    expect(await rejection(s.schedule.apply(PROJECT, stale))).toMatchObject({ code: "conflict" });
    expect(await ops()).toEqual(before);
    expect((await s.projectTasks.get(PROJECT, a.id)).due).toBe("2026-10-20");
    await s.schedule.apply(PROJECT, preview.moves);
    expect((await s.projectTasks.get(PROJECT, a.id)).due).toBe("2026-10-23");
    expect((await s.projectTasks.get(PROJECT, b.id)).due).toBe(preview.moves.find((move) => move.id === b.id)!.to.end);
    expect(await personal(a.id)).toMatchObject({ date: "2026-10-23", deadline: "2026-10-23" });
    expect(dayNumber((await s.projectTasks.get(PROJECT, b.id)).due!)).toBeGreaterThan(dayNumber("2026-10-22"));
    await s.schedule.updateLink(PROJECT, link.id, { type: "SS", lagDays: 2 });
    await s.schedule.removeLink(PROJECT, link.id);
    expect((await s.schedule.graph(PROJECT)).links).toEqual([]);
  });

  it("a milestone move is refused without a lane C writer (never a silent skip)", async () => {
    const s = setup();
    await db.table("projectMilestones").put({ id: "m1", projectId: PROJECT, title: "Launch", due: "2026-12-01", phaseId: null, done: false, rev: 1, updatedAt: 1 });
    const graph = await s.schedule.graph(PROJECT);
    expect(graph.items).toEqual([{ id: "m1", kind: "milestone", title: "Launch", start: "2026-12-01", end: "2026-12-01", revision: 1 }]);
    const move = { id: "m1", kind: "milestone" as const, title: "Launch", from: { start: "2026-12-01", end: "2026-12-01" }, to: { start: "2026-12-05", end: "2026-12-05" }, revision: 1 };
    expect(await rejection(s.schedule.apply(PROJECT, [move]))).toBeInstanceOf(LocalUnavailableError);
  });
});

describe("CSV import", () => {
  const CSV = ["Title,Status,Assignee,Due,Estimate", "Write docs,To do,me,2026-11-01,2.5", "Ship,Done,,,", ",To do,,,", "Bad date,To do,,31/12,", "Bad person,To do,Sara,,", "Bad status,Nope,,,", "Bad number,To do,,,abc"].join("\n");
  const MAPPING = { title: 0, status: 1, assignee: 2, due: 3, estimate: 4 } as const;

  it("inspects headers, previews every row error without writing, and commits the ready rows in one transaction", async () => {
    const s = setup();
    const inspection = await s.imports.inspect(PROJECT, CSV);
    expect(inspection).toEqual({ headers: ["Title", "Status", "Assignee", "Due", "Estimate"], rowCount: 7, suggested: MAPPING });
    const dry = await s.imports.dryRun(PROJECT, CSV, MAPPING);
    expect(dry).toEqual({
      rowsRead: 7,
      ready: 2,
      errors: [
        { row: 3, column: "title", problem: "required", value: "" },
        { row: 4, column: "due", problem: "date", value: "31/12" },
        { row: 5, column: "assignee", problem: "member", value: "Sara" },
        { row: 6, column: "status", problem: "status", value: "Nope" },
        { row: 7, column: "estimate", problem: "number", value: "abc" },
      ],
    });
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await ops()).toEqual([]);

    const result = await s.imports.commit(PROJECT, CSV, MAPPING);
    expect(result).toMatchObject({ created: 2, undoUntil: new Date(1000 + 10 * 60_000).toISOString() });
    const rows = (await rowsOf("projectTasks")).sort((a, b) => a.order - b.order);
    expect(rows.map((row) => [row.title, row.statusId, row.due, row.estimateHours, row.phaseId])).toEqual([
      ["Write docs", "todo", "2026-11-01", 2.5, null],
      ["Ship", "done", null, null, null],
    ]);
    expect(await personal(rows[1]!.id)).toMatchObject({ status: "done", scope: "project" });
    expect(await personal(rows[0]!.id)).toMatchObject({ durationMinutes: 150, date: "2026-11-01" });
    expect((await ops()).sort()).toEqual(rows.flatMap((row) => [`projectTask:create:${row.id}`, `task:create:${row.id}`]).sort());
  });

  it("refuses a missing title mapping, an empty file and a file with nothing ready, writing nothing", async () => {
    const s = setup();
    expect(await rejection(s.imports.dryRun(PROJECT, CSV, { ...MAPPING, title: null }))).toMatchObject({ code: "invalid", message: "map-title" });
    expect(await rejection(s.imports.inspect(PROJECT, ""))).toMatchObject({ message: "empty-csv" });
    expect(await rejection(s.imports.commit(PROJECT, "Title\n,\n x ".replace(" x ", ""), { title: 0, status: null, assignee: null, due: null, estimate: null }))).toMatchObject({ message: "nothing-to-import" });
    expect(await ops()).toEqual([]);
  });

  it("commit is atomic: a failure while writing rolls back every row, projection and op", async () => {
    const s = setup();
    const original = db.outbox.add.bind(db.outbox);
    let calls = 0;
    // Fail on the last outbox row of four (two tasks x two ops).
    const add = vi.spyOn(db.outbox, "add").mockImplementation(((...args: Parameters<typeof original>) => (++calls === 4 ? Promise.reject(new Error("disk full")) : original(...args))) as never);
    await expect(s.imports.commit(PROJECT, CSV, MAPPING)).rejects.toBeDefined();
    add.mockRestore();
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await rowsOf("tasks")).toEqual([]);
    expect(await rowsOf("projectImportBatches")).toEqual([]);
    expect(await ops()).toEqual([]);
  });

  it("undo removes the batch (both sides, tombstones) inside the window and refuses after it", async () => {
    const s = setup();
    const { batchId } = await s.imports.commit(PROJECT, CSV, MAPPING);
    const created = (await rowsOf("projectTasks")).map((row) => row.id);
    await s.imports.undo(PROJECT, batchId);
    expect(await rowsOf("projectTasks")).toEqual([]);
    expect(await rowsOf("tasks")).toEqual([]);
    expect((await rowsOf("projectTaskTombstones")).map((row) => row.reason)).toEqual(["import-undo", "import-undo"]);
    expect((await ops()).filter((op) => op.includes(":delete:")).length).toBe(created.length * 2);
    expect(await rejection(s.imports.undo(PROJECT, batchId))).toMatchObject({ code: "not-found" });

    const late = await s.imports.commit(PROJECT, CSV, MAPPING);
    await db.table("projectImportBatches").update(late.batchId, { undoUntil: 10 });
    expect(await rejection(s.imports.undo(PROJECT, late.batchId))).toMatchObject({ code: "conflict" });
    expect(await rowsOf("projectTasks")).toHaveLength(2);
  });
});

describe("readers tolerate projection rows", () => {
  it("lists, counts and finds projections through repos/tasks; a projection is never a recurrence master", async () => {
    const s = setup();
    const task = await makeTask(s);
    const list = await s.tasks.list({ view: "all" });
    expect(list.map((item) => item.id)).toEqual([task.id]);
    expect(list[0]).toMatchObject({ scope: "project", project: "Website" });
    expect((await s.tasks.get(task.id))?.title).toBe("Write spec");
    expect(await s.tasks.counts({})).toBeDefined();
  });
});

describe("recurrence", () => {
  const daily = { version: 1 as const, startDate: "2026-10-10", endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] };

  it("Repeat on a projection through the Tasks repository is refused and writes nothing", async () => {
    const s = setup();
    const task = await makeTask(s);
    const before = await ops();
    expect(await rejection(s.tasks.update(task.id, { recurring: true }))).toMatchObject({ code: "invalid" });
    expect(await ops()).toEqual(before);
    expect(await rowsOf("taskRecurrences")).toEqual([]);
  });

  it("series.create on a projection is refused", async () => {
    const s = setup();
    const task = await makeTask(s);
    expect(await rejection(createLocalTaskRecurrences(db, context()).create({ taskId: task.id, definition: daily }))).toMatchObject({ code: "invalid" });
    expect(await rowsOf("taskRecurrences")).toEqual([]);
  });
});

describe("extras wiring (lane C hooks)", () => {
  it("Personal completion logs project activity inside the Tasks transaction; remap moves tasks with ops", async () => {
    const ctx = context();
    const extras = createProjectTaskExtras();
    const part = createProjectTaskCoupling(db, ctx, extras);
    const tasks = createLocalTasksRepository(db, { today: () => TODAY, now: () => NOW, clock: () => 1000, newId: () => `pid-${(ids += 1)}`, coupling: composeTaskCoupling(part) });
    const slots = createProjectTaskSlots(db, ctx, undefined, extras);
    await db.table("projectPhases").put({ id: "ph1", projectId: PROJECT, name: "Plan", start: null, end: null, position: 0, rev: 1, updatedAt: 1 });
    const task = await slots.projectTasks.create(PROJECT, { title: "T", phaseId: "ph1" });
    expect(await rejection(slots.projectTasks.create(PROJECT, { title: "T", phaseId: "nope" }))).toMatchObject({ code: "not-found" });
    await tasks.setDone(task.id, true);
    expect((await rowsOf("projectActivity")).map((row) => row.kind)).toEqual(["completed"]);
    expect((await ops()).filter((op) => op.startsWith("projectActivity"))).toHaveLength(0) // device-local feed row: no outbox op (matrix A3-022);
  });
});

describe("workflow remap seam", () => {
  it("moves tasks of a removed status with one op each and the projection follows", async () => {
    const s = setup();
    const a = await makeTask(s, { title: "A" });
    await s.projectTasks.transition(PROJECT, a.id, "in-progress", 1);
    const before = await ops();
    const moved = await writeAtomic(db, PROJECT_TASK_TX_TABLES(db), (_tx, emit) => remapProjectTaskStatusesInTx(db, context(), PROJECT, { "in-progress": "done" }, emit));
    expect(moved).toBe(1);
    expect((await ops()).slice(before.length)).toEqual(["projectTask:update:id-1@2", "task:update:id-1@1"]);
    expect(await personal(a.id)).toMatchObject({ status: "done" });
  });
});
