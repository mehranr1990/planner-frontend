import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectWorkflow } from "@/data/project-domain";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, writeAtomic, type LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import { makeRepoContext } from "../../shared/context";
import { LOCAL_PERSON } from "../core/rows";
import {
  createProjectExtraSlots,
  createProjectTaskExtras,
  logProjectActivityInTx,
  PROJECT_ACTIVITY_TABLES,
  PROJECT_EXTRAS_SEED_TABLES,
  PROJECT_SLOTS_EXTRAS,
  seedPhasesInTx,
  computeProjectKpis,
} from "./index";

const TODAY = "2026-10-13";
const ME = LOCAL_PERSON.id;

let counter = 0;
let ids = 0;
let tick = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const pad = (n: number) => String(n % 60).padStart(2, "0");
const context = () =>
  makeRepoContext({
    today: () => TODAY,
    now: () => `2026-10-13T10:${pad(Math.floor(tick / 60))}:${pad(tick)}+03:30`,
    clock: () => (tick += 1) + 1_000,
    newId: () => `id-${(ids += 1)}`,
  });
const ctx = context();

const workflow: ProjectWorkflow = {
  version: 1,
  statuses: [
    { id: "todo", name: "To do", category: "todo" },
    { id: "doing", name: "Doing", category: "active" },
    { id: "blocked", name: "Blocked", category: "blocked" },
    { id: "done", name: "Done", category: "done" },
    { id: "cancel", name: "Canceled", category: "canceled" },
  ],
  transitions: {},
};

function slots(target: LocalDb = db) {
  return createProjectExtraSlots(target, ctx);
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  tick = 0;
  db = await openLocalDb(`acct-extras-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
  await db.table("projects").bulkPut([
    { id: "p1", rev: 1, updatedAt: 1, status: "active", name: "Alpha", key: "ALP", startDate: "2026-09-01", endDate: "2026-12-01", capacityHours: 30 },
    { id: "pa", rev: 1, updatedAt: 1, status: "archived", name: "Old", key: "OLD", startDate: null, endDate: null, capacityHours: null },
    { id: "pd", rev: 1, updatedAt: 1, status: "active", deletedAt: 5, name: "Gone", key: "GON", startDate: null, endDate: null, capacityHours: null },
  ]);
  for (const projectId of ["p1", "pa", "pd"]) await db.table("projectWorkflows").put({ projectId, rev: 1, updatedAt: 1, workflow });
});

afterEach(() => {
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

const taskRow = (over: Record<string, unknown> & { id: string }) => ({
  projectId: "p1",
  title: over.id,
  statusId: "todo",
  phaseId: null,
  milestoneId: null,
  assignees: [{ person: LOCAL_PERSON, state: "accepted" }],
  priority: null,
  due: null,
  start: null,
  estimateHours: null,
  order: 0,
  createdAt: "2026-10-01T09:00:00+03:30",
  rev: 1,
  updatedAt: 1,
  modifiedAt: "2026-10-01T09:00:00+03:30",
  ...over,
});

const opsOf = async () => (await listOutbox(db)).map((op) => `${op.entityType}:${op.op}:${op.baseRev ?? "-"}`);
const snapshot = async () => ({
  tables: await Promise.all(["projectPhases", "projectMilestones", "projectRisks", "projectRiskHistory", "projectActivity", "projectGoals", "tombstones"].map((name) => db.table(name).toArray())),
  outbox: await listOutbox(db),
});

describe("slots and the phase seam", () => {
  it("exports the slot tuple and a factory for every slot", () => {
    const made = slots();
    expect(Object.keys(made).sort()).toEqual([...PROJECT_SLOTS_EXTRAS].sort());
  });

  it("seedPhasesInTx writes ordered rows and one create op each inside the caller's transaction, and rolls back with it", async () => {
    const seeded = await writeAtomic(db, PROJECT_EXTRAS_SEED_TABLES(db), (_tx, emit) =>
      seedPhasesInTx(db, ctx, "p1", [{ name: "Plan" }, { id: "fixed", name: "Build", start: "2026-10-01", end: "2026-10-20" }], emit),
    );
    expect(seeded).toEqual([{ id: "id-1", name: "Plan" }, { id: "fixed", name: "Build" }]);
    expect((await db.table("projectPhases").orderBy("id").toArray()).map((r) => [r.id, r.name, r.position, r.rev, r.start, r.end])).toEqual([
      ["fixed", "Build", 1, 1, "2026-10-01", "2026-10-20"],
      ["id-1", "Plan", 0, 1, null, null],
    ]);
    const ops = await listOutbox(db);
    expect(ops.map((op) => [op.entityType, op.entityId, op.op])).toEqual([["projectPhase", "id-1", "create"], ["projectPhase", "fixed", "create"]]);
    expect(ops[0]!.payload).toEqual({ id: "id-1", projectId: "p1", name: "Plan", start: null, end: null, position: 0 });

    const before = await snapshot();
    await expect(
      writeAtomic(db, PROJECT_EXTRAS_SEED_TABLES(db), async (_tx, emit) => {
        await seedPhasesInTx(db, ctx, "p1", [{ name: "More" }], emit);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await snapshot()).toEqual(before);
  });
});

describe("milestones and phases", () => {
  it("create, update with revision, reached milestone logs one activity row, delete leaves a tombstone", async () => {
    const { milestones, activity } = slots();
    const phase = await milestones.createPhase("p1", { name: "Build", start: "2026-10-01", end: "2026-10-31" });
    expect(phase).toMatchObject({ name: "Build", progress: null, done: false, behindDays: null });
    const milestone = await milestones.createMilestone("p1", { title: "Alpha", phaseId: phase.id, due: "2026-10-20" });
    expect(milestone).toMatchObject({ title: "Alpha", due: "2026-10-20", done: false, tasksLeft: 0, revision: 1 });
    expect(await opsOf()).toEqual(["projectPhase:create:-", "projectMilestone:create:-"]);

    const stale = await rejection(milestones.updateMilestone("p1", milestone.id, { title: "x" }, 7));
    expect(stale).toMatchObject({ code: "conflict" });
    expect(await opsOf()).toHaveLength(2);

    const done = await milestones.updateMilestone("p1", milestone.id, { done: true }, 1);
    expect(done).toMatchObject({ done: true, revision: 2 });
    expect((await opsOf()).slice(2)).toEqual(["projectMilestone:update:1", "projectActivity:create:-"]);
    const log = await activity.list("p1");
    expect(log).toEqual([{ id: expect.any(String), kind: "milestone", actor: LOCAL_PERSON, at: expect.any(String), title: "Alpha", due: "2026-10-20" }]);
    const payload = (await listOutbox(db)).at(-1)!.payload as Record<string, unknown>;
    expect(payload).not.toHaveProperty("title");
    expect(payload).toMatchObject({ kind: "milestone", due: "2026-10-20", projectId: "p1" });

    // Reopening and reaching again is a second real event; a milestone without a day is never logged.
    const undated = await milestones.createMilestone("p1", { title: "Someday", phaseId: null, due: null });
    await milestones.updateMilestone("p1", undated.id, { done: true }, 1);
    expect(await activity.list("p1")).toHaveLength(1);

    await milestones.deleteMilestone("p1", undated.id);
    expect(await db.table("projectMilestones").get(undated.id)).toBeUndefined();
    expect(await db.table("tombstones").get(undated.id)).toMatchObject({ entityType: "projectMilestone", rev: 2 });
    expect((await opsOf()).at(-1)).toBe("projectMilestone:delete:2");
  });

  it("reorderPhases updates only moved phases; deletePhase is blocked while tasks or milestones use it", async () => {
    const { milestones } = slots();
    const a = await milestones.createPhase("p1", { name: "A", start: null, end: null });
    const b = await milestones.createPhase("p1", { name: "B", start: null, end: null });
    const c = await milestones.createPhase("p1", { name: "C", start: null, end: null });
    const before = (await opsOf()).length;
    const order = await milestones.reorderPhases("p1", [a.id, c.id, b.id]);
    expect(order.map((p) => p.name)).toEqual(["A", "C", "B"]);
    expect((await opsOf()).slice(before)).toEqual(["projectPhase:update:1", "projectPhase:update:1"]);
    expect((await milestones.listPhases("p1")).map((p) => p.name)).toEqual(["A", "C", "B"]);
    expect(await rejection(milestones.reorderPhases("p1", [a.id, b.id]))).toMatchObject({ code: "invalid" });

    await db.table("projectTasks").put(taskRow({ id: "t1", phaseId: b.id }));
    const frozen = await snapshot();
    expect(await rejection(milestones.deletePhase("p1", b.id))).toMatchObject({ code: "conflict", message: "in-use" });
    expect(await snapshot()).toEqual(frozen);
    await milestones.deletePhase("p1", a.id);
    expect(await db.table("tombstones").get(a.id)).toMatchObject({ entityType: "projectPhase" });
    expect(await rejection(milestones.deletePhase("p1", a.id))).toMatchObject({ code: "not-found" });
  });

  it("phase and milestone rows count real tasks", async () => {
    const { milestones, risks } = slots();
    const phase = await milestones.createPhase("p1", { name: "Build", start: null, end: null });
    const m1 = await milestones.createMilestone("p1", { title: "M1", phaseId: phase.id, due: "2026-10-20" });
    const m2 = await milestones.createMilestone("p1", { title: "M2", phaseId: null, due: "2026-12-30" });
    await db.table("projectTasks").bulkPut([
      taskRow({ id: "a", phaseId: phase.id, milestoneId: m1.id, statusId: "done" }),
      taskRow({ id: "b", phaseId: phase.id, milestoneId: m1.id, statusId: "doing" }),
      taskRow({ id: "c", phaseId: phase.id, statusId: "cancel" }),
      taskRow({ id: "d", milestoneId: m2.id, statusId: "todo" }),
    ]);
    expect(await milestones.phaseRows("p1")).toEqual([{ phase: { id: phase.id, name: "Build", start: null, end: null, progress: 50, done: false, behindDays: null }, tasksDone: 1, tasksTotal: 2 }]);
    const rows = await milestones.milestoneRows("p1");
    // M1: due in 7 days with 1/2 done (not below half) -> next; M2: far away -> planned.
    expect(rows.map((r) => [r.milestone.title, r.status, r.tasksDone, r.tasksTotal])).toEqual([["M1", "next", 1, 2], ["M2", "planned", 0, 1]]);
    expect((await milestones.listMilestones("p1")).map((m) => [m.title, m.tasksLeft])).toEqual([["M1", 1], ["M2", 1]]);
    await risks.list("p1");
    const projectWork = slots().projectWork;
    const riskId = await projectWork.createRegisterItem("p1", { kind: "RISK", title: "Late", description: "", severity: "HIGH", mitigation: "", probability: 80 });
    await db.table("projectRisks").update(riskId, { milestoneId: m2.id });
    expect((await milestones.milestoneRows("p1")).find((r) => r.milestone.id === m2.id)!.status).toBe("risk");
    expect(await computeProjectKpis(db, ctx, "p1")).toMatchObject({ milestonesTotal: 2, milestonesDone: 0, nextMilestone: { id: m1.id, due: "2026-10-20" }, openRisks: 1, highRisks: 1, openTasks: 2 });
  });

  it("rolls back every row and op when the outbox write fails", async () => {
    const { milestones } = slots();
    const m = await milestones.createMilestone("p1", { title: "M", phaseId: null, due: "2026-10-20" });
    const before = await snapshot();
    const real = db.outbox.add.bind(db.outbox);
    let calls = 0;
    vi.spyOn(db.outbox, "add").mockImplementation(((row: never) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error("disk full")) : real(row);
    }) as never);
    await expect(milestones.updateMilestone("p1", m.id, { done: true }, 1)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });

  it("two connections updating the same milestone revision: one wins, the other conflicts and writes nothing", async () => {
    const db2 = new Dexie(dbNameFor(`acct-extras-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const one = slots();
    const two = slots(db2 as unknown as LocalDb);
    const m = await one.milestones.createMilestone("p1", { title: "M", phaseId: null, due: null });
    const results = await Promise.allSettled([
      one.milestones.updateMilestone("p1", m.id, { title: "A" }, 1),
      two.milestones.updateMilestone("p1", m.id, { title: "B" }, 1),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "conflict" });
    expect((await db.table("projectMilestones").get(m.id)).rev).toBe(2);
    expect((await opsOf()).filter((op) => op.startsWith("projectMilestone:update"))).toEqual(["projectMilestone:update:1"]);
    db2.close();
  });

  it("an archived Project cannot be written and a deleted one is neither read nor written", async () => {
    const { milestones, risks, activity } = slots();
    expect(await rejection(milestones.createPhase("pa", { name: "X", start: null, end: null }))).toMatchObject({ code: "forbidden" });
    expect(await rejection(milestones.createPhase("pd", { name: "X", start: null, end: null }))).toMatchObject({ code: "not-found" });
    expect(await rejection(milestones.listPhases("pd"))).toMatchObject({ code: "not-found" });
    expect(await rejection(risks.list("pd"))).toMatchObject({ code: "not-found" });
    expect(await rejection(activity.list("pd"))).toMatchObject({ code: "not-found" });
    expect(await milestones.listPhases("pa")).toEqual([]);
    expect(await listOutbox(db)).toEqual([]);
  });
});

describe("risks", () => {
  it("register item, update, close, convert: rows, history, codes and ops", async () => {
    const { projectWork, risks } = slots();
    const riskId = await projectWork.createRegisterItem("p1", { kind: "RISK", title: "Vendor slips", description: "secret text", severity: "MEDIUM", mitigation: "call them", probability: 50 });
    const created = await risks.get("p1", riskId);
    expect(created).toMatchObject({ code: "R-01", kind: "risk", severity: "medium", probability: "medium", probabilityPercent: 50, status: "open", open: true, revision: 1, mitigation: "call them", commentCount: 0, blocksTasks: 0 });
    const ops = await listOutbox(db);
    expect(ops.map((o) => `${o.entityType}:${o.op}`)).toEqual(["projectRisk:create", "projectRiskHistory:create"]);
    expect(ops[0]!.payload).not.toHaveProperty("mitigation");
    expect(ops[0]!.payload).not.toHaveProperty("description");
    expect(ops[0]!.payload).toMatchObject({ id: riskId, kind: "risk", severity: "medium", probabilityPercent: 50, seq: 1 });

    const updated = await risks.update("p1", riskId, { severity: "high", probabilityPercent: 90, status: "mitigating" }, 1);
    expect(updated).toMatchObject({ severity: "high", probability: "high", status: "mitigating", revision: 2 });
    expect((await risks.history("p1", riskId)).map((h) => [h.field, h.from, h.to])).toEqual(expect.arrayContaining([["created", undefined, undefined], ["severity", "medium", "high"], ["probability", "medium", "high"], ["status", "open", "mitigating"]]));
    expect(await rejection(risks.update("p1", riskId, { severity: "low" }, 1))).toMatchObject({ code: "conflict" });
    expect(await rejection(risks.update("p1", riskId, { ownerId: "somebody" }, 2))).toMatchObject({ code: "invalid" });

    const issue = await risks.convert("p1", riskId, 2);
    expect(issue).toMatchObject({ code: "I-01", kind: "issue", fromRiskId: riskId, fromRiskCode: "R-01", status: "open" });
    const source = await risks.get("p1", riskId);
    expect(source).toMatchObject({ status: "closed", closeReason: "became-issue", issueId: issue.id, issueCode: "I-01", revision: 3, open: false });
    expect((await risks.list("p1", { kind: "risk" })).map((r) => r.id)).toEqual([]);
    expect((await risks.list("p1", { open: true })).map((r) => r.id)).toEqual([issue.id]);

    expect(await rejection(risks.resolve("p1", issue.id, "  ", 1))).toMatchObject({ code: "invalid" });
    const resolved = await risks.resolve("p1", issue.id, "fixed", 1);
    expect(resolved).toMatchObject({ status: "closed", closeReason: "resolved", closeNote: "fixed", revision: 2 });
    expect(await rejection(risks.close("p1", issue.id, { reason: "accepted" }, 2))).toMatchObject({ code: "invalid" });
    expect(await rejection(risks.get("p1", "nope"))).toMatchObject({ code: "not-found" });
  });

  it("comments keep their text out of the outbox; deleting a register item removes its history and comments with tombstones", async () => {
    const { projectWork, risks } = slots();
    const id = await projectWork.createRegisterItem("p1", { kind: "ISSUE", title: "Broken", description: "", severity: "LOW", mitigation: "", probability: null });
    const issueDto = await risks.get("p1", id);
    expect(issueDto).toMatchObject({ code: "I-01", kind: "issue" });
    expect(issueDto).not.toHaveProperty("probability");
    const comment = await risks.addComment("p1", id, "  hello  ");
    expect(comment).toMatchObject({ body: "hello", author: LOCAL_PERSON });
    expect((await listOutbox(db)).at(-1)!.payload).toEqual({ id: comment.id, projectId: "p1", riskId: id, at: expect.any(String), authorId: ME });
    expect((await risks.get("p1", id)).commentCount).toBe(1);
    await projectWork.addRegisterChecklistItem("p1", id, "step one");
    const item = (await risks.get("p1", id)).checklist![0]!;
    const ticked = await risks.setChecklistItem("p1", id, item.id, { done: true }, 2);
    expect(ticked.checklist![0]).toMatchObject({ done: true, doneOn: TODAY });
    await projectWork.removeRegisterChecklistItem("p1", id, item.id);
    expect((await risks.get("p1", id)).checklist).toEqual([]);

    await projectWork.deleteRegisterItem("p1", id);
    expect(await db.table("projectRisks").count()).toBe(0);
    expect(await db.table("projectRiskHistory").count()).toBe(0);
    expect(await db.table("projectRiskComments").count()).toBe(0);
    expect((await db.table("tombstones").toArray()).map((t) => t.entityType).sort()).toEqual(["projectRisk", "projectRiskComment", "projectRiskHistory"]);
    expect(await rejection(risks.addComment("p1", id, "x"))).toMatchObject({ code: "not-found" });
    expect(await rejection(risks.addComment("p1", id, " "))).toMatchObject({ code: "invalid" });
  });

  it("a risk of another Project is not found", async () => {
    const { projectWork, risks } = slots();
    await db.table("projects").put({ id: "p2", rev: 1, updatedAt: 1, status: "active", name: "B", key: "BBB" });
    const id = await projectWork.createRegisterItem("p1", { kind: "RISK", title: "X", description: "", severity: "LOW", mitigation: "", probability: 10 });
    expect(await rejection(risks.get("p2", id))).toMatchObject({ code: "not-found" });
    expect(await rejection(risks.update("p2", id, { title: "y" }, 1))).toMatchObject({ code: "not-found" });
  });
});

describe("goals", () => {
  it("create, update, link to a milestone; description never reaches the outbox", async () => {
    const { projectGoals, milestones } = slots();
    const m = await milestones.createMilestone("p1", { title: "M", phaseId: null, due: null });
    const goal = await projectGoals.create("p1", { title: "Ship", horizon: "SHORT_TERM", description: "private plan", milestoneId: m.id });
    expect(goal).toEqual({ id: expect.any(String), title: "Ship", horizon: "SHORT_TERM", description: "private plan", status: "PLANNED", progress: 0, milestoneId: m.id });
    expect((await listOutbox(db)).at(-1)!.payload).not.toHaveProperty("description");
    expect(await projectGoals.update("p1", goal.id, { status: "ACTIVE", progress: 40 })).toMatchObject({ status: "ACTIVE", progress: 40 });
    expect(await rejection(projectGoals.update("p1", goal.id, { progress: 101 }))).toMatchObject({ code: "invalid" });
    await projectGoals.setMilestone("p1", goal.id, null);
    expect((await projectGoals.list("p1"))[0]).toMatchObject({ milestoneId: null, progress: 40 });
    expect(await rejection(projectGoals.setMilestone("p1", goal.id, "nope"))).toMatchObject({ code: "not-found" });
    expect((await opsOf()).slice(-2)).toEqual(["projectGoal:update:1", "projectGoal:update:2"]);
    // A goal linked to a milestone blocks its deletion.
    await projectGoals.setMilestone("p1", goal.id, m.id);
    expect(await rejection(milestones.deleteMilestone("p1", m.id))).toMatchObject({ code: "conflict" });
  });
});

describe("activity", () => {
  it("only recorded events exist; callers write them inside their own transaction; newest first with limit", async () => {
    const { activity } = slots();
    expect(await activity.list("p1")).toEqual([]);
    await writeAtomic(db, PROJECT_ACTIVITY_TABLES(db), async (_tx, emit) => {
      await logProjectActivityInTx(db, ctx, "p1", { kind: "completed", task: "Write" }, emit);
      await logProjectActivityInTx(db, ctx, "p1", { kind: "moved", task: "Write", status: "doing" });
    });
    // The second entry had no emit: a local row only.
    expect(await opsOf()).toEqual(["projectActivity:create:-"]);
    const list = await activity.list("p1");
    expect(list.map((a) => a.kind)).toEqual(["moved", "completed"]);
    expect(await activity.list("p1", { limit: 1 })).toHaveLength(1);
    expect(await activity.list("pa")).toEqual([]);
    expect(await db.table("projectActivity").where("projectId").equals("p1").count()).toBe(2);
  });

  it("task extras phase / milestone checks, default phase and milestone move", async () => {
    const { milestones } = slots();
    const hooks = createProjectTaskExtras();
    expect(await hooks.defaultPhaseId(db, "p1")).toBeNull();
    const a = await milestones.createPhase("p1", { name: "A", start: null, end: null });
    const b = await milestones.createPhase("p1", { name: "B", start: null, end: null });
    await db.table("projectTasks").put(taskRow({ id: "t", phaseId: a.id, statusId: "done" }));
    expect(await hooks.defaultPhaseId(db, "p1")).toBe(b.id);
    expect(await hooks.phaseExists(db, "p1", a.id)).toBe(true);
    expect(await hooks.phaseExists(db, "p2", a.id)).toBe(false);
    const m = await milestones.createMilestone("p1", { title: "M", phaseId: null, due: "2026-10-20" });
    expect(await hooks.milestoneExists(db, "p1", m.id)).toBe(true);
    await writeAtomic(db, [db.table("projectMilestones")], (_tx, emit) => hooks.moveMilestone(db, ctx, "p1", m.id, "2026-10-25", 1, emit));
    expect(await hooks.milestones(db, "p1")).toEqual([{ id: m.id, title: "M", due: "2026-10-25", rev: 2 }]);
    await expect(writeAtomic(db, [db.table("projectMilestones")], (_tx, emit) => hooks.moveMilestone(db, ctx, "p1", m.id, "2026-10-26", 1, emit))).rejects.toMatchObject({ cause: { code: "conflict" } });
  });
});

describe("statistics from real rows", () => {
  const T = (day: string, time = "10:00:00") => `${day}T${time}+03:30`;
  beforeEach(async () => {
    await db.table("projectTasks").bulkPut([
      taskRow({ id: "t1", statusId: "done", due: "2026-10-08", createdAt: T("2026-09-28"), startedAt: T("2026-10-05"), completedAt: T("2026-10-07") }),
      taskRow({ id: "t2", statusId: "done", due: "2026-10-09", createdAt: T("2026-10-02"), startedAt: T("2026-10-09"), completedAt: T("2026-10-12") }),
      taskRow({ id: "t3", statusId: "done", due: "2026-10-01", createdAt: T("2026-09-20") }),
      taskRow({ id: "t4", statusId: "todo", due: "2026-10-12", createdAt: T("2026-10-01"), estimateHours: 4 }),
      taskRow({ id: "t5", statusId: "blocked", due: "2026-10-11", createdAt: T("2026-10-12"), estimateHours: 2 }),
      taskRow({ id: "t6", statusId: "cancel", createdAt: T("2026-10-03") }),
      { ...taskRow({ id: "t7" }), createdAt: undefined },
    ]);
  });

  it("exact KPIs, burn-up, throughput and completeness flags", async () => {
    const summary = await slots().reports.summary("p1", { range: "4w", weekStartsOn: 6 });
    expect(summary.kpis).toEqual({ done: 3, total: 7, onTime: 1, doneWithDue: 2, cycleMedianDays: 2.5, cycleSample: 2, overdue: 2, overdueBlocked: 1 });
    expect(summary.weeks).toEqual(["2026-09-19", "2026-09-26", "2026-10-03", "2026-10-10"]);
    expect(summary.throughput).toEqual([0, 0, 1, 1]);
    expect(summary.doneCumulative).toEqual([0, 0, 1, 2]);
    expect(summary.scope).toEqual([2, 5, 6, 7]);
    expect(summary.byStatus).toEqual([{ statusId: "todo", count: 2 }, { statusId: "doing", count: 0 }, { statusId: "blocked", count: 1 }, { statusId: "done", count: 3 }, { statusId: "cancel", count: 1 }]);
    expect(summary.byAssignee).toEqual([{ person: LOCAL_PERSON, done: 3 }]);
    expect(summary.enoughData).toBe(true);
    expect((summary as unknown as { completeness: unknown }).completeness).toEqual({
      complete: false,
      tasksWithoutCreatedAt: 1,
      doneWithoutCompletedAt: 1,
      doneWithoutStartedAt: 1,
      doneWithDueNotJudged: 1,
      projectStartKnown: true,
    });
    // No health score anywhere.
    expect(JSON.stringify(summary)).not.toMatch(/health|score/i);
  });

  it("an empty Project reports no data, not a score", async () => {
    await db.table("projectTasks").clear();
    const summary = await slots().reports.summary("p1", { range: "12w", weekStartsOn: 6 });
    expect(summary.kpis).toEqual({ done: 0, total: 0, onTime: 0, doneWithDue: 0, cycleMedianDays: null, cycleSample: 0, overdue: 0, overdueBlocked: 0 });
    expect(summary.enoughData).toBe(false);
    expect((summary as unknown as { completeness: { complete: boolean } }).completeness.complete).toBe(true);
  });

  it("health is counts only (state UNKNOWN); KPIs and export come from the same rows", async () => {
    const { projectWork, reports } = slots();
    expect(await projectWork.health("p1")).toEqual({
      state: "UNKNOWN",
      advisory: true,
      asOf: expect.any(String),
      reasons: [],
      eligibleTasks: 6,
      completedTasks: 3,
      overdueTasks: 2,
      blockedTasks: 1,
      progressPercent: 50,
      endDate: "2026-12-01",
    });
    expect(await computeProjectKpis(db, ctx, "p1")).toMatchObject({ openTasks: 3, overdueTasks: 2, oldestOverdueDays: 2, dueThisWeek: 2 });
    const csv = await (await reports.exportTasks("p1", "csv")).text();
    expect(csv.split("\r\n")[0]).toBe("id,title,status,done,phaseId,milestoneId,priority,start,due,estimateHours,createdAt,startedAt,completedAt");
    expect(csv.split("\r\n")).toHaveLength(8);
    const json = JSON.parse(await (await reports.exportTasks("p1", "json")).text()) as { id: string; status: string }[];
    expect(json.find((r) => r.id === "t5")!.status).toBe("Blocked");
  });
});

describe("workload, capacity, assignments, calendar", () => {
  beforeEach(async () => {
    await db.table("projectTasks").bulkPut([
      taskRow({ id: "t4", statusId: "todo", due: "2026-10-12", estimateHours: 4 }),
      taskRow({ id: "t5", statusId: "blocked", due: "2026-10-11", estimateHours: 2 }),
      taskRow({ id: "t7", statusId: "todo" }),
      taskRow({ id: "t8", statusId: "todo", due: "2026-10-12", estimateHours: 3, assignees: [] }),
      taskRow({ id: "done", statusId: "done", due: "2026-10-12", estimateHours: 9 }),
    ]);
  });

  it("workload week card and grid use only this person's open estimates", async () => {
    const { workload } = slots();
    expect(await workload.week("p1")).toEqual([{ person: LOCAL_PERSON, hours: 6, capacity: 30 }]);
    const grid = await workload.byWeek("p1", { from: "2026-10-13", weeks: 2 });
    expect(grid.weeks).toEqual(["2026-10-10", "2026-10-17"]);
    expect(grid.rows).toHaveLength(1);
    expect(grid.rows[0]).toMatchObject({ role: "owner", capacity: 30, unestimated: 1 });
    expect(grid.rows[0]!.cells[0]).toEqual({ hours: 6, count: 2, tasks: [{ taskId: "t4", title: "t4", statusId: "todo", hours: 4 }, { taskId: "t5", title: "t5", statusId: "blocked", hours: 2 }] });
    expect(grid.rows[0]!.cells[1]).toEqual({ hours: 0, count: 0, tasks: [] });
    expect(grid.unassigned).toEqual([{ tasks: 1, hours: 3, count: 1 }, { tasks: 0, hours: 0, count: 0 }]);
    const monthly = await workload.byPeriod("p1", { from: "2026-10-13", unit: "month", count: 1, calendar: "gregorian" });
    expect(monthly.periods).toEqual([{ start: "2026-10-01", end: "2026-10-31", weeks: 31 / 7 }]);
    expect(monthly.rows[0]!.cells[0]!.hours).toBe(6);
  });

  it("capacity: first save writes revision 2, a stale save conflicts, two tabs cannot both win, effective days use allocations", async () => {
    const { capacity, projectWork } = slots();
    const initial = await capacity.template("p1", ME);
    expect(initial).toEqual({ personId: ME, template: null, revision: 1 });
    const template = { timezone: "Asia/Tehran", effectiveFrom: "2026-10-01", weekdays: [null, 600, null, null, null, null, null] as (number | null)[] };

    const db2 = new Dexie(dbNameFor(`acct-extras-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const other = slots(db2 as unknown as LocalDb).capacity;
    const results = await Promise.allSettled([capacity.saveTemplate("p1", initial, template), other.saveTemplate("p1", initial, template)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "conflict" });
    db2.close();
    const saved = await capacity.template("p1", ME);
    expect(saved).toMatchObject({ revision: 2, template });
    expect(await opsOf()).toEqual(["projectCapacity:create:-"]);
    expect(await rejection(capacity.saveTemplate("p1", initial, null))).toMatchObject({ code: "conflict" });
    expect(await capacity.saveTemplate("p1", saved, null)).toEqual({ personId: ME, template: null, revision: 3 });
    expect((await opsOf()).at(-1)).toBe("projectCapacity:update:2");
    expect(await rejection(capacity.template("p1", "someone"))).toMatchObject({ code: "not-found" });
    expect(await rejection(capacity.saveTemplate("p1", { personId: ME, template: null, revision: 3 }, { ...template, weekdays: [1] }))).toMatchObject({ code: "invalid" });

    // Allocation: needs a live assignment, upserts per (task, day).
    await projectWork.saveAllocation("p1", { taskId: "t4", accessId: ME, date: "2026-10-12", plannedMinutes: 300 });
    await projectWork.saveAllocation("p1", { taskId: "t4", accessId: ME, date: "2026-10-12", plannedMinutes: 540 });
    expect(await rejection(projectWork.saveAllocation("p1", { taskId: "t8", accessId: ME, date: "2026-10-12", plannedMinutes: 30 }))).toMatchObject({ code: "invalid", message: "no-assignment" });
    expect(await rejection(projectWork.saveAllocation("p1", { taskId: "t4", accessId: "other", date: "2026-10-12", plannedMinutes: 30 }))).toMatchObject({ code: "not-found" });
    expect(await rejection(projectWork.saveAllocation("p1", { taskId: "t4", accessId: ME, date: "2026-10-12", plannedMinutes: 2000 }))).toMatchObject({ code: "invalid" });
    expect(await db.table("projectAllocations").count()).toBe(1);
    expect((await opsOf()).slice(-2)).toEqual(["projectAllocation:create:-", "projectAllocation:update:1"]);
    const days = await capacity.effective("p1", ME, { from: "2026-10-11", to: "2026-10-14", timezone: "Asia/Tehran" });
    // 10-11 Sunday, 10-12 Monday, 10-13 Tuesday: default 480 each (template removed).
    expect(days).toEqual([
      { date: "2026-10-11", capacityMinutes: 480, allocatedMinutes: 0, overbookedMinutes: 0, taskCount: 0, estimatedMinutes: 0, unknownEstimates: 0 },
      { date: "2026-10-12", capacityMinutes: 480, allocatedMinutes: 540, overbookedMinutes: 60, taskCount: 1, estimatedMinutes: 240, unknownEstimates: 0 },
      { date: "2026-10-13", capacityMinutes: 480, allocatedMinutes: 0, overbookedMinutes: 0, taskCount: 0, estimatedMinutes: 0, unknownEstimates: 0 },
    ]);
    expect((await projectWork.allocations("p1", { from: "2026-10-12", to: "2026-10-12" })).map((a) => [a.taskId, a.plannedMinutes, a.assignmentId])).toEqual([["t4", 540, `t4:${ME}`]]);
    const rows = await projectWork.workload("p1", { from: "2026-10-12", to: "2026-10-13" });
    expect(rows).toHaveLength(2);
    expect(rows![0]).toMatchObject({ accessId: ME, date: "2026-10-12", allocatedMinutes: 540, overbookedMinutes: 60 });
  });

  it("member assignments: self only, phase / milestone targets, revoke", async () => {
    const { projectWork, milestones } = slots();
    const phase = await milestones.createPhase("p1", { name: "Build", start: null, end: null });
    const list = await projectWork.assignMember("p1", { accessId: ME, target: { kind: "PHASE", id: phase.id } });
    expect(list).toEqual([{ id: expect.any(String), person: LOCAL_PERSON, accessId: ME, target: { kind: "PHASE", id: phase.id, name: "Build" }, revision: 1, revokedAt: null }]);
    expect(await rejection(projectWork.assignMember("p1", { accessId: ME, target: { kind: "PHASE", id: phase.id } }))).toMatchObject({ code: "conflict" });
    expect(await rejection(projectWork.assignMember("p1", { accessId: "other", target: { kind: "PHASE", id: phase.id } }))).toMatchObject({ code: "not-found" });
    expect(await rejection(projectWork.assignMember("p1", { accessId: ME, target: { kind: "SECTION", id: "s" } }))).toBeInstanceOf(LocalUnavailableError);
    const revoked = await projectWork.revokeMemberAssignment("p1", list[0]!.id);
    expect(revoked[0]).toMatchObject({ revision: 2, revokedAt: expect.any(String) });
    expect((await opsOf()).slice(-2)).toEqual(["projectMemberAssignment:create:-", "projectMemberAssignment:update:1"]);
    expect(await rejection(projectWork.revokeMemberAssignment("p1", list[0]!.id))).toMatchObject({ code: "invalid" });
  });

  it("listMine reads real self-assignments; collaboration-only methods and unbuilt work refuse", async () => {
    const { assignments, projectWork, calendar } = slots();
    const mine = await assignments.listMine("p1");
    expect(mine.pending).toEqual([]);
    expect(mine.open.map((t) => t.id).sort()).toEqual(["t4", "t5", "t7"]);
    for (const call of [
      () => assignments.accept("p1", "t4", 1),
      () => assignments.decline("p1", "t4", { reason: "other", revision: 1 }),
      () => assignments.revertAccept("p1", "t4", 1),
      () => assignments.remind("p1", "t4"),
      () => calendar.myBusy("2026-10-01", "2026-10-31"),
      () => projectWork.setFieldValue("p1", "t4", "f", "x"),
      () => projectWork.createSnapshot("p1", { fromAt: "a", toAt: "b" }),
      () => projectWork.documents("p1"),
      () => projectWork.scopeHistory("p1"),
    ]) {
      expect(await rejection(call())).toBeInstanceOf(LocalUnavailableError);
    }
  });

  it("calendar lists due open tasks and dated milestones in range, nothing else", async () => {
    const { calendar, milestones } = slots();
    const m = await milestones.createMilestone("p1", { title: "Launch", phaseId: null, due: "2026-10-12" });
    await milestones.createMilestone("p1", { title: "Later", phaseId: null, due: "2026-11-30" });
    await milestones.createMilestone("p1", { title: "Undated", phaseId: null, due: null });
    const items = await calendar.range("p1", "2026-10-11", "2026-10-12");
    expect(items.map((i) => [i.id, i.kind, i.day])).toEqual([
      [`milestone:${m.id}`, "milestone", "2026-10-12"],
      ["task:t5", "task", "2026-10-11"],
      ["task:t4", "task", "2026-10-12"],
      ["task:t8", "task", "2026-10-12"],
    ]);
  });
});
