/* Unit checks of the individual-Project adapters. Behaviour against the real server: tooling/sync-live/projects*.live.ts. */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { openLocalDb } from "../../db";
import { createLocalRepositories } from "../../repos/create";
import { assertAdapterContract } from "../adapter-contract";
import { createAdapterCtx } from "../ctx";
import { createSyncRegistry } from "../registry";
import { recordsTable } from "../tables";
import { checklistChange } from "./projects-shared";

const registry = createSyncRegistry({ retentionPolicyVersion: async () => "v" });
const adapter = (type: string) => registry.adapters.find((a) => a.type === type)!;

type F = Record<string, unknown>;
const instant = (day: unknown, time = "23:59") => (day ? new Date(`${String(day)}T${time}:00`).toISOString() : null);

/** What the server would answer for a record holding exactly these fields. */
const SERVER: Record<string, (f: F) => unknown> = {
  PROJECT: (f) => f,
  PHASE: (f) => f,
  SECTION: (f) => f,
  MILESTONE: (f) => f,
  PROJECT_TASK: (f) => ({
    ...f,
    projectId: "p",
    sectionId: f.phaseId,
    dueAt: instant(f.due),
    plannedStartAt: f.time ? instant(f.date, String(f.time)) : instant(f.start, "00:00"),
    scheduledDate: f.date,
  }),
  PROJECT_CHECKLIST: (f) => ({ items: (f.items as F[]).map((item, position) => ({ ...item, position })) }),
  PROJECT_DEPENDENCY: (f) => ({ ...f, lagMinutes: (f.lagDays as number) * 1440 }),
  PROJECT_FIELD_VALUE: (f) => ({ items: Object.entries(f.values as F).map(([fieldId, value]) => ({ fieldId, value: value === "a" ? "o0" : value })) }),
  PROJECT_WORK_LOG: (f) => ({ ...f, voidedAt: f.voided ? new Date().toISOString() : null }),
  PROJECT_FIELD: (f) => ({
    name: f.name,
    kind: f.kind,
    deprecatedAt: null,
    definition: { version: 1, limits: {}, options: (f.options as string[]).map((label, i) => ({ id: `o${i}`, label })) },
  }),
  PROJECT_RISK: (f) => ({ ...f, checklist: (f.checklist as F[]).map((item, position) => ({ ...item, position })) }),
  PROJECT_COMMENT: (f) => ({ target: { kind: f.targetKind, id: f.targetId }, body: f.body }),
  PROJECT_DOCUMENT: (f) => f,
  PROJECT_GOAL: (f) => ({ ...f, manualProgress: `${String(f.progress)}.000000` }),
  PROJECT_CAPACITY_TEMPLATE: (f) => f,
  PROJECT_MEMBER_ASSIGNMENT: (f) => ({ target: { kind: f.kind, id: f.targetId }, revokedAt: null }),
};

describe("Project adapters", () => {
  it("writes a task's own instants to the Personal copy too", async () => {
    const db = await openLocalDb("sync-unit-task-stamps");
    const r = createLocalRepositories(db);
    const project = await r.projectCreate.create({ name: "Unit", key: "STMP", template: "blank", startDate: "", endDate: "" });
    const phase = (await r.milestones.listPhases(project.id))[0]!;
    const task = await r.projectTasks.create(project.id, { title: "T", phaseId: phase.id });
    const { workflow } = (await db.table("projectWorkflows").get(project.id))!;
    await db.table("projectTasks").update(task.id, { statusId: workflow.statuses.find((s: { category: string }) => s.category === "done").id });
    const extra = adapter("PROJECT_EXTRA");
    const createdAt = "2026-01-02T03:04:05.000Z";
    const completedAt = "2026-01-03T03:04:05.000Z";
    await extra.write(createAdapterCtx(db, Date.now), { localId: `TASK:${task.id}`, fields: { createdAt, startedAt: null, completedAt, showInCalendar: true } } as never);
    for (const table of ["projectTasks", "tasks"]) expect(await db.table(table).get(task.id), table).toMatchObject({ createdAt, completedAt });
  });

  it("satisfy the adapter contract on rows made through the repositories", async () => {
    const db = await openLocalDb("sync-unit-projects");
    const r = createLocalRepositories(db);
    const project = await r.projectCreate.create({ name: "Unit", key: "UNIT", template: "blank", startDate: "", endDate: "" });
    const pid = project.id;
    const phase = (await r.milestones.listPhases(pid))[0]!;
    const milestone = await r.milestones.createMilestone(pid, { title: "M", due: null, phaseId: phase.id });
    const task = await r.projectTasks.create(pid, { title: "T", phaseId: phase.id, due: "2027-01-10" });
    const other = await r.projectTasks.create(pid, { title: "U", phaseId: phase.id });
    await r.dependencies.add(pid, other.id, { predecessorId: task.id, type: "FS", lagDays: 1 });
    await r.comments.add(pid, task.id, "c");
    await r.projectWork.addChecklistItem(pid, task.id, "one");
    await r.projectWork.addWorkLog(pid, task.id, { startedAt: "2026-12-20T08:00:00.000Z", endedAt: "2026-12-20T09:00:00.000Z" });
    await r.fields.save(pid, [{ id: "", name: "Area", type: "single-select", options: ["a"], appliesTo: ["tasks"], required: false }]);
    const field = (await r.fields.list(pid))[0]!;
    await r.projectWork.setFieldValue(pid, task.id, field.id, "a");
    await r.projectWork.createRegisterItem(pid, { kind: "ISSUE", title: "I", description: "", severity: "LOW", mitigation: "", probability: null });
    await r.projectWork.createDocument(pid, { title: "D", body: "b" });
    await r.projectGoals.create(pid, { title: "G", horizon: "LONG_TERM", description: "", milestoneId: milestone.id });
    await r.capacity.saveTemplate(pid, await r.capacity.template(pid, "me"), { timezone: "Asia/Tehran", effectiveFrom: "2027-01-01", weekdays: [1, 2, 3, 4, 5, 6, 7] });
    await r.projectWork.assignMember(pid, { accessId: "me", target: { kind: "PHASE", id: phase.id } });

    // The task's phase is read from its section's sync record (the stub uses the phase id as the section id).
    const phaseId = phase.id;
    await recordsTable(db).put({
      key: `SECTION|${phaseId}`, localKey: `SECTION|section:${phaseId}`, type: "SECTION", id: phaseId, localId: `section:${phaseId}`,
      scope: "", rev: 1, base: { phaseId }, baseData: { phaseId }, deleted: false, gen: 0, planned: 0,
    });
    // A select value is read through its field's sync record.
    const definition = { kind: "SINGLE_SELECT", deprecatedAt: null, definition: { version: 1, options: [{ id: "o0", label: "a" }] } };
    await recordsTable(db).put({
      key: `PROJECT_FIELD|${field.id}`, localKey: `PROJECT_FIELD|${field.id}`, type: "PROJECT_FIELD", id: field.id, localId: field.id,
      scope: "", rev: 1, base: {}, baseData: definition, deleted: false, gen: 0, planned: 0,
    });
    for (const [type, serverData] of Object.entries(SERVER)) await assertAdapterContract(db, adapter(type), serverData);
  });

  it("never reads a synced row that is merely absent here as a deletion", async () => {
    const db = await openLocalDb("sync-unit-absent");
    const ctx = createAdapterCtx(db, Date.now);
    for (const [type, localId] of [["PROJECT_RISK", "r1"], ["PROJECT_TASK", "t1"], ["MILESTONE", "m1"]] as const) {
      const base = { title: "kept" };
      await recordsTable(db).put({ key: `${type}|${localId}`, localKey: `${type}|${localId}`, type, id: localId, localId, scope: "", rev: 1, base, baseData: base, deleted: false, gen: 0, planned: 0 });
      expect((await adapter(type).read(ctx, localId))?.fields, type).toEqual(base);
    }
    // Deleted by the person: a tombstone, so it reads as deleted.
    await db.table("tombstones").put({ id: "r1", entityType: "projectRisk", deletedAt: 1, updatedAt: 1, rev: 1 });
    expect(await adapter("PROJECT_RISK").read(ctx, "r1")).toBeNull();
  });

  it("changes a checklist one step at a time until both sides agree", () => {
    const item = (id: string, completed = false) => ({ id, title: id, completed });
    let server = [item("a"), item("b")];
    const desired = [item("c"), item("b", true)];
    for (let step = 0; step < 6; step++) {
      const change = checklistChange(desired, server);
      if (!change) break;
      if (change.kind === "DELETE") server = server.filter((i) => i.id !== change.id);
      else if (change.kind === "ADD") server = [...server, item(change.id)];
      else if (change.kind === "UPDATE") server = server.map((i) => (i.id === change.id ? { id: i.id, title: change.title!, completed: change.completed! } : i));
      else server = change.ids.map((id) => server.find((i) => i.id === id)!);
    }
    expect(server).toEqual(desired);
  });

  it("lists what stays on this device and forgets it once it is gone", async () => {
    const db = await openLocalDb("sync-unit-device-only");
    const r = createLocalRepositories(db);
    const project = await r.projectCreate.create({ name: "Unit", key: "ONLY", template: "blank", startDate: "", endDate: "" });
    const phase = (await r.milestones.listPhases(project.id))[0]!;
    const task = await r.projectTasks.create(project.id, { title: "T", phaseId: phase.id });
    const only = adapter("PROJECT_DEVICE_ONLY");
    const ctx = createAdapterCtx(db, Date.now);
    const local = `projectTasks:${task.id}`;
    expect((await only.listLocal(ctx)).includes(local)).toBe(false);
    await db.table("tasks").update(task.id, { notes: "here only" });
    expect((await only.listLocal(ctx)).includes(local)).toBe(true);
    expect(await only.read(ctx, local)).toMatchObject({ waiting: "not-synced:notes" });
    await db.table("tasks").update(task.id, { notes: "" });
    expect(await only.read(ctx, local)).toBeNull();
    expect(await recordsTable(db).count()).toBe(0);
  });
});
