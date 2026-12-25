import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import { makeRepoContext } from "../../shared/context";
import { createProjectTaskSlots, createProjectWorkTaskMethods } from "./index";

const PROJECT = "p1";
const NOW = "2026-10-13T14:35:00+03:30";
let counter = 0;
let ids = 0;
let db: LocalDb;

const WORKFLOW = {
  version: 2,
  statuses: [
    { id: "todo", name: "To do", key: "todo", category: "todo" },
    { id: "done", name: "Done", key: "done", category: "done" },
  ],
  transitions: { todo: ["done"], done: ["todo"] },
};

function setup() {
  const ctx = makeRepoContext({ today: () => "2026-10-13", now: () => NOW, clock: () => 1000, newId: () => `id-${(ids += 1)}` });
  return { ...createProjectTaskSlots(db, ctx), work: createProjectWorkTaskMethods(db, ctx) as Required<ReturnType<typeof createProjectWorkTaskMethods>> };
}
const ops = async () => (await listOutbox(db)).map((op) => `${op.entityType}:${op.op}:${op.entityId}${op.baseRev !== undefined ? `@${op.baseRev}` : ""}`);
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-pwork-${counter}`);
  await db.table("projects").put({ id: PROJECT, name: "Site", key: "S", rev: 1, updatedAt: 1, status: "active" });
  await db.table("projectWorkflows").put({ projectId: PROJECT, rev: 1, updatedAt: 1, workflow: WORKFLOW });
  await db.table("projectFields").bulkPut([
    { id: "f-note", projectId: PROJECT, position: 0, rev: 1, updatedAt: 1, field: { id: "f-note", name: "Note", type: "text", appliesTo: ["tasks"], required: false } },
    { id: "f-size", projectId: PROJECT, position: 1, rev: 1, updatedAt: 1, field: { id: "f-size", name: "Size", type: "single-select", options: ["S", "M"], appliesTo: ["tasks"], required: false } },
    { id: "f-pts", projectId: PROJECT, position: 2, rev: 1, updatedAt: 1, field: { id: "f-pts", name: "Points", type: "number", min: 0, max: 100, appliesTo: ["tasks"], required: false } },
  ]);
});

describe("task-level project work methods", () => {
  it("checklist: rows and ops with baseRev, validation, rollback on a failing outbox", async () => {
    const s = setup();
    const task = await s.projectTasks.create(PROJECT, { title: "T", phaseId: "ph" });
    let state = await s.work.addChecklistItem(PROJECT, task.id, " first ");
    expect(state).toMatchObject({ revision: 1, done: 0, total: 1, items: [{ title: "first", completed: false }] });
    const itemId = state.items[0]!.id;
    state = await s.work.updateChecklistItem(PROJECT, task.id, itemId, { completed: true });
    expect(state).toMatchObject({ revision: 2, done: 1 });
    expect((await ops()).filter((op) => op.startsWith("projectTaskChecklist"))).toEqual([`projectTaskChecklist:create:${task.id}`, `projectTaskChecklist:update:${task.id}@1`]);
    expect(await rejection(s.work.addChecklistItem(PROJECT, task.id, "  "))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.work.updateChecklistItem(PROJECT, task.id, "ghost", { completed: true }))).toMatchObject({ code: "not-found" });
    const before = await ops();
    vi.spyOn(db.outbox, "add").mockRejectedValueOnce(new Error("disk full"));
    await expect(s.work.removeChecklistItem(PROJECT, task.id, itemId)).rejects.toBeDefined();
    expect(await ops()).toEqual(before);
    expect((await s.work.checklist(PROJECT, task.id)).total).toBe(1);
    expect((await s.work.removeChecklistItem(PROJECT, task.id, itemId)).total).toBe(0);
  });

  it("work logs feed detail.loggedHours; void keeps the row and drops the hours", async () => {
    const s = setup();
    const task = await s.projectTasks.create(PROJECT, { title: "T", phaseId: "ph" });
    expect(await rejection(s.work.addWorkLog(PROJECT, task.id, { startedAt: "2026-10-13T10:00:00Z", endedAt: "2026-10-13T09:00:00Z" }))).toMatchObject({ code: "invalid" });
    const logs = await s.work.addWorkLog(PROJECT, task.id, { startedAt: "2026-10-13T08:00:00Z", endedAt: "2026-10-13T09:30:00Z" });
    expect(logs).toMatchObject([{ seconds: 5400, voided: false, mine: true, revision: 1 }]);
    expect((await s.taskDetails.get(PROJECT, task.id)).loggedHours).toBe(1.5);
    const voided = await s.work.voidWorkLog(PROJECT, task.id, logs[0]!.id);
    expect(voided[0]).toMatchObject({ voided: true, revision: 2 });
    expect((await s.taskDetails.get(PROJECT, task.id)).loggedHours).toBe(0);
    expect((await ops()).filter((op) => op.startsWith("projectTaskWorkLog"))).toEqual([`projectTaskWorkLog:create:${logs[0]!.id}`, `projectTaskWorkLog:update:${logs[0]!.id}@1`]);
  });

  it("field values: typed validation, detail.customFields, search, private text not in ops", async () => {
    const s = setup();
    const a = await s.projectTasks.create(PROJECT, { title: "A", phaseId: "ph" });
    const b = await s.projectTasks.create(PROJECT, { title: "B", phaseId: "ph" });
    expect(await rejection(s.work.setFieldValue(PROJECT, a.id, "f-size", "XL"))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.work.setFieldValue(PROJECT, a.id, "f-pts", "500"))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.work.setFieldValue(PROJECT, a.id, "nope", "x"))).toMatchObject({ code: "not-found" });
    await s.work.setFieldValue(PROJECT, a.id, "f-note", "secret words");
    await s.work.setFieldValue(PROJECT, a.id, "f-pts", "7");
    await s.work.setFieldValue(PROJECT, b.id, "f-pts", "70");
    const fields = await s.work.setFieldValue(PROJECT, a.id, "f-size", "M");
    expect(fields.fields.map((f) => [f.name, f.kind, f.value])).toEqual([["Note", "TEXT", "secret words"], ["Size", "SINGLE_SELECT", "M"], ["Points", "NUMBER", "7"]]);
    const labels = (await s.taskDetails.get(PROJECT, a.id)).customFields.map((item) => item.label).sort();
    expect(labels).toEqual(["Note", "Points", "Size"]);
    expect((await s.work.searchByField(PROJECT, { fieldId: "f-pts", operator: "GT", value: "10" })).map((hit) => hit.id)).toEqual([b.id]);
    expect(JSON.stringify(await listOutbox(db))).not.toContain("secret words");
    const before = await ops();
    await s.work.setFieldValue(PROJECT, a.id, "f-pts", "7");
    expect(await ops()).toEqual(before);
    await s.work.setFieldValue(PROJECT, a.id, "f-pts", null);
    expect((await ops()).at(-1)).toBe(`projectTaskFieldValue:delete:${a.id}:f-pts@1`);
  });

  it("comment edit keeps versions, delete tombstones, both with baseRev and no body in ops", async () => {
    const s = setup();
    const task = await s.projectTasks.create(PROJECT, { title: "T", phaseId: "ph" });
    const comment = await s.comments.add(PROJECT, task.id, "one");
    await s.work.editComment(PROJECT, task.id, comment.id, "two");
    expect((await s.work.commentHistory(PROJECT, task.id, comment.id)).map((v) => [v.revision, v.body])).toEqual([[1, "one"], [2, "two"]]);
    expect((await s.taskDetails.get(PROJECT, task.id)).comments[0]!.body).toBe("two");
    await s.work.deleteComment(PROJECT, task.id, comment.id);
    expect((await ops()).filter((op) => op.startsWith("projectTaskComment"))).toEqual([`projectTaskComment:create:${comment.id}`, `projectTaskComment:update:${comment.id}@1`, `projectTaskComment:delete:${comment.id}@2`]);
    expect(JSON.stringify(await listOutbox(db))).not.toMatch(/"two"|"one"/);
    expect(await db.table("tombstones").get(comment.id)).toMatchObject({ entityType: "projectTaskComment" });
    expect(await rejection(s.work.editComment(PROJECT, task.id, comment.id, "x"))).toMatchObject({ code: "not-found" });
  });

  it("workflow state is read-only truth; approvals, history and goal links are refused", async () => {
    const s = setup();
    const task = await s.projectTasks.create(PROJECT, { title: "T", phaseId: "ph" });
    expect(await s.work.workflowOf(PROJECT, task.id)).toEqual({ binding: { workflowId: PROJECT, version: 2, stateId: "todo", stateLabel: "To do" }, moveTo: null, approvals: [] });
    expect(await s.work.bindToLatest(PROJECT, task.id)).toMatchObject({ moveTo: null });
    for (const call of [s.work.decideApproval(PROJECT, task.id, "a", "approve"), s.work.history(PROJECT, task.id), s.work.linkGoal(PROJECT, "g", task.id)]) expect(await rejection(call)).toBeInstanceOf(LocalUnavailableError);
    expect((await s.work.activity(PROJECT, task.id)).map((e) => e.action)).toEqual(["task.created"]);
  });

  it("archived Project refuses these writes", async () => {
    const s = setup();
    const task = await s.projectTasks.create(PROJECT, { title: "T", phaseId: "ph" });
    await db.table("projects").update(PROJECT, { status: "archived" });
    expect(await rejection(s.work.addChecklistItem(PROJECT, task.id, "x"))).toMatchObject({ code: "forbidden" });
    expect(await rejection(s.work.setFieldValue(PROJECT, task.id, "f-note", "x"))).toMatchObject({ code: "forbidden" });
  });
});
