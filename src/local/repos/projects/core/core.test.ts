import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectWorkflow, WorkflowStatus } from "@/data/project-domain";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, subscribeLocalChanges, type LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import { makeRepoContext, type LocalRepoContext } from "../../shared/context";
import { assertProjectWritable, LOCAL_USER_ID } from "../shared";
import { createProjectCoreServices, createProjectCoreSlots, PROJECT_SLOTS_CORE } from "./index";
import { changeProject } from "./write";
import { evaluateMembershipFacts, localOnlyFacts, locallyKnownIndividual, type ProjectMembershipFacts } from "./individual";
import { readWorkflowInTx } from "./workflow-read";
import { PROJECT_RECOVERY_MS } from "./rows";

// Lane B's delete/restore seams are stubs until lane B lands: a faithful fake (rows removed / put back, one op each).
const parked = new Map<string, unknown[]>();
const seam = vi.hoisted(() => ({ remap: undefined as undefined | ((...args: unknown[]) => Promise<number>) }));
vi.mock("../tasks/project-cleanup", () => ({
  // Not provided by lane B yet: a getter so a test can switch it on.
  get remapProjectTaskStatusesInTx() {
    return seam.remap;
  },
  deleteProjectTasksInTx: vi.fn(async (db: LocalDb, _ctx: unknown, projectId: string, emit: (op: unknown) => void) => {
    await (await import("../shared")).assertProjectWritable(db, projectId);
    const rows = await db.table("projectTasks").where("projectId").equals(projectId).toArray();
    parked.set(projectId, rows);
    for (const row of rows) {
      await db.table("projectTasks").delete(row.id);
      emit({ entityType: "projectTask", entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id } });
    }
    return rows.length;
  }),
  restoreProjectTasksInTx: vi.fn(async (db: LocalDb, _ctx: unknown, projectId: string, emit: (op: unknown) => void) => {
    await (await import("../shared")).assertProjectWritable(db, projectId);
    const rows = (parked.get(projectId) ?? []) as { id: string; rev: number }[];
    for (const row of rows) {
      await db.table("projectTasks").put(row);
      emit({ entityType: "projectTask", entityId: row.id, op: "create", payload: { id: row.id } });
    }
    parked.delete(projectId);
    return rows.length;
  }),
}));
vi.mock("../extras/phase-seed", async (original) => {
  const real = await original<typeof import("../extras/phase-seed")>();
  return { ...real, seedPhasesInTx: vi.fn(real.seedPhasesInTx) };
});

import * as cleanup from "../tasks/project-cleanup";
import * as phaseSeed from "../extras/phase-seed";

const TODAY = "2026-10-13"; // a Tuesday; Iran week Sat 10 Oct .. Fri 16 Oct
const NOW = "2026-10-13T14:35:00+03:30";

let counter = 0;
let ids = 0;
let nowMs = 1_000_000;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function context(): LocalRepoContext {
  return makeRepoContext({ today: () => TODAY, now: () => NOW, clock: () => nowMs, newId: () => `id-${(ids += 1)}` });
}
const slots = (target: LocalDb = db) => createProjectCoreSlots(target, context());
const services = (target: LocalDb = db) => createProjectCoreServices(target, context());

beforeEach(async () => {
  counter += 1;
  ids = 0;
  nowMs = 1_000_000;
  parked.clear();
  db = await openLocalDb(`acct-pcore-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.mocked(phaseSeed.seedPhasesInTx).mockClear();
  vi.mocked(cleanup.deleteProjectTasksInTx).mockClear();
  vi.mocked(cleanup.restoreProjectTasksInTx).mockClear();
});

const NEW = { name: "Website Redesign", key: "WEB", startDate: "2026-09-01", endDate: "2026-12-20", template: "kanban" as const };
const opsOf = async () => (await listOutbox(db)).map((op) => `${op.entityType}:${op.op}`);
const dump = async () => ({
  projects: await db.table("projects").toArray(),
  workflows: await db.table("projectWorkflows").toArray(),
  drafts: await db.table("projectWorkflowDrafts").toArray(),
  fields: await db.table("projectFields").toArray(),
  phases: await db.table("projectPhases").toArray(),
  tombstones: await db.table("tombstones").toArray(),
  outbox: await listOutbox(db),
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

it("exposes exactly the slots it implements", () => {
  expect(Object.keys(slots()).sort()).toEqual([...PROJECT_SLOTS_CORE].sort());
});

describe("create", () => {
  it("writes the Project, its seed workflow, phases and ONE create op per entity in one transaction", async () => {
    const { projectCreate } = slots();
    const summary = await projectCreate.create({ ...NEW, description: " Spring launch ", attemptId: "p1" });
    expect(summary).toMatchObject({
      id: "p1",
      name: "Website Redesign",
      key: "WEB",
      initials: "WR",
      role: "owner",
      lifecycle: "active",
      health: null,
      manualStatus: "planned",
      expectedPercent: null,
      description: "Spring launch",
      memberCount: 1,
      progress: { done: 0, total: 0, percent: 0 },
    });
    const state = await dump();
    expect(state.projects).toHaveLength(1);
    expect(state.projects[0]).toMatchObject({ id: "p1", rev: 1, status: "active", template: "kanban", startDate: "2026-09-01", capacityHours: null });
    expect(state.workflows[0]).toMatchObject({ projectId: "p1", rev: 1 });
    expect(state.workflows[0].workflow.version).toBe(1);
    expect(state.workflows[0].workflow.statuses.map((status: WorkflowStatus) => status.id)).toEqual(["todo", "in-progress", "in-review", "done", "blocked"]);
    expect(state.phases.map((phase: { name: string }) => phase.name)).toEqual(["Backlog"]);
    expect(state.outbox.map((op) => `${op.entityType}:${op.op}`)).toEqual(["project:create", "projectPhase:create"]);
    expect(state.outbox[0]).toMatchObject({ entityId: "p1", payload: { id: "p1", key: "WEB", title: "Website Redesign", template: "kanban", lifecycle: "active" } });
    expect(state.outbox[0]!.baseRev).toBeUndefined();
  });

  it("rejects bad names, key format, key taken (also while soft-deleted), dates; replays the same attempt id", async () => {
    const { projectCreate, projects, settings } = slots();
    expect(await rejection(projectCreate.create({ ...NEW, name: "  " }))).toMatchObject({ code: "invalid" });
    expect(await rejection(projectCreate.create({ ...NEW, key: "w" }))).toMatchObject({ code: "invalid", message: "key-format" });
    expect(await rejection(projectCreate.create({ ...NEW, endDate: "2026-08-01" }))).toMatchObject({ code: "invalid" });
    expect(await opsOf()).toEqual([]);
    const first = await projectCreate.create({ ...NEW, attemptId: "a1" });
    expect(await projectCreate.isKeyAvailable("WEB")).toBe(false);
    expect(await projectCreate.isKeyAvailable("WEB2")).toBe(true);
    expect(await projectCreate.isKeyAvailable("bad key")).toBe(false);
    expect(await rejection(projectCreate.create({ ...NEW, name: "Other", attemptId: "a2" }))).toMatchObject({ message: "key-taken" });
    const replay = await projectCreate.create({ ...NEW, attemptId: "a1" });
    expect(replay.id).toBe(first.id);
    expect(await db.table("projects").count()).toBe(1);
    expect(await opsOf()).toEqual(["project:create", "projectPhase:create"]);
    await settings.remove(first.id, { name: "Website Redesign", password: "" });
    expect(await projectCreate.isKeyAvailable("WEB")).toBe(false);
  });

  it("rolls back the Project, workflow, phases and ops when a later step fails", async () => {
    vi.mocked(phaseSeed.seedPhasesInTx).mockImplementationOnce(async () => {
      throw new Error("injected");
    });
    await expect(slots().projectCreate.create({ ...NEW, attemptId: "x" })).rejects.toBeTruthy();
    const state = await dump();
    expect(state.projects).toEqual([]);
    expect(state.workflows).toEqual([]);
    expect(state.phases).toEqual([]);
    expect(state.outbox).toEqual([]);
  });

  it("template picks the workflow and phases (blank: 3 statuses; scrum: 4 and Sprint 1)", async () => {
    const { projectCreate, workflows } = slots();
    await projectCreate.create({ ...NEW, key: "BL", template: "blank", attemptId: "b" });
    await projectCreate.create({ ...NEW, key: "SC", template: "scrum", attemptId: "w" });
    expect((await workflows.published("b")).statuses).toHaveLength(3);
    expect((await workflows.published("w")).statuses.map((status) => status.id)).toEqual(["todo", "in-progress", "in-review", "done"]);
    expect((await db.table("projectPhases").where("projectId").equals("w").toArray()).map((phase) => phase.name)).toEqual(["Sprint 1"]);
  });
});

describe("create limits", () => {
  it("serves the server catalogue only, refuses Team-owned and other templates, and allows discard", async () => {
    const { projectCreate } = slots();
    expect(projectCreate.limits).toEqual({ templates: ["blank", "kanban", "scrum"], teamOwner: false, discard: true });
    expect(await rejection(projectCreate.create({ ...NEW, ownerTeamId: "team-1" }))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(projectCreate.create({ ...NEW, template: "website" }))).toBeInstanceOf(LocalUnavailableError);
    expect(await dump()).toMatchObject({ projects: [], outbox: [] });
  });

  it("a key frees up once the deleted Project is past its recovery window", async () => {
    const { projectCreate, settings } = slots();
    nowMs = 10;
    await projectCreate.create({ ...NEW, attemptId: "p1" });
    await settings.remove("p1", { name: "Website Redesign", password: "" });
    expect(await projectCreate.isKeyAvailable("WEB")).toBe(false);
    nowMs = 10 + PROJECT_RECOVERY_MS + 1;
    expect(await projectCreate.isKeyAvailable("WEB")).toBe(true);
    await expect(projectCreate.create({ ...NEW, name: "Again", attemptId: "p2" })).resolves.toMatchObject({ key: "WEB" });
  });
});

describe("projects", () => {
  async function seeded() {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    await s.projectCreate.create({ ...NEW, name: "Mobile", key: "MOB", attemptId: "p2" });
    return s;
  }

  it("lists with real counts: progress, forYou, risks, next milestone; archived and recent", async () => {
    const s = await seeded();
    const task = (id: string, statusId: string, due: string | null, assignee = "me") => ({
      id,
      projectId: "p1",
      statusId,
      due,
      assignees: [{ person: { id: assignee, name: "", initials: "" }, state: "accepted" }],
      rev: 1,
    });
    await db.table("projectTasks").bulkPut([
      task("t1", "done", null),
      task("t2", "todo", "2026-10-01"), // overdue 12 days
      task("t3", "in-progress", "2026-10-15"), // due this (Iran) week
      task("t4", "todo", null, "someone-else"),
    ]);
    await db.table("projectMilestones").bulkPut([
      { id: "m1", projectId: "p1", title: "Beta", due: "2026-11-11", done: false },
      { id: "m2", projectId: "p1", title: "Kickoff", due: "2026-09-01", done: true },
    ]);
    await db.table("projectRisks").bulkPut([
      { id: "r1", projectId: "p1", kind: "risk", status: "open", severity: "high" },
      { id: "r2", projectId: "p1", kind: "risk", status: "closed", severity: "critical" },
      { id: "r3", projectId: "p1", kind: "issue", status: "open", severity: "critical" },
    ]);
    const directory = await s.projects.listAccessible();
    const p1 = directory.projects.find((project) => project.id === "p1")!;
    expect(p1.progress).toEqual({ done: 1, total: 4, percent: 25 });
    expect(p1.forYou).toBe(2); // t2, t3 (t1 done, t4 someone else)
    expect(p1.openHighRisks).toBe(1);
    expect(p1.nextMilestone).toEqual({ id: "m1", title: "Beta", due: "2026-11-11" });
    expect(directory.counts).toEqual({ all: 2, owned: 2, member: 0, invitations: 0, archived: 0 });
    const kpis = await s.projects.summary("p1");
    expect(kpis).toMatchObject({ openTasks: 3, overdueTasks: 1, oldestOverdueDays: 12, dueThisWeek: 1 });
    await s.settings.archive("p2");
    const after = await s.projects.listAccessible();
    expect(after.counts).toMatchObject({ all: 1, archived: 1 });
    expect(after.projects.find((project) => project.id === "p2")).toMatchObject({ lifecycle: "archived", restorable: true });
    expect(after.recentIds).toEqual(["p1"]);
  });

  it("access: ok with capabilities, recent order follows opens, deleted and unknown are not-available", async () => {
    const s = await seeded();
    const ok = await s.projects.access("p1");
    expect(ok.status).toBe("ok");
    if (ok.status === "ok") {
      expect(ok.project.role).toBe("owner");
      expect(ok.capabilities).toMatchObject({ editGeneral: true, invite: false, manageMembers: false, editAccess: false, restore: false });
    }
    await s.projects.access("p2");
    await s.projects.access("p1");
    expect((await s.projects.listAccessible()).recentIds).toEqual(["p1", "p2"]);
    const announced: string[][] = [];
    const stop = subscribeLocalChanges(db.name, (change) => void announced.push(change.tables));
    await s.projects.access("p1");
    expect(announced).toEqual([]); // p1 is already the most recent: opening it again writes (and announces) nothing
    await s.projects.access("p2");
    await s.projects.access("p2");
    stop();
    expect(announced).toHaveLength(1); // only the open that changed the recent order
    expect(await s.projects.access("nope")).toEqual({ status: "not-available" });
    await s.settings.remove("p2", { name: "Mobile", password: "" });
    expect(await s.projects.access("p2")).toEqual({ status: "not-available" });
  });

  it("setStatus / setManualStatus write rev + 1, one update op with baseRev, and a local activity row", async () => {
    const s = await seeded();
    const before = (await listOutbox(db)).length;
    const summary = await s.projects.setStatus("p1", { health: "at-risk", note: " late " });
    expect(summary).toMatchObject({ health: "at-risk", statusNote: { text: "late", author: { id: LOCAL_USER_ID } } });
    await s.projects.setManualStatus("p1", "active");
    expect((await db.table("projects").get("p1")).rev).toBe(3);
    const ops = (await listOutbox(db)).slice(before);
    expect(ops.map((op) => [op.entityType, op.op, op.baseRev])).toEqual([["project", "update", 1], ["project", "update", 2]]);
    expect(await db.table("projectActivity").where("projectId").equals("p1").count()).toBe(2);
    expect(await rejection(s.projects.setStatus("p1", { health: "on-track", note: "x".repeat(281) }))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.projects.setManualStatus("p1", "nonsense" as never))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.projects.setManualStatus("nope", "active"))).toMatchObject({ code: "not-found" });
  });

  it("archive makes the Project read-only; restore reopens it", async () => {
    const s = await seeded();
    const archived = await s.settings.archive("p1");
    expect(archived).toMatchObject({ lifecycle: "archived", lifecycleBy: { id: LOCAL_USER_ID } });
    expect(await rejection(s.projects.setManualStatus("p1", "active"))).toMatchObject({ code: "forbidden" });
    const access = await s.projects.access("p1");
    expect(access.status === "ok" && access.capabilities.restore).toBe(true);
    const ops = await opsOf();
    await s.settings.archive("p1"); // idempotent: no second op
    expect(await opsOf()).toEqual(ops);
    const restored = await s.projects.restore("p1");
    expect(restored.lifecycle).toBe("active");
    expect((await db.table("projects").get("p1")).lifecycleAt).toBeUndefined();
    await s.projects.setManualStatus("p1", "active");
  });
});

describe("settings (general)", () => {
  it("patches name/key/dates/description/tint with one update op; validates; key uniqueness", async () => {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    await s.projectCreate.create({ ...NEW, name: "Other", key: "OTH", attemptId: "p2" });
    const base = (await listOutbox(db)).length;
    const updated = await s.settings.update("p1", { name: " Web ", key: "WEBX", endDate: null, tint: "amber", description: "d" });
    expect(updated).toMatchObject({ name: "Web", key: "WEBX", endDate: null, tint: "amber", description: "d" });
    const ops = (await listOutbox(db)).slice(base);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entityType: "project", op: "update", baseRev: 1, payload: { title: "Web", key: "WEBX", endDate: null } });
    expect(await rejection(s.settings.update("p1", { key: "OTH" }))).toMatchObject({ message: "key-taken" });
    expect(await rejection(s.settings.update("p1", { key: "x" }))).toMatchObject({ message: "key-format" });
    expect(await rejection(s.settings.update("p1", { name: " " }))).toMatchObject({ message: "name" });
    expect(await rejection(s.settings.update("p1", { startDate: "2027-01-01", endDate: "2026-12-20" }))).toMatchObject({ message: "dates" });
    expect(await rejection(s.settings.update("p1", { endDate: "2026-01-01" }))).toMatchObject({ message: "dates" });
    expect((await db.table("projects").get("p1")).rev).toBe(2);
    await s.settings.update("p1", { key: "WEBX" }); // own key is not "taken"
  });

  it("refuses the collaboration-only settings and leaves the optional policy methods absent", async () => {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    for (const call of [
      () => s.settings.access("p1"),
      () => s.settings.setAccess("p1", { allowGuests: true }),
      () => s.settings.saveTemplate("p1"),
      () => s.settings.transfer("p1"),
      () => s.settings.requestTransfer("p1", "x"),
      () => s.settings.cancelTransfer("p1"),
      () => s.settings.confirmTransfer("p1", "pw"),
    ]) {
      expect(await rejection(call())).toBeInstanceOf(LocalUnavailableError);
    }
    expect(s.settings.rolePolicy).toBeUndefined();
    expect(s.settings.setRolePolicy).toBeUndefined();
  });

  it("renames Personal projections through the lane B hook when it exists (none yet: skipped)", async () => {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    await expect(s.settings.update("p1", { name: "Renamed" })).resolves.toMatchObject({ name: "Renamed" });
  });
});

describe("members", () => {
  it("lists exactly the local owner; capacity is real for self; everything else refuses", async () => {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    const list = await s.members.list("p1");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ person: { id: LOCAL_USER_ID }, role: "owner", capacityHours: null, openTasks: 0 });
    const member = await s.members.setCapacity("p1", LOCAL_USER_ID, 32);
    expect(member.capacityHours).toBe(32);
    expect((await s.members.list("p1"))[0]!.capacityHours).toBe(32);
    const last = (await listOutbox(db)).at(-1)!;
    expect(last).toMatchObject({ entityType: "project", op: "update", baseRev: 1, payload: { capacityHours: 32 } });
    expect((await s.members.setCapacity("p1", LOCAL_USER_ID, null)).capacityHours).toBeNull();
    expect(await rejection(s.members.setCapacity("p1", LOCAL_USER_ID, -1))).toMatchObject({ code: "invalid" });
    expect(await rejection(s.members.setCapacity("p1", "someone", 8))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(s.members.setRole("p1", "x", "member"))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(s.members.removalPreview("p1", "x"))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(s.members.remove("p1", "x"))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(s.members.leave("p1"))).toBeInstanceOf(LocalUnavailableError);
    expect(await rejection(s.members.list("nope"))).toMatchObject({ code: "not-found" });
  });
});

describe("workflow, drafts, publish", () => {
  const statusesWith = (extra: WorkflowStatus[], drop: string[] = []): WorkflowStatus[] => [
    ...[
      { id: "todo", name: "To do", key: "todo", category: "todo" },
      { id: "in-progress", name: "In progress", key: "in-progress", category: "active" },
      { id: "in-review", name: "In review", key: "in-review", category: "review" },
      { id: "done", name: "Done", key: "done", category: "done" },
      { id: "blocked", name: "Blocked", key: "blocked", category: "blocked" },
    ].filter((status) => !drop.includes(status.id)) as WorkflowStatus[],
    ...extra,
  ];

  async function withProject() {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    return s;
  }

  it("readWorkflowInTx returns the stored workflow inside a transaction", async () => {
    await withProject();
    const flow = await db.transaction("r", db.table("projectWorkflows"), () => readWorkflowInTx(db, "p1"));
    expect(flow.version).toBe(1);
    expect(await rejection(readWorkflowInTx(db, "none"))).toMatchObject({ code: "not-found" });
  });

  it("saves a draft (create then update ops), validates, previews, and publishes version 2", async () => {
    const s = await withProject();
    const qa: WorkflowStatus = { id: "qa", name: "QA", category: "active" };
    const base = (await listOutbox(db)).length;
    const first = await s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([qa]), transitions: { todo: ["in-progress", "todo", "ghost"], qa: ["done"] } });
    expect(first).toMatchObject({ version: 2, basedOn: 1 });
    expect(first.transitions.todo).toEqual(["in-progress"]);
    await s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([qa]), transitions: { qa: ["done"] } });
    expect((await listOutbox(db)).slice(base).map((op) => [op.entityType, op.op, op.baseRev])).toEqual([
      ["projectWorkflowDraft", "create", undefined],
      ["projectWorkflowDraft", "update", 1],
    ]);
    expect(await rejection(s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([{ ...qa, name: "to DO" }]), transitions: {} }))).toMatchObject({ message: "status-names" });
    expect(await rejection(s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([], ["done"]), transitions: {} }))).toMatchObject({ message: "needs-done" });
    expect(await rejection(s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([qa]), transitions: {}, approvals: { "todo>qa": ["x"] } }))).toBeInstanceOf(LocalUnavailableError);
    const preview = await s.workflowDrafts.previewPublish("p1");
    expect(preview.added).toEqual([qa]);
    expect(preview.removed).toEqual([]);
    const published = await s.workflowDrafts.publish("p1", {});
    expect(published.version).toBe(2);
    expect(published.statuses.map((status) => status.id)).toContain("qa");
    expect((await s.workflows.published("p1")).version).toBe(2);
    expect(await s.workflowDrafts.draft("p1")).toBeNull();
    const ops = (await listOutbox(db)).slice(base + 2);
    expect(ops.map((op) => [op.entityType, op.op, op.baseRev])).toEqual([["projectWorkflow", "update", 1], ["projectWorkflowDraft", "delete", 2]]);
    expect(await rejection(s.workflowDrafts.publish("p1", {}))).toMatchObject({ message: "no-draft" });
  });

  it("a removed status with tasks needs a mapping, and without the lane B remap seam publish refuses (nothing changes)", async () => {
    const s = await withProject();
    await db.table("projectTasks").put({ id: "t1", projectId: "p1", statusId: "blocked", due: null, assignees: [], rev: 1 });
    await s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([], ["blocked"]), transitions: {} });
    const preview = await s.workflowDrafts.previewPublish("p1");
    expect(preview.removed).toMatchObject([{ status: { id: "blocked" }, tasks: 1 }]);
    const before = await dump();
    expect(await rejection(s.workflowDrafts.publish("p1", {}))).toMatchObject({ message: "mapping" });
    expect(await rejection(s.workflowDrafts.publish("p1", { blocked: "ghost" }))).toMatchObject({ message: "mapping" });
    expect(await rejection(s.workflowDrafts.publish("p1", { blocked: "todo" }))).toBeInstanceOf(LocalUnavailableError);
    expect(await dump()).toEqual(before);
    // With the lane B seam the tasks move in the same transaction as the publish.
    seam.remap = vi.fn(async (...args: unknown[]) => {
      const [txDb, , , mapping, emit] = args as [LocalDb, unknown, string, Record<string, string>, (op: unknown) => void];
      await txDb.table("projectTasks").update("t1", { statusId: mapping.blocked });
      emit({ entityType: "projectTask", entityId: "t1", op: "update", baseRev: 1, payload: { id: "t1" } });
      return 1;
    });
    try {
      const failing = vi.fn(async () => {
        throw new Error("injected");
      });
      const real = seam.remap;
      seam.remap = failing;
      await expect(s.workflowDrafts.publish("p1", { blocked: "todo" })).rejects.toBeTruthy();
      expect(await dump()).toEqual(before); // the seam threw after a draft read: nothing half-published
      seam.remap = real;
      const published = await s.workflowDrafts.publish("p1", { blocked: "todo" });
      expect(published.statuses.map((status) => status.id)).not.toContain("blocked");
      expect(await db.table("projectTasks").get("t1")).toMatchObject({ statusId: "todo" });
      expect((await listOutbox(db)).slice(-3).map((op) => `${op.entityType}:${op.op}`)).toEqual(["projectTask:update", "projectWorkflow:update", "projectWorkflowDraft:delete"]);
    } finally {
      seam.remap = undefined;
    }
  });

  it("discardDraft deletes the draft with a tombstone and one op; discarding nothing writes nothing", async () => {
    const s = await withProject();
    await s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([]), transitions: {} });
    await s.workflowDrafts.discardDraft("p1");
    expect(await s.workflowDrafts.draft("p1")).toBeNull();
    const count = (await listOutbox(db)).length;
    await s.workflowDrafts.discardDraft("p1");
    expect(await listOutbox(db)).toHaveLength(count);
    expect((await listOutbox(db)).at(-1)).toMatchObject({ entityType: "projectWorkflowDraft", op: "delete", baseRev: 1 });
    expect((await db.table("tombstones").toArray()).map((row) => row.entityType)).toEqual(["projectWorkflowDraft"]);
  });

  it("WIP limits / transition roles are validated and survive publish for kept statuses", async () => {
    const s = await withProject();
    const svc = services();
    const flow: ProjectWorkflow = await svc.setWorkflowLimits("p1", { wipLimits: { "in-progress": 3 }, transitionRoles: { todo: "assignee" } });
    expect(flow.wipLimits).toEqual({ "in-progress": 3 });
    expect(await rejection(svc.setWorkflowLimits("p1", { wipLimits: { "in-progress": 0 } }))).toMatchObject({ message: "wip-limit" });
    expect(await rejection(svc.setWorkflowLimits("p1", { wipLimits: { ghost: 2 } }))).toMatchObject({ message: "wip-limit" });
    await s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([]), transitions: {} });
    const published = await s.workflowDrafts.publish("p1", {});
    expect(published.wipLimits).toEqual({ "in-progress": 3 });
    expect(published.transitionRoles).toEqual({ todo: "assignee" });
  });

  it("workflow writes are refused for an archived Project", async () => {
    const s = await withProject();
    await s.settings.archive("p1");
    expect(await rejection(s.workflowDrafts.saveDraft("p1", { statuses: statusesWith([]), transitions: {} }))).toMatchObject({ code: "forbidden" });
    expect((await s.workflows.published("p1")).version).toBe(1); // still readable
  });
});

describe("fields", () => {
  it("saves the whole list: creates, updates only what changed, deletes the rest with tombstones", async () => {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    const base = (await listOutbox(db)).length;
    const saved = await s.fields.save("p1", [
      { name: "Platform", type: "single-select", options: ["Web", "iOS"], appliesTo: ["tasks"], required: false },
      { name: " Points ", type: "number", min: 1, max: 13, appliesTo: ["tasks"], required: false },
    ]);
    expect(saved.map((field) => [field.name, field.valueCount])).toEqual([["Platform", 0], ["Points", 0]]);
    expect((await listOutbox(db)).slice(base).map((op) => `${op.entityType}:${op.op}`)).toEqual(["projectField:create", "projectField:create"]);
    const [platform, points] = saved as [(typeof saved)[number], (typeof saved)[number]];
    const mark = (await listOutbox(db)).length;
    const again = await s.fields.save("p1", [{ ...platform, name: "Platform 2" }]);
    expect(again.map((field) => field.name)).toEqual(["Platform 2"]);
    const ops = (await listOutbox(db)).slice(mark);
    expect(ops.map((op) => [op.entityId, op.op, op.baseRev])).toEqual([[platform.id, "update", 1], [points.id, "delete", 1]]);
    expect((await db.table("tombstones").get(points.id))).toMatchObject({ entityType: "projectField", rev: 1 });
    await s.fields.remove("p1", platform.id);
    expect(await s.fields.list("p1")).toEqual([]);
    expect(await rejection(s.fields.save("p1", [{ name: " ", type: "text", appliesTo: ["tasks"], required: false }]))).toMatchObject({ message: "field-name" });
    expect(await rejection(s.fields.save("p1", [{ id: "ghost", name: "x", type: "text", appliesTo: ["tasks"], required: false }]))).toMatchObject({ code: "not-found" });
  });
});

describe("delete and restore (7-day recovery)", () => {
  async function withTasks() {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    await db.table("projectTasks").bulkPut([
      { id: "t1", projectId: "p1", statusId: "todo", due: null, assignees: [], rev: 1 },
      { id: "t2", projectId: "p1", statusId: "todo", due: null, assignees: [], rev: 3 },
    ]);
    return s;
  }

  it("delete: soft-deletes the row + tombstone and the tasks in ONE transaction with one op per entity; restore reverses it", async () => {
    const s = await withTasks();
    const mark = (await listOutbox(db)).length;
    nowMs = 5_000_000;
    await s.settings.remove("p1", { name: "Website Redesign", password: "" });
    const row = await db.table("projects").get("p1");
    expect(row).toMatchObject({ deletedAt: 5_000_000, rev: 2 });
    expect(await db.table("tombstones").get("p1")).toMatchObject({ entityType: "project", deletedAt: 5_000_000, rev: 2 });
    expect(await db.table("projectTasks").count()).toBe(0);
    const ops = (await listOutbox(db)).slice(mark);
    expect(ops.map((op) => `${op.entityType}:${op.op}`)).toEqual(["projectTask:delete", "projectTask:delete", "project:delete"]);
    expect(ops[2]).toMatchObject({ entityId: "p1", baseRev: 1, payload: { id: "p1" } });
    expect(vi.mocked(cleanup.deleteProjectTasksInTx)).toHaveBeenCalledTimes(1);
    expect((await s.projects.listAccessible()).projects).toEqual([]);
    expect(await rejection(s.projects.setManualStatus("p1", "active"))).toMatchObject({ code: "not-found" });
    await expect(assertProjectWritable(db, "p1")).rejects.toMatchObject({ reason: "deleted" });
    expect((await services().listRecoverableProjects()).map((item) => item.id)).toEqual(["p1"]);
    expect(await rejection(s.settings.remove("p1", { name: "Website Redesign", password: "" }))).toMatchObject({ code: "not-found" });

    const mark2 = (await listOutbox(db)).length;
    nowMs = 5_000_000 + PROJECT_RECOVERY_MS - 1;
    const restored = await s.projects.restore("p1");
    expect(restored).toMatchObject({ id: "p1", lifecycle: "active" });
    expect(await db.table("projectTasks").count()).toBe(2);
    expect(await db.table("tombstones").get("p1")).toBeUndefined();
    expect(await db.table("projects").get("p1")).toMatchObject({ rev: 3 });
    expect((await db.table("projects").get("p1")).deletedAt).toBeUndefined();
    const ops2 = (await listOutbox(db)).slice(mark2);
    expect(ops2.map((op) => [op.entityType, op.op, op.baseRev])).toEqual([["projectTask", "create", undefined], ["projectTask", "create", undefined], ["project", "update", 2]]);
    expect(vi.mocked(cleanup.restoreProjectTasksInTx)).toHaveBeenCalledTimes(1);
    expect((await s.projects.listAccessible()).projects.map((project) => project.id)).toEqual(["p1"]);
  });

  it("restore after the window is a conflict and changes nothing; the name must match to delete", async () => {
    const s = await withTasks();
    expect(await rejection(s.settings.remove("p1", { name: "wrong", password: "" }))).toMatchObject({ message: "name-mismatch" });
    expect(await db.table("projects").get("p1")).toMatchObject({ rev: 1 });
    nowMs = 1;
    await s.settings.remove("p1", { name: "Website Redesign", password: "" });
    nowMs = 1 + PROJECT_RECOVERY_MS + 1;
    const before = await dump();
    expect(await rejection(s.projects.restore("p1"))).toMatchObject({ code: "conflict", message: "recovery-expired" });
    expect(await dump()).toEqual(before);
    expect(await services().listRecoverableProjects()).toEqual([]);
  });

  it("rolls back the whole delete when the task cleanup fails", async () => {
    const s = await withTasks();
    vi.mocked(cleanup.deleteProjectTasksInTx).mockImplementationOnce(async (_db, _ctx, _id, emit) => {
      emit({ entityType: "projectTask", entityId: "t1", op: "delete", payload: {} });
      throw new Error("injected");
    });
    const before = await dump();
    await expect(s.settings.remove("p1", { name: "Website Redesign", password: "" })).rejects.toBeTruthy();
    expect(await dump()).toEqual(before);
    expect(await db.table("projectTasks").count()).toBe(2);
  });

  it("rolls back the whole restore when the task restore fails", async () => {
    const s = await withTasks();
    await s.settings.remove("p1", { name: "Website Redesign", password: "" });
    vi.mocked(cleanup.restoreProjectTasksInTx).mockImplementationOnce(async () => {
      throw new Error("injected");
    });
    const before = await dump();
    await expect(s.projects.restore("p1")).rejects.toBeTruthy();
    expect(await dump()).toEqual(before);
  });

  it("an archived Project can be deleted and restored (still archived); the seams see it through the gate", async () => {
    const s = await withTasks();
    await s.settings.archive("p1");
    await s.settings.remove("p1", { name: "Website Redesign", password: "" });
    expect(await db.table("projectTasks").count()).toBe(0);
    expect(await db.table("projects").get("p1")).toMatchObject({ status: "archived", deletedAt: expect.any(Number) });
    const restored = await s.projects.restore("p1");
    expect(restored.lifecycle).toBe("archived");
    expect(await db.table("projectTasks").count()).toBe(2);
    expect(await db.table("projects").get("p1")).toMatchObject({ status: "archived" });
  });

  it("discard (undo of create) is the same recoverable delete", async () => {
    const s = await withTasks();
    await s.projectCreate.discard("p1");
    expect(await db.table("projects").get("p1")).toMatchObject({ deletedAt: expect.any(Number) });
    expect(await rejection(s.projectCreate.discard("p1"))).toMatchObject({ code: "not-found" });
  });
});

describe("revisions and races", () => {
  it("a stale expected rev is a conflict and writes nothing; two connections never lose an update", async () => {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    const ctx = context();
    await changeProject(db, ctx, "p1", (row) => void (row.description = "a"), { expectedRev: 1 });
    const before = await dump();
    expect(await rejection(changeProject(db, ctx, "p1", (row) => void (row.description = "b"), { expectedRev: 1 }))).toMatchObject({ code: "conflict" });
    expect(await dump()).toEqual(before);

    const db2 = new Dexie(dbNameFor(`acct-pcore-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const two = slots(db2 as unknown as LocalDb);
    const mark = (await listOutbox(db)).length;
    const results = await Promise.allSettled([
      s.projects.setManualStatus("p1", "on-hold"),
      two.projects.setManualStatus("p1", "completed"),
      changeProject(db, ctx, "p1", (row) => void (row.tint = "amber"), { expectedRev: 2 }),
      changeProject(db2 as unknown as LocalDb, ctx, "p1", (row) => void (row.tint = "purple"), { expectedRev: 2 }),
    ]);
    // The two rev-guarded writers saw rev 2: whichever serialised first commits, the other is a conflict (unless the
    // unguarded writes landed first, in which case both conflict). Revisions stay a gapless chain either way.
    const conflicts = results.filter((result) => result.status === "rejected" && (result.reason as { code?: string }).code === "conflict");
    expect(results.filter((result) => result.status === "fulfilled").length + conflicts.length).toBe(4);
    const ops = (await listOutbox(db)).slice(mark);
    expect(ops.map((op) => op.baseRev)).toEqual(ops.map((_op, index) => 2 + index));
    expect((await db.table("projects").get("p1")).rev).toBe(2 + ops.length);
    db2.close();
  });
});

describe("individual predicate (P12 D-11)", () => {
  const ok = localOnlyFacts(1);
  const cases: [string, Partial<ProjectMembershipFacts>, string[]][] = [
    ["a one-person local-shaped project", {}, []],
    ["two active members", { activeMemberIds: [LOCAL_USER_ID, "b"] }, ["member-count"]],
    ["no active member", { activeMemberIds: [] }, ["member-count"]],
    ["sole member is not the primary owner", { primaryOwnerId: "someone" }, ["owner-not-primary"]],
    ["no primary owner", { primaryOwnerId: null }, ["owner-not-primary"]],
    ["pending invitation", { pendingInvitations: 1 }, ["pending-invitation"]],
    ["guest grant", { guestGrants: 2 }, ["guest-grant"]],
    ["Team reference (one member, linked to a Team)", { teamIds: ["team-1"] }, ["team-reference"]],
    ["keyOwnerTeamId set", { keyOwnerTeamId: "team-1" }, ["key-owner-team"]],
    ["Company association", { association: "COMPANY" }, ["association"]],
    ["custody frozen", { custody: "FROZEN" }, ["custody"]],
    ["several at once", { pendingInvitations: 1, custody: "ARCHIVED", teamIds: ["t"] }, ["pending-invitation", "team-reference", "custody"]],
  ];
  it.each(cases)("%s", (_name, over, reasons) => {
    expect(evaluateMembershipFacts({ ...ok, ...over })).toEqual(reasons);
    const verdict = locallyKnownIndividual({ remote: { ...ok, ...over } });
    expect(verdict).toMatchObject({ individual: reasons.length === 0, reasons, basis: "last-known-remote", authoritative: false });
  });

  it("a local-only row (no remote facts) is individual by construction and never authoritative", () => {
    expect(locallyKnownIndividual({})).toEqual({ individual: true, reasons: [], basis: "local-only", authoritative: false, observedAt: null });
  });
});

describe("held flip (became collaborative)", () => {
  async function withOps() {
    const s = slots();
    await s.projectCreate.create({ ...NEW, attemptId: "p1" });
    await s.projectCreate.create({ ...NEW, name: "Other", key: "OTH", attemptId: "p2" });
    await s.projects.setManualStatus("p1", "active");
    await db.table("projectTasks").put({ id: "t1", projectId: "p1", statusId: "todo", due: null, assignees: [], rev: 1 });
    await db.outbox.add({ opId: "task-op", entityType: "projectTask", entityId: "t1", op: "update", baseRev: 1, payload: { id: "t1", projectId: "p1" }, status: "failed", createdAt: 1, attempts: 1 });
    return s;
  }

  it("sets held, writes the hold row and marks only that Project's pending ops, in one transaction without new ops", async () => {
    const s = await withOps();
    const before = await listOutbox(db);
    await services().markCollaborative("p1");
    const row = await db.table("projects").get("p1");
    expect(row.held).toEqual({ since: nowMs, reason: "became-collaborative" });
    expect(row.rev).toBe(2); // no bump: a hold flip is local state
    const after = await listOutbox(db);
    expect(after).toHaveLength(before.length);
    const held = after.filter((op) => (op as { heldProjectId?: string }).heldProjectId === "p1").map((op) => op.opId);
    const p1Ops = after.filter((op) => op.entityId === "p1" || op.opId === "task-op" || (op.payload as { projectId?: string }).projectId === "p1").map((op) => op.opId);
    expect(held.sort()).toEqual(p1Ops.sort());
    expect(after.filter((op) => op.entityId === "p2").every((op) => (op as { heldProjectId?: string }).heldProjectId === undefined)).toBe(true);
    expect(after.find((op) => op.opId === "task-op")!.status).toBe("failed");
    expect(await db.table("projectHolds").get("p1")).toMatchObject({ projectId: "p1", reason: "became-collaborative", opIds: expect.arrayContaining(["task-op"]) });
    expect((await db.table("projectHolds").get("p1")).opIds.sort()).toEqual(held.sort());

    // read-only, but readable
    expect(await rejection(s.projects.setManualStatus("p1", "completed"))).toMatchObject({ code: "forbidden" });
    await expect(assertProjectWritable(db, "p1")).rejects.toMatchObject({ reason: "held" });
    expect(await rejection(s.settings.update("p1", { name: "x" }))).toMatchObject({ code: "forbidden" });
    expect(await rejection(s.settings.remove("p1", { name: "Website Redesign", password: "" }))).toMatchObject({ code: "forbidden" });
    expect(await rejection(s.workflowDrafts.discardDraft("p1"))).toMatchObject({ code: "forbidden" });
    const access = await s.projects.access("p1");
    expect(access.status === "ok" && access.capabilities).toMatchObject({ editGeneral: false, createTask: false, restore: false, export: true });
    expect((await s.members.list("p1"))).toHaveLength(1);
    // p2 is untouched and still writable
    await s.projects.setManualStatus("p2", "active");
    // idempotent
    await services().markCollaborative("p1");
    expect((await db.table("projects").get("p1")).rev).toBe(2);
  });

  it("holds ops whose payload has no projectId by the entity ids the Project owns (id-only deletes, tombstoned tasks)", async () => {
    await withOps();
    await db.table("projectTaskTombstones").put({ id: "gone", projectId: "p1", deletedAt: 1, updatedAt: 1, rev: 2, reason: "task" });
    await db.table("projectTasks").put({ id: "other-task", projectId: "p2", statusId: "todo", due: null, assignees: [], rev: 1 });
    await db.outbox.bulkAdd([
      { opId: "del-gone", entityType: "projectTask", entityId: "gone", op: "delete", baseRev: 2, payload: { id: "gone" }, status: "pending", createdAt: 1, attempts: 0 },
      { opId: "del-t1", entityType: "projectTask", entityId: "t1", op: "delete", baseRev: 1, payload: { id: "t1" }, status: "pending", createdAt: 1, attempts: 0 },
      { opId: "del-other", entityType: "projectTask", entityId: "other-task", op: "delete", baseRev: 1, payload: { id: "other-task" }, status: "pending", createdAt: 1, attempts: 0 },
    ]);
    await services().markCollaborative("p1");
    const marked = (await listOutbox(db)).filter((op) => (op as { heldProjectId?: string }).heldProjectId === "p1").map((op) => op.opId);
    expect(marked).toEqual(expect.arrayContaining(["del-gone", "del-t1", "task-op"]));
    expect(marked).not.toContain("del-other");
    expect((await db.table("projectHolds").get("p1")).opIds).toEqual(expect.arrayContaining(["del-gone", "del-t1"]));
  });

  it("rolls the flip back entirely when it fails midway", async () => {
    await withOps();
    const before = await dump();
    const spy = vi.spyOn(db.table("projectHolds"), "put").mockImplementation((async () => {
      throw new Error("injected");
    }) as never);
    await expect(services().markCollaborative("p1")).rejects.toBeTruthy();
    spy.mockRestore();
    expect(await dump()).toEqual(before);
    expect((await db.table("projectHolds").count())).toBe(0);
    expect((await listOutbox(db)).some((op) => (op as { heldProjectId?: string }).heldProjectId)).toBe(false);
  });

  it("observeRemoteMembership holds when the last-seen facts say the Project is no longer individual", async () => {
    const s = await withOps();
    const svc = services();
    expect(await svc.observeRemoteMembership("p1", localOnlyFacts(5))).toEqual({ individual: true, held: false });
    expect((await db.table("projects").get("p1")).held).toBeUndefined();
    expect((await svc.locallyKnownIndividual("p1"))).toMatchObject({ individual: true, basis: "last-known-remote" });
    expect(await svc.observeRemoteMembership("p1", { ...localOnlyFacts(6), pendingInvitations: 1 })).toEqual({ individual: false, held: true });
    expect((await db.table("projects").get("p1")).held).toBeDefined();
    expect(await rejection(s.projects.setManualStatus("p1", "active"))).toMatchObject({ code: "forbidden" });
    expect(await svc.locallyKnownIndividual("p1")).toMatchObject({ individual: false, reasons: ["pending-invitation"] });
  });

  it("exportHeldProject returns a plain JSON snapshot of the Project's rows and unsent ops, tolerating empty tables", async () => {
    const s = await withOps();
    await s.fields.save("p1", [{ name: "F", type: "text", appliesTo: ["tasks"], required: false }]);
    await db.table("projectTasks").put({ id: "t9", projectId: "p1", statusId: "todo", due: null, assignees: [], rev: 1, attachment: new Uint8Array(4) });
    await db.table("projectTasks").put({ id: "other", projectId: "p2", statusId: "todo", due: null, assignees: [], rev: 1 });
    await services().markCollaborative("p1");
    const snapshot = await services().exportHeldProject("p1");
    const parsed = JSON.parse(JSON.stringify(snapshot));
    expect(parsed).toEqual(snapshot);
    expect(snapshot).toMatchObject({ schema: "planexa-project-export/1", exportedAt: NOW, project: { id: "p1", held: { reason: "became-collaborative" } }, hold: { projectId: "p1" } });
    expect(Object.keys(snapshot.tables).sort()).toEqual(expect.arrayContaining(["projectFields", "projectPhases", "projectTasks", "projectWorkflows"]));
    expect((snapshot.tables.projectTasks as { id: string }[]).map((task) => task.id).sort()).toEqual(["t1", "t9"]);
    expect((snapshot.tables.projectTasks as { attachment?: unknown }[]).find((task) => "attachment" in task)).toMatchObject({ attachment: { $binary: true, bytes: 4 } });
    expect(snapshot.tables.projectRisks).toBeUndefined();
    expect(snapshot.unsentOps.map((op) => op.opId)).toContain("task-op");
    expect(await rejection(services().exportHeldProject("nope"))).toMatchObject({ code: "not-found" });
  });
});
