import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApiProjectGoals } from "./api-project-goals";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiProjectWork } from "./api-project-work";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P04 · PRJ-2…PRJ-5 env-gated local-live journey through the Client's own adapters against a LOCAL Backend with an
 * isolated synthetic database (never production): workflow publish and binding, fields, checklist, time, comments,
 * bulk plan, register items, responsibilities, allocations and workload, snapshots, documents, health, scope
 * history and the goal link.
 *   API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN API_LIVE_EMAIL API_LIVE_PASSWORD API_LIVE_MAIL_SINK
 */

type Outcome = "PASS" | "FAIL";
const results: { op: string; outcome: Outcome; note: string }[] = [];
async function step(op: string, run: () => Promise<string | void>) {
  try {
    results.push({ op, outcome: "PASS", note: (await run()) ?? "" });
  } catch (error) {
    const e = error as { code?: string; status?: number; message?: string };
    results.push({ op, outcome: "FAIL", note: `${e.code ?? e.status ?? ""} ${e.message ?? String(error)}`.trim() });
  }
}
afterAll(() => console.log("P04 WORK LIVE RESULTS\n" + results.map((r) => `${r.outcome.padEnd(5)} ${r.op}${r.note ? " — " + r.note : ""}`).join("\n")));

const origin = process.env.API_LIVE_ORIGIN!;
const trusted = process.env.API_LIVE_TRUSTED_ORIGIN!;
const sink = process.env.API_LIVE_MAIL_SINK;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = "Synthetic-Pass-2026!";

async function register(email: string, name: string) {
  const headers = { "Content-Type": "application/json", Origin: trusted };
  let up: Response;
  for (let attempt = 0; ; attempt += 1) {
    up = await fetch(`${origin}/api/v1/auth/sign-up/email`, { method: "POST", headers, body: JSON.stringify({ name, email, password: PASSWORD, callbackURL: `${trusted}/verify-email` }) });
    if (up.status !== 429 || attempt > 4) break;
    await sleep((Number(up.headers.get("Retry-After")) || 10) * 1000 + 500);
  }
  if (up.status >= 300) throw new Error("sign-up " + up.status);
  await sleep(400);
  const files = readdirSync(sink!).map((file) => join(sink!, file)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const mail = files.map((file) => JSON.parse(readFileSync(file, "utf8")) as { to: string; url?: string; kind: string }).find((item) => item.to === email && item.kind === "verify-email");
  if (!mail?.url) throw new Error("no verification mail");
  const response = await fetch(mail.url, { redirect: "manual", headers: { Origin: trusted } });
  if (response.status >= 400) throw new Error("verify " + response.status);
}

describe.skipIf(!liveConfigured || !sink)("P04 PRJ-2..5 (live, local)", () => {
  it("runs the task-depth and project-level journeys from a Blank Project", async () => {
    const stamp = Date.now().toString(36);
    const email = `p04w-owner-${stamp}@example.test`;
    await register(email, "Wes Worker");
    await sleep(11_000);
    const owner = await liveSession({ email, password: PASSWORD });
    const repos = createApiProjectRepositories(owner.client, { today: () => owner.today });
    const work = createApiProjectWork(owner.client);
    let projectId = "";
    let phaseId = "";
    let taskId = "";
    let me = "";
    try {
      await step("setup: Blank Project, first phase, first task (before any workflow)", async () => {
        const summary = await repos.projectCreate.create({ name: `P04w ${stamp}`, key: `W${stamp.slice(-4).toUpperCase()}`, startDate: owner.today, endDate: "2027-12-31", template: "blank" });
        projectId = summary.id;
        phaseId = (await repos.milestones.createPhase(projectId, { name: "Build", start: null, end: null })).id;
        taskId = (await repos.projectTasks.create(projectId, { title: "Task A", phaseId })).id;
        me = (await repos.projectTasks.members(projectId))[0]!.id;
      });
      await step("PRJ-2: publish a workflow draft (v1); the existing task is not migrated", async () => {
        await repos.workflowDrafts.saveDraft(projectId, {
          statuses: [
            { id: "s-todo", name: "To do", category: "todo" },
            { id: "s-doing", name: "Doing", category: "active" },
            { id: "s-done", name: "Done", category: "done" },
          ],
          transitions: { "s-todo": ["s-doing"], "s-doing": ["s-done"] },
        });
        await repos.workflowDrafts.publish(projectId, {});
        const state = await work.workflowOf(projectId, taskId);
        expect(state.binding).toBeNull();
        expect(state.moveTo?.version).toBe(1);
      });
      let boundId = "";
      await step("PRJ-2: a task created now starts on the published version; the older task is moved explicitly", async () => {
        boundId = (await repos.projectTasks.create(projectId, { title: "Task B", phaseId })).id;
        const b = await work.workflowOf(projectId, boundId);
        expect(b.binding).toMatchObject({ version: 1, stateLabel: "To do" });
        expect(b.moveTo).toBeNull();
        const moved = await work.bindToLatest(projectId, taskId);
        expect(moved.binding?.version).toBe(1);
      });
      await step("PRJ-2: metadata history lists changes; approvals list is empty without an approval edge", async () => {
        expect((await work.history(projectId, taskId)).length).toBeGreaterThan(0);
        expect((await work.workflowOf(projectId, taskId)).approvals).toEqual([]);
      });
      await step("PRJ-3: custom field value set, searched and read back", async () => {
        await repos.fields.save(projectId, [{ name: "Stage", type: "single-select", options: ["Alpha", "Beta"], appliesTo: ["tasks"], required: false }]);
        const field = (await work.fields(projectId, taskId)).fields.find((item) => item.name === "Stage")!;
        const after = await work.setFieldValue(projectId, taskId, field.fieldId, field.options.find((option) => option.label === "Beta")!.id);
        expect(after.fields.find((item) => item.name === "Stage")!.display).toBe("Beta");
        expect((await work.searchByField(projectId, { fieldId: field.fieldId, operator: "EQ", value: "Beta" })).map((hit) => hit.id)).toContain(taskId);
        expect((await work.searchByField(projectId, { fieldId: field.fieldId, operator: "EQ", value: "Alpha" })).map((hit) => hit.id)).not.toContain(taskId);
      });
      await step("PRJ-3: checklist add, toggle, remove", async () => {
        const added = await work.addChecklistItem(projectId, taskId, "Draft");
        expect(added.total).toBe(1);
        expect((await work.updateChecklistItem(projectId, taskId, added.items[0]!.id, { completed: true })).done).toBe(1);
        expect((await work.removeChecklistItem(projectId, taskId, added.items[0]!.id)).total).toBe(0);
      });
      await step("PRJ-3: work log add and void", async () => {
        const logs = await work.addWorkLog(projectId, taskId, { startedAt: "2027-01-05T09:00:00.000Z", endedAt: "2027-01-05T10:00:00.000Z" });
        expect(logs.filter((log) => !log.voided)).toHaveLength(1);
        expect((await work.voidWorkLog(projectId, taskId, logs[0]!.id)).every((log) => log.voided)).toBe(true);
      });
      await step("PRJ-3: comment edit, history, delete; activity feed", async () => {
        const comment = await repos.comments.add(projectId, taskId, "first words");
        await work.editComment(projectId, taskId, comment.id, "better words");
        expect((await work.commentHistory(projectId, taskId, comment.id)).map((version) => version.body)).toContain("first words");
        await work.deleteComment(projectId, taskId, comment.id);
        expect((await work.activity(projectId, taskId)).length).toBeGreaterThan(0);
      });
      await step("PRJ-3: bulk change plan (all-or-nothing) updates the priority of several tasks", async () => {
        const result = await repos.projectTasks.bulkUpdate(projectId, [taskId, boundId], { priority: "high" });
        expect(result.failedIds).toEqual([]);
        expect(result.updated.map((task) => task.priority)).toEqual(["high", "high"]);
      });
      await step("PRJ-4: register item create, checklist add and remove, delete", async () => {
        const id = await work.createRegisterItem(projectId, { kind: "RISK", title: "Vendor late", description: "", severity: "HIGH", mitigation: "Second vendor", probability: 60 });
        await work.addRegisterChecklistItem(projectId, id, "Call vendor");
        const item = await repos.risks.get(projectId, id);
        expect(item.checklist?.map((entry) => entry.text)).toEqual(["Call vendor"]);
        await work.removeRegisterChecklistItem(projectId, id, item.checklist![0]!.id);
        await work.deleteRegisterItem(projectId, id);
        expect((await repos.risks.list(projectId)).map((risk) => risk.id)).not.toContain(id);
      });
      await step("PRJ-5: responsibility assign and revoke", async () => {
        const rows = await work.assignMember(projectId, { accessId: me, target: { kind: "PHASE", id: phaseId } });
        const row = rows.find((item) => !item.revokedAt)!;
        expect(row.target.name).toBe("Build");
        const after = await work.revokeMemberAssignment(projectId, row.id);
        expect(after.find((item) => item.id === row.id)!.revokedAt).not.toBeNull();
      });
      await step("PRJ-5: a work allocation shows in the server workload; unknown capacity stays null", async () => {
        await repos.projectTasks.update(projectId, taskId, { assigneeIds: [me] }, (await repos.projectTasks.get(projectId, taskId)).revision);
        await repos.assignments.accept(projectId, taskId, (await repos.projectTasks.get(projectId, taskId)).revision);
        await work.saveAllocation(projectId, { taskId, accessId: me, date: owner.today, plannedMinutes: 90 });
        const range = { from: owner.today, to: addDaysToDay(owner.today, 6) };
        const list = await work.allocations(projectId, range);
        expect(list.find((item) => item.taskId === taskId)?.plannedMinutes).toBe(90);
        await work.saveAllocation(projectId, { id: list[0]!.id, taskId, accessId: me, date: owner.today, plannedMinutes: 120 });
        const mine = (await work.workload(projectId, range))?.find((row) => row.accessId === me);
        expect(mine?.allocatedMinutes).toBe(120);
        return `capacity ${mine?.capacityMinutes}`;
      });
      await step("PRJ-5: report snapshot, documents with versions, health, scope history", async () => {
        const toAt = new Date().toISOString();
        const snapshot = await work.createSnapshot(projectId, { fromAt: new Date(Date.parse(toAt) - 30 * 86_400_000).toISOString(), toAt });
        expect((await work.snapshots(projectId)).map((item) => item.id)).toContain(snapshot.id);
        const doc = await work.createDocument(projectId, { title: "Brief", body: "v1" });
        const saved = await work.saveDocument(projectId, doc.id, { title: "Brief", body: "v2" }, doc.revision);
        expect((await work.documentVersions(projectId, doc.id)).length).toBeGreaterThanOrEqual(2);
        await work.retireDocument(projectId, doc.id, saved.revision);
        expect((await work.documents(projectId)).map((item) => item.id)).not.toContain(doc.id);
        expect((await work.health(projectId))?.state).toBeTruthy();
        expect((await work.scopeHistory(projectId)).length).toBeGreaterThan(0);
      });
      await step("FND-6: Project goal linked to a task", async () => {
        const goal = await createApiProjectGoals(owner.client).create(projectId, { title: "Ship", horizon: "SHORT_TERM", description: "", milestoneId: null });
        await work.linkGoal(projectId, goal.id, taskId);
      });
    } finally {
      owner.end();
    }
    const failed = results.filter((item) => item.outcome === "FAIL");
    expect(failed, failed.map((item) => `${item.op}: ${item.note}`).join("\n")).toEqual([]);
  }, 400_000);
});
