import { describe, expect, it } from "vitest";
import { createAccount, createDevice, invite, rest, type Device } from "./device"; // first: it installs IndexedDB
import { LOCAL_USER_ID } from "@/local/repos/projects/shared";
import { makeRepoContext } from "@/local/repos/shared/context";
import { purgeExpiredProjects } from "@/local/repos/projects/core/purge";
import { restoreRemovedProjectTasks } from "@/local/repos/projects/tasks"; // first: it installs IndexedDB

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};
const projectInput = (name: string, key: string) => ({ name, key, template: "kanban" as const, startDate: "2026-12-01", endDate: "2027-03-01" });
const all = async (device: Device, name: string) => (await device.db.table(name).toArray()) as Record<string, unknown>[];
const first = async (device: Device, name: string) => (await all(device, name))[0]!;
const rev = async (device: Device, name: string, id: string) => (await device.db.table(name).get(id))!.rev as number;

/** Local bookkeeping and the fields that are NOT carried, per table. Everything else must be equal across devices. */
const UNCARRIED: Record<string, string[]> = {
  projects: ["health", "capacityHours", "createdAt", "initials", "template", "openedAt", "lifecycleAt", "syncColor"],
  projectPhases: [],
  projectMilestones: [],
  projectTasks: ["createdAt", "modifiedAt", "completedAt", "startedAt", "statusBeforeDone"],
  tasks: ["createdAt", "completedAt"],
  projectTaskChecklists: [],
  projectTaskComments: ["at", "versions"],
  projectTaskDeps: [],
  projectTaskWorkLogs: [],
  projectTaskFieldValues: [],
  projectFields: ["position"],
  projectRisks: ["raisedAt"],
  projectRiskComments: ["at"],
  projectDocuments: ["createdAt", "version"],
  projectGoals: ["createdAt"],
  projectCapacity: [],
  projectMemberAssignments: [],
};

async function view(device: Device) {
  const out: Record<string, unknown[]> = {};
  // The device that deleted a task keeps what hung under it for Undo; nothing shows it, and the others never had it.
  const deleted = new Set((await all(device, "projectTaskTombstones")).map((row) => row.id));
  for (const [name, skip] of Object.entries(UNCARRIED)) {
    out[name] = (await all(device, name))
      .filter((row) => !deleted.has(row.taskId))
      .map((row) => {
        const clean = Object.fromEntries(Object.entries(row).filter(([key, value]) => !["rev", "updatedAt", ...skip].includes(key) && value !== undefined));
        if (name === "projects" && clean.statusNote) clean.statusNote = (clean.statusNote as { text: string }).text;
        // The instant of retiring is not served; only that the page is retired.
        if (name === "projectDocuments") clean.retiredAt = clean.retiredAt !== null;
        // The server stamps the revocation itself.
        if (name === "projectMemberAssignments") clean.revokedAt = clean.revokedAt !== null;
        return JSON.parse(JSON.stringify(clean, (_key, value) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value)));
      })
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  return out;
}

async function clean(device: Device) {
  const status = await device.engine.status();
  return { held: status.held, refused: status.refused, conflicts: status.conflicts, recovery: (await device.engine.listRecovery()).map((e) => `${e.kind}:${e.type}:${e.code ?? ""}`) };
}
const NOTHING = { held: [], refused: [], conflicts: 0, recovery: [] };

/** A Project with every locally creatable record, made through the repositories before Sync is turned on. */
async function seed(device: Device, key: string) {
  const r = device.repos;
  const project = await r.projectCreate.create(projectInput("Everything", key));
  const pid = project.id;
  await r.settings.update(pid, { description: "About", tint: "amber" });
  const phase = (await r.milestones.listPhases(pid))[0]!;
  const phase2 = await r.milestones.createPhase(pid, { name: "Build", start: "2027-01-01", end: "2027-02-01" });
  const milestone = await r.milestones.createMilestone(pid, { title: "Beta", due: "2027-01-20", phaseId: phase2.id });
  const task = await r.projectTasks.create(pid, { title: "First", phaseId: phase.id, priority: "high", due: "2027-01-10", estimateHours: 2 });
  const second = await r.projectTasks.create(pid, { title: "Second", phaseId: phase2.id });
  await r.projectTasks.update(pid, second.id, { milestoneId: milestone.id }, await rev(device, "projectTasks", second.id));
  await r.projectTasks.update(pid, task.id, { start: "2027-01-05" }, await rev(device, "projectTasks", task.id));
  await r.dependencies.add(pid, second.id, { predecessorId: task.id, type: "FS", lagDays: 0 });
  await r.comments.add(pid, task.id, "A comment");
  await r.projectWork.addChecklistItem(pid, task.id, "one");
  const list = await r.projectWork.addChecklistItem(pid, task.id, "two");
  await r.projectWork.updateChecklistItem(pid, task.id, list.items[0]!.id, { completed: true });
  await r.projectWork.addWorkLog(pid, task.id, { startedAt: "2026-12-20T08:00:00.000Z", endedAt: "2026-12-20T09:30:00.000Z" });
  await r.fields.save(pid, [
    { id: "", name: "Area", type: "single-select", options: ["Ui", "Api"], appliesTo: ["tasks"], required: false },
    { id: "", name: "Points", type: "number", min: 0, max: 100, appliesTo: ["tasks"], required: false },
  ]);
  const fields = await r.fields.list(pid);
  await r.projectWork.setFieldValue(pid, task.id, fields[0]!.id, "Api");
  await r.projectWork.setFieldValue(pid, task.id, fields[1]!.id, "8");
  const risk = await r.projectWork.createRegisterItem(pid, { kind: "RISK", title: "Late", description: "why", severity: "HIGH", mitigation: "plan", probability: 60 });
  await r.projectWork.addRegisterChecklistItem(pid, risk, "call");
  await r.risks.addComment(pid, risk, "Register note");
  const doc = await r.projectWork.createDocument(pid, { title: "Page", body: "# سلام" });
  const goal = await r.projectGoals.create(pid, { title: "Ship", horizon: "SHORT_TERM", description: "desc", milestoneId: milestone.id });
  await r.projectGoals.update(pid, goal.id, { status: "ACTIVE", progress: 40 });
  await r.capacity.saveTemplate(pid, await r.capacity.template(pid, "me"), { timezone: "Asia/Tehran", effectiveFrom: "2027-01-01", weekdays: [480, 480, 480, 480, 0, null, 240] });
  await r.projectWork.assignMember(pid, { accessId: "me", target: { kind: "PHASE", id: phase2.id } });
  return { project, pid, phase, phase2, milestone, task, second, risk, doc, goal, fields };
}

describe("every Project record type against the real server", () => {
  it("first upload with a lost response, two-device round trip, edits, deletes and a conflict", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const s = await seed(a, "ALL");
    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await settle(a);
    expect(await clean(a)).toEqual(NOTHING);
    const waiting = (await a.engine.status()).waiting.map((w) => w.reason).sort();
    console.log("A first upload", (await a.run()).state, waiting, await a.db.outbox.count());

    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);
    expect(await clean(b)).toEqual(NOTHING);
    expect(await view(b)).toEqual(await view(a));
    expect(await b.db.outbox.count()).toBe(0);
    await settle(a);
    expect(await view(a)).toEqual(await view(b));

    // Edits on B of everything that has an edit, then back to A.
    const r = b.repos;
    const { pid } = s;
    await r.milestones.updatePhase(pid, s.phase2.id, { name: "Build 2", end: "2027-02-10" });
    await r.milestones.updateMilestone(pid, s.milestone.id, { done: true, title: "Beta 2" }, await rev(b, "projectMilestones", s.milestone.id));
    await r.projectTasks.update(pid, s.task.id, { phaseId: s.phase2.id, estimateHours: 3 }, await rev(b, "projectTasks", s.task.id));
    const list = await r.projectWork.checklist(pid, s.task.id);
    await r.projectWork.removeChecklistItem(pid, s.task.id, list.items[0]!.id);
    await r.projectWork.updateChecklistItem(pid, s.task.id, list.items[1]!.id, { title: "two!" });
    await r.projectWork.editComment(pid, s.task.id, (await first(b, "projectTaskComments")).id as string, "Edited comment");
    await r.projectWork.voidWorkLog(pid, s.task.id, (await first(b, "projectTaskWorkLogs")).id as string);
    await r.projectWork.setFieldValue(pid, s.task.id, s.fields[0]!.id, "Ui");
    await r.projectWork.setFieldValue(pid, s.task.id, s.fields[1]!.id, null);
    await r.risks.update(pid, s.risk, { severity: "critical", probabilityPercent: 80, status: "mitigating" }, await rev(b, "projectRisks", s.risk));
    await r.projectWork.saveDocument(pid, s.doc.id, { title: "Page 2", body: "new body" }, await rev(b, "projectDocuments", s.doc.id));
    await r.projectGoals.update(pid, s.goal.id, { title: "Ship it", progress: 75 });
    await r.projectGoals.setMilestone(pid, s.goal.id, null);
    await r.capacity.saveTemplate(pid, await r.capacity.template(pid, "me"), { timezone: "Asia/Tehran", effectiveFrom: "2027-01-02", weekdays: [1, 2, 3, 4, 5, 6, 7] });
    await r.projectWork.revokeMemberAssignment(pid, (await first(b, "projectMemberAssignments")).id as string);
    b.state.fault = "drop-push-response";
    await b.run();
    b.restart();
    await settle(b, a);
    expect(await clean(b)).toEqual(NOTHING);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await view(a)).toEqual(await view(b));
    const versions = async (device: Device) => (await all(device, "projectDocumentVersions")).map((v) => `${String(v.version)}:${String(v.title)}:${String(v.body)}`).sort();
    expect(await versions(a)).toEqual(await versions(b));
    expect(await versions(a)).toEqual(["1:Page:# سلام", "2:Page 2:new body"]);

    // A lost response for a batch of creates in the Project's own feed: nothing is created twice.
    const made = await a.repos.projectTasks.create(pid, { title: "Lost", phaseId: s.phase.id });
    await a.repos.comments.add(pid, made.id, "lost comment");
    const lost = (await all(a, "projectTaskComments")).find((c) => c.taskId === made.id)!.id as string;
    await a.repos.projectWork.addWorkLog(pid, made.id, { startedAt: "2026-12-21T08:00:00.000Z", endedAt: "2026-12-21T09:00:00.000Z" });
    const extraMilestone = await a.repos.milestones.createMilestone(pid, { title: "Lost milestone", due: null, phaseId: null });
    await a.repos.projectWork.createDocument(pid, { title: "Lost page", body: "x" });
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await view(a)).toEqual(await view(b));
    expect((await all(b, "projectMilestones")).filter((m) => m.id === extraMilestone.id)).toHaveLength(1);
    expect((await all(b, "projectTasks")).filter((t) => t.title === "Lost")).toHaveLength(1);
    await a.repos.projectWork.deleteComment(pid, made.id, lost);
    await settle(a, b);
    await a.repos.projectTasks.remove(pid, [made.id]);
    await a.repos.milestones.deleteMilestone(pid, extraMilestone.id);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    const logsOfDeleted = async (device: Device) => (await all(device, "projectTaskWorkLogs")).filter((log) => log.taskId === made.id).length;
    expect([await logsOfDeleted(a), await logsOfDeleted(b)]).toEqual([1, 0]);

    // Deletes on A.
    const q = a.repos;
    await q.dependencies.remove(pid, s.second.id, (await first(a, "projectTaskDeps")).id as string);
    await q.projectWork.deleteComment(pid, s.task.id, (await first(a, "projectTaskComments")).id as string);
    await q.projectWork.retireDocument(pid, s.doc.id, await rev(a, "projectDocuments", s.doc.id));
    await q.projectWork.deleteRegisterItem(pid, s.risk);
    await q.fields.remove(pid, s.fields[1]!.id);
    await q.projectTasks.remove(pid, [s.second.id]);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await clean(b)).toEqual(NOTHING);
    for (const name of ["projectTaskDeps", "projectTaskComments", "projectRisks"]) expect(await all(b, name), name).toEqual([]);
    expect((await all(b, "projectFields")).map((f) => f.id)).toEqual([s.fields[0]!.id]);
    expect((await all(b, "projectTasks")).map((t) => t.id)).toEqual([s.task.id]);
    expect((await b.db.table("projectDocuments").get(s.doc.id))!.retiredAt).toBeTruthy();

    // Both sides change the same page and the same goal: nothing is silently overwritten.
    await a.repos.projectGoals.update(pid, s.goal.id, { title: "From A" });
    await b.repos.projectGoals.update(pid, s.goal.id, { title: "From B" });
    await a.run();
    await b.run();
    expect((await b.engine.status()).conflicts).toBe(1);
    const entry = (await b.engine.listRecovery()).find((e) => e.kind === "conflict")!;
    await b.engine.resolve(entry.id, "mine");
    await settle(b, a);
    expect((await first(a, "projectGoals")).title).toBe("From B");

    // Different parts of the same task merge.
    await a.repos.projectWork.addChecklistItem(pid, s.task.id, "from A");
    await b.repos.projectTasks.update(pid, s.task.id, { title: "Renamed on B" }, await rev(b, "projectTasks", s.task.id));
    await a.run();
    await settle(b, a);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await view(a)).toEqual(await view(b));

    // An emptied phase is deleted together with the section made for it.
    await a.repos.projectTasks.update(pid, s.task.id, { phaseId: s.phase.id }, await rev(a, "projectTasks", s.task.id));
    await settle(a, b);
    const extra = await a.repos.milestones.createPhase(pid, { name: "Temp", start: null, end: null });
    const temp = await a.repos.projectTasks.create(pid, { title: "temp", phaseId: extra.id });
    await settle(a, b);
    await a.repos.projectTasks.update(pid, temp.id, { phaseId: s.phase.id }, await rev(a, "projectTasks", temp.id));
    await a.repos.milestones.deletePhase(pid, extra.id);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect((await all(b, "projectPhases")).map((p) => p.id)).not.toContain(extra.id);
  });

  it("syncs edits made through the Personal copy, also what only this client has", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const project = await a.repos.projectCreate.create(projectInput("Copy", "COPY"));
    const phase = (await a.repos.milestones.listPhases(project.id))[0]!;
    const task = await a.repos.projectTasks.create(project.id, { title: "Planned", phaseId: phase.id });
    await a.turnOn();
    await settle(a);
    await b.turnOn();
    await settle(b);

    const personal = async (device: Device) => (await device.db.table("tasks").get(task.id))!;
    const edit = async (device: Device, patch: Record<string, unknown>) => device.repos.tasks.update(task.id, patch as never);
    // Rows written while Sync was off are never replayed.
    const before = await a.db.outbox.count();
    await edit(a, { description: "Written in Personal", date: "2027-01-03", time: "09:30", deadline: "2027-01-08" });
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await a.db.outbox.count()).toBe(before);
    expect(await personal(b)).toMatchObject({ description: "Written in Personal", date: "2027-01-03", time: "09:30", deadline: "2027-01-08" });
    expect((await b.db.table("projectTasks").get(task.id))!.due).toBe("2027-01-08");

    const about = async (device: Device) => (await device.engine.status()).waiting;
    await edit(b, { description: "", time: null, date: "2027-01-04" });
    await settle(b, a);
    expect(await personal(a)).toMatchObject({ date: "2027-01-04", time: null });
    expect((await personal(a)).description).toBeUndefined();
    expect(await about(a)).toEqual([]);

    // The planning only this client has travels as a PROJECT_EXTRA, with the rest.
    await edit(a, { energy: "high", durationMinutes: 25, description: "still goes" });
    await settle(a, b);
    expect(await about(a)).toEqual([]);
    expect(await personal(b)).toMatchObject({ description: "still goes", energy: "high", durationMinutes: 25 });

    await edit(a, { energy: null, durationMinutes: null });
    await settle(a, b);
    expect(await about(a)).toEqual([]);
    expect((await personal(b)).energy ?? null).toBeNull();
    expect((await personal(b)).durationMinutes ?? null).toBeNull();
  });

  it("edits every type on both sides: nothing is lost without a decision, and both devices converge", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const s = await seed(a, "BOTH");
    const { pid } = s;
    await a.turnOn();
    await settle(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);

    const edit = async (device: Device, side: string, day: number) => {
      const r = device.repos;
      await r.projects.setStatus(pid, { health: "on-track", note: `note ${side}` });
      await r.milestones.updatePhase(pid, s.phase2.id, { name: `Phase ${side}` });
      await r.milestones.updateMilestone(pid, s.milestone.id, { title: `Milestone ${side}` }, await rev(device, "projectMilestones", s.milestone.id));
      await r.projectTasks.update(pid, s.task.id, { title: `Task ${side}` }, await rev(device, "projectTasks", s.task.id));
      const list = await r.projectWork.checklist(pid, s.task.id);
      await r.projectWork.updateChecklistItem(pid, s.task.id, list.items[1]!.id, { title: `item ${side}` });
      await r.schedule.updateLink(pid, (await first(device, "projectTaskDeps")).id as string, { type: "FS", lagDays: day });
      await r.projectWork.editComment(pid, s.task.id, (await first(device, "projectTaskComments")).id as string, `comment ${side}`);
      await r.projectWork.voidWorkLog(pid, s.task.id, (await first(device, "projectTaskWorkLogs")).id as string);
      await r.fields.save(pid, (await r.fields.list(pid)).map((field) => (field.id === s.fields[0]!.id ? { ...field, name: `Area ${side}` } : field)));
      await r.projectWork.setFieldValue(pid, s.task.id, s.fields[1]!.id, String(day));
      await r.risks.update(pid, s.risk, { title: `Risk ${side}` }, await rev(device, "projectRisks", s.risk));
      await r.projectWork.saveDocument(pid, s.doc.id, { title: "Page", body: `body ${side}` }, await rev(device, "projectDocuments", s.doc.id));
      await r.projectGoals.update(pid, s.goal.id, { progress: day });
      await r.capacity.saveTemplate(pid, await r.capacity.template(pid, "me"), { timezone: "Asia/Tehran", effectiveFrom: `2027-02-0${day}`, weekdays: [day, 2, 3, 4, 5, 6, 7] });
      await r.projectWork.revokeMemberAssignment(pid, (await first(device, "projectMemberAssignments")).id as string);
    };
    await edit(a, "A", 1);
    await edit(b, "B", 2);
    await settle(a, b);
    const entries = await b.engine.listRecovery();
    console.log("conflicts on B", entries.map((e) => `${e.kind}:${e.type}`).sort(), (await b.engine.status()).refused);
    expect(entries.every((e) => e.kind === "conflict")).toBe(true);
    for (const entry of entries) await b.engine.resolve(entry.id, "mine");
    await settle(b, a, b, a);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await clean(b)).toEqual(NOTHING);
    expect(await view(a)).toEqual(await view(b));
    expect((await first(a, "projectRisks")).title).toBe("Risk B");
    expect((await a.db.table("projectTasks").get(s.task.id))!.title).toBe("Task B");

    // A converted risk, a deleted milestone and a removed register item reach the other side.
    await a.repos.risks.convert(pid, s.risk, await rev(a, "projectRisks", s.risk));
    const spare = await a.repos.milestones.createMilestone(pid, { title: "Spare", due: null, phaseId: null });
    await settle(a, b);
    expect(await view(a)).toEqual(await view(b));
    await b.repos.milestones.deleteMilestone(pid, spare.id);
    await b.repos.projectWork.removeRegisterChecklistItem(pid, s.risk, ((await b.db.table("projectRisks").get(s.risk))!.checklist as { id: string }[])[0]!.id);
    await settle(b, a);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await clean(b)).toEqual(NOTHING);
    expect(await view(a)).toEqual(await view(b));
    expect((await all(a, "projectMilestones")).map((m) => m.id)).toEqual([s.milestone.id]);
  });

  it("purges every row of a revoked member's copy and keeps only the unsent work", async () => {
    const owner = await createAccount();
    const a = await createDevice(owner);
    const s = await seed(a, "GONE");
    await a.turnOn();
    await settle(a);
    const scopeId = (await a.engine.status()).scopes.find((scope) => scope.scopeId)!.scopeId;
    const member = await createAccount();
    const membership = await invite(owner, scopeId, member);
    const m = await createDevice(member);
    await m.turnOn();
    await settle(m);
    expect((await all(m, "projectTasks")).length).toBe(2);
    expect((await all(m, "projectRisks")).length).toBe(1);
    await expect(m.repos.projectWork.addChecklistItem(s.pid, s.task.id, "no")).rejects.toThrow();
    // Work only this device has: a row written here (as by an older tab that had not seen the hold).
    await m.db.table("projectMilestones").put({ id: "local-milestone", projectId: s.pid, title: "only here", due: null, phaseId: null, done: false, rev: 1, updatedAt: 1 });

    await rest(owner, "PATCH", `spaces/${scopeId}/memberships/${membership.id}`, { state: "REVOKED", memberRole: "MEMBER" }, { "If-Match": `"${membership.revision}"` });
    await m.run();
    const left: Record<string, number> = {};
    for (const name of m.db.tables.map((t) => t.name).filter((n) => n.startsWith("project") || n === "tasks")) {
      const count = await m.db.table(name).count();
      if (count) left[name] = count;
    }
    expect(left).toEqual({});
    expect((await m.db.table("syncRecords").toArray()).filter((r) => r.type.startsWith("P") || r.type === "SECTION" || r.type === "MILESTONE")).toEqual([]);
    const [entry] = await m.engine.listRecovery();
    const kept = entry!.local as Record<string, Record<string, unknown>[]>;
    console.log("kept for the member", Object.fromEntries(Object.entries(kept).map(([k, v]) => [k, v.length])));
    expect(kept.projectMilestones?.map((row) => row.id)).toEqual(["local-milestone"]);
    expect(Object.keys(kept).filter((k) => k !== "projectMilestones")).toEqual([]);
  });

  it("deletes a phase after its tasks were deleted, reschedules a chain, keeps a cancelled task cancelled", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "Edges", key: "EDGE", template: "blank", startDate: "", endDate: "" });
    const pid = project.id;
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const one = await a.repos.projectTasks.create(pid, { title: "one", phaseId: phase.id, due: "2027-01-05" });
    const two = await a.repos.projectTasks.create(pid, { title: "two", phaseId: phase.id, due: "2027-01-08" });
    await a.repos.projectTasks.update(pid, one.id, { start: "2027-01-04" }, await rev(a, "projectTasks", one.id));
    await a.repos.projectTasks.update(pid, two.id, { start: "2027-01-07" }, await rev(a, "projectTasks", two.id));
    await a.repos.schedule.addLink(pid, { predecessorId: one.id, successorId: two.id, type: "FS", lagDays: 0 });
    await a.turnOn();
    await settle(a);
    await b.turnOn();
    await settle(b);

    // Moving the first task pushes the second: both reschedules have to arrive despite the server's link check.
    const preview = await a.repos.schedule.preview(pid, { itemId: one.id, start: "2027-01-10", end: "2027-01-12" }, "cascade");
    await a.repos.schedule.apply(pid, preview.moves);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await view(a)).toEqual(await view(b));

    // Cancelled online: it stays cancelled through an edit made here.
    const scopeId = (await a.engine.status()).scopes.find((scope) => scope.scopeId)!.scopeId;
    const online = (await rest(account, "GET", `projects/${scopeId}/tasks/${two.id}`)) as unknown as { revision: number };
    await rest(account, "PATCH", `projects/${scopeId}/tasks/${two.id}`, { status: "CANCELED" }, { "If-Match": `"${online.revision}"`, "Idempotency-Key": crypto.randomUUID() });
    await settle(a);
    // The kanban board had no column for it: it gets one instead of showing the task as not started.
    const column = (await a.db.table("projectTasks").get(two.id))!.statusId as string;
    expect((await a.db.table("projectWorkflows").get(pid))!.workflow.statuses.find((s: { id: string }) => s.id === column).category).toBe("canceled");
    await a.repos.projectTasks.update(pid, two.id, { title: "two, renamed" }, await rev(a, "projectTasks", two.id));
    await settle(a);
    expect(await rest(account, "GET", `projects/${scopeId}/tasks/${two.id}`)).toMatchObject({ status: "CANCELED", title: "two, renamed" });

    // Phase with deleted tasks only.
    const temp = await a.repos.milestones.createPhase(pid, { name: "Temp", start: null, end: null });
    const gone = await a.repos.projectTasks.create(pid, { title: "gone", phaseId: temp.id });
    await settle(a);
    await a.repos.projectTasks.remove(pid, [gone.id]);
    await settle(a);
    await a.repos.milestones.deletePhase(pid, temp.id);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect((await all(b, "projectPhases")).map((p) => p.id)).toEqual([phase.id]);
    const theirs = (await b.db.table("projectTasks").get(two.id))!.statusId as string;
    expect((await b.db.table("projectWorkflows").get(pid))!.workflow.statuses.find((x: { id: string }) => x.id === theirs).category).toBe("canceled");

    // A milestone whose only task was deleted: the server has no way to unlink it.
    const milestone = await a.repos.milestones.createMilestone(pid, { title: "Held", due: null, phaseId: null });
    const linked = await a.repos.projectTasks.create(pid, { title: "linked", phaseId: phase.id });
    await a.repos.projectTasks.update(pid, linked.id, { milestoneId: milestone.id }, await rev(a, "projectTasks", linked.id));
    await settle(a);
    await a.repos.projectTasks.remove(pid, [linked.id]);
    await a.repos.milestones.deleteMilestone(pid, milestone.id);
    await settle(a);
    expect((await clean(a)).refused.map((r) => `${r.record.split("|")[0]}:${r.code}`)).toEqual(["MILESTONE:RESOURCE_IN_USE"]);

    // Two separate edits of something only this client has: the later one arrives.
    const energy = async (value: string) => a.repos.tasks.update(one.id, { energy: value } as never);
    await energy("high");
    await a.run();
    await energy("low");
    await a.run();
    await settle(a, b);
    expect((await a.engine.status()).waiting).toEqual([]);
    expect((await b.db.table("tasks").get(one.id))!.energy).toBe("low");
  });

  it("sends no deletion for a deleted Project, also after its local recovery window has passed", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const s = await seed(a, "PURGE");
    await a.turnOn();
    await settle(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);

    await a.repos.settings.remove(s.pid, { name: "Everything", password: "" });
    const later = makeRepoContext();
    await purgeExpiredProjects(a.db, { ...later, clock: () => Date.now() + 8 * 86_400_000 });
    expect(await a.db.table("projects").get(s.pid)).toBeUndefined();

    await b.repos.milestones.updatePhase(s.pid, s.phase2.id, { name: "Still here" });
    await b.repos.risks.update(s.pid, s.risk, { title: "Still a risk" }, await rev(b, "projectRisks", s.risk));
    await b.repos.projectWork.editComment(s.pid, s.task.id, (await first(b, "projectTaskComments")).id as string, "still a comment");
    await settle(b, a, b);
    expect((await a.engine.status()).refused).toEqual([]);
    expect(a.pushes.join("").match(/_DELETE/g)).toBeNull();
    const c = await createDevice(account);
    await c.turnOn();
    await settle(c);
    const now = await view(c);
    const before = await view(b);
    for (const name of Object.keys(UNCARRIED).filter((n) => n !== "tasks")) expect(now[name]!.length, name).toBe(before[name]!.length);
  });

  it("lists page history saved before Sync was on, syncs a same-day chain, and sends an Undo as a restore", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "Days", key: "DAYS", template: "blank", startDate: "", endDate: "" });
    const pid = project.id;
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const one = await a.repos.projectTasks.create(pid, { title: "one", phaseId: phase.id, due: "2027-01-05" });
    const two = await a.repos.projectTasks.create(pid, { title: "two", phaseId: phase.id, due: "2027-01-05" });
    await a.repos.projectTasks.update(pid, one.id, { start: "2027-01-05" }, await rev(a, "projectTasks", one.id));
    await a.repos.projectTasks.update(pid, two.id, { start: "2027-01-05" }, await rev(a, "projectTasks", two.id));
    await a.repos.schedule.addLink(pid, { predecessorId: one.id, successorId: two.id, type: "FS", lagDays: 0 });
    const doc = await a.repos.projectWork.createDocument(pid, { title: "History", body: "v1" });
    await a.repos.projectWork.saveDocument(pid, doc.id, { title: "History", body: "v2" }, await rev(a, "projectDocuments", doc.id));
    await a.repos.projectWork.saveDocument(pid, doc.id, { title: "History", body: "v3" }, await rev(a, "projectDocuments", doc.id));
    await a.turnOn();
    await settle(a);
    expect((await a.engine.status()).waiting).toEqual([]);
    expect(await clean(a)).toEqual(NOTHING);
    await b.turnOn();
    await settle(b);
    // Every save made before Sync was on reached the server as its own version.
    expect((await all(b, "projectDocumentVersions")).map((v) => `${String(v.version)}:${String(v.body)}`).sort()).toEqual(["1:v1", "2:v2", "3:v3"]);

    const preview = await a.repos.schedule.preview(pid, { itemId: one.id, start: "2027-01-09", end: "2027-01-09" }, "cascade");
    expect(preview.moves.map((m) => m.to)).toEqual([{ start: "2027-01-09", end: "2027-01-09" }, { start: "2027-01-09", end: "2027-01-09" }]);
    await a.repos.schedule.apply(pid, preview.moves);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    for (const id of [one.id, two.id]) expect(await b.db.table("projectTasks").get(id)).toMatchObject({ start: "2027-01-09", due: "2027-01-09" });

    await a.repos.projectTasks.remove(pid, [two.id]);
    await settle(a);
    await restoreRemovedProjectTasks(a.db, makeRepoContext(), pid, [two.id]);
    await settle(a, b);
    await settle(a, b);
    expect(await clean(a)).toEqual(NOTHING);
    expect(await clean(b)).toEqual(NOTHING);
    for (const device of [a, b]) {
      expect(await device.db.table("projectTasks").get(two.id)).toMatchObject({ title: "two" });
      expect(await device.db.table("projectTaskDeps").count()).toBe(1);
    }
  });
});

describe("a shared Project on a member's device", () => {
  async function shared(key: string) {
    const account = await createAccount();
    const a = await createDevice(account);
    const { pid } = await seed(a, key);
    await a.repos.files.createFolder(pid, "Plans");
    await a.turnOn();
    await settle(a);
    const scopeId = (await all(a, "syncState")).find((row) => row.projectId === pid)!.scopeId as string;
    const member = await createAccount();
    const membership = await invite(account, scopeId, member);
    const m = await createDevice(member);
    await m.turnOn();
    await m.run();
    return { a, m, pid, member, account, scopeId, membership };
  }

  it("keeps the owner's authorship on the first download", async () => {
    const { m } = await shared("AUTH");
    const authors = [...(await all(m, "projectTaskComments")), ...(await all(m, "projectRiskComments"))].map((row) => row.authorId);
    expect(authors.length).toBeGreaterThan(1);
    expect(authors).not.toContain(LOCAL_USER_ID);
  });

  it("follows REST after an archive, never treats a member as owner, and purges a revoked member", async () => {
    const { a, m, pid, member, account, scopeId, membership } = await shared("HIDE");
    expect((await all(m, "localFileFolders")).map((f) => f.name)).toEqual(["Plans"]);
    await a.repos.settings.archive(pid);
    await settle(a, m);
    expect((await all(a, "localFileFolders")).map((f) => f.name)).toEqual(["Plans"]);
    const shown = (await rest(member, "GET", `projects/${pid}/file-folders?limit=100`)) as unknown as { items: { title: string }[] };
    expect((await all(m, "localFileFolders")).map((f) => f.name)).toEqual(shown.items.map((f) => f.title));
    expect((await all(m, "syncState")).filter((row) => row.own)).toEqual([]);
    await rest(account, "PATCH", `spaces/${scopeId}/memberships/${membership.id}`, { state: "REVOKED", memberRole: "MEMBER" }, { "If-Match": `"${membership.revision}"` });
    await m.run();
    expect(await all(m, "localFileFolders")).toEqual([]);
    expect(await all(m, "projects")).toEqual([]);
  });
});
