import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApiProjectRepositories } from "./api-project-repositories";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P04 · PRJ-1 env-gated local-live journey through the Client's own adapters against a LOCAL Backend with an
 * isolated synthetic database (never production): a Blank Project created through the Client can get its first
 * phase, a first task with dates, subtasks and a milestone, and the dated task appears on the Timeline/Gantt graph.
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
afterAll(() => console.log("P04 STRUCTURE LIVE RESULTS\n" + results.map((r) => `${r.outcome.padEnd(5)} ${r.op}${r.note ? " — " + r.note : ""}`).join("\n")));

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

describe.skipIf(!liveConfigured || !sink)("P04 PRJ-1 structure (live, local)", () => {
  it("first phase → first task with dates → subtask → milestone → Timeline graph, from a Blank Project", async () => {
    const stamp = Date.now().toString(36);
    const email = `p04-owner-${stamp}@example.test`;
    await register(email, "Pia Planner");
    await sleep(11_000);
    const owner = await liveSession({ email, password: PASSWORD });
    const repos = createApiProjectRepositories(owner.client, { today: () => owner.today });
    let projectId = "";
    try {
      await step("create a Blank Project through the Client", async () => {
        const summary = await repos.projectCreate.create({ name: `P04 live ${stamp}`, key: `P${stamp.slice(-4).toUpperCase()}`, startDate: owner.today, endDate: "2027-12-31", template: "blank" });
        projectId = summary.id;
      });
      await step("a Blank Project has no phase, so no task can be created yet (the gap PRJ-1 closes)", async () => {
        expect(await repos.milestones.listPhases(projectId)).toEqual([]);
        await expect(repos.projectTasks.create(projectId, { title: "Too early", phaseId: "none" })).rejects.toBeTruthy();
      });
      let phaseId = "";
      await step("create the first phase (with its default section)", async () => {
        const phase = await repos.milestones.createPhase(projectId, { name: "Discovery", start: owner.today, end: "2027-03-31" });
        phaseId = phase.id;
        expect((await repos.milestones.listPhases(projectId)).map((item) => item.name)).toEqual(["Discovery"]);
      });
      let taskId = "";
      await step("create the first task in the phase from the Client, then set start and due", async () => {
        const task = await repos.projectTasks.create(projectId, { title: "First task", phaseId });
        taskId = task.id;
        const updated = await repos.projectTasks.update(projectId, taskId, { start: "2027-01-05", due: "2027-01-20" }, task.revision);
        expect(updated.due).toBe("2027-01-20");
        const detail = await repos.taskDetails.get(projectId, taskId);
        expect(detail.start).toBe("2027-01-05");
      });
      await step("a start after the due day is refused and changes nothing", async () => {
        const current = await repos.projectTasks.get(projectId, taskId);
        await expect(repos.projectTasks.update(projectId, taskId, { start: "2027-02-01", due: "2027-01-20" }, current.revision)).rejects.toMatchObject({ code: "invalid" });
        expect((await repos.projectTasks.get(projectId, taskId)).due).toBe("2027-01-20");
      });
      await step("the dated task appears on the Timeline/Gantt graph with its start and due", async () => {
        const graph = await repos.schedule.graph(projectId);
        const item = graph.items.find((candidate) => candidate.id === taskId);
        expect(item).toBeTruthy();
        expect([item!.start, item!.end]).toEqual(["2027-01-05", "2027-01-20"]);
      });
      await step("add a subtask and detach it again", async () => {
        const added = await repos.taskDetails.addSubtask(projectId, taskId, "Write brief");
        expect(added.subtasks.map((item) => item.title)).toEqual(["Write brief"]);
        const detached = await repos.taskDetails.detachSubtask(projectId, taskId, added.subtasks[0]!.id);
        expect(detached.subtasks).toEqual([]);
      });
      let milestoneId = "";
      await step("create a milestone under the phase, mark it reached, reopen it", async () => {
        const milestone = await repos.milestones.createMilestone(projectId, { title: "Kickoff", phaseId, due: "2027-01-10" });
        milestoneId = milestone.id;
        const reached = await repos.milestones.updateMilestone(projectId, milestoneId, { done: true }, milestone.revision ?? 1);
        expect(reached.done).toBe(true);
        const reopened = await repos.milestones.updateMilestone(projectId, milestoneId, { done: false }, reached.revision ?? 1);
        expect(reopened.done).toBe(false);
      });
      await step("a phase that still holds a task cannot be deleted (nothing changes); an empty one can", async () => {
        await expect(repos.milestones.deletePhase(projectId, phaseId)).rejects.toMatchObject({ code: "conflict", message: "in-use" });
        expect((await repos.milestones.listPhases(projectId)).map((item) => item.id)).toContain(phaseId);
        const spare = await repos.milestones.createPhase(projectId, { name: "Spare", start: null, end: null });
        await repos.milestones.deletePhase(projectId, spare.id);
        expect((await repos.milestones.listPhases(projectId)).map((item) => item.id)).not.toContain(spare.id);
      });
      await step("delete the milestone", async () => {
        await repos.milestones.deleteMilestone(projectId, milestoneId);
        expect((await repos.milestones.listMilestones(projectId)).map((item) => item.id)).not.toContain(milestoneId);
      });
    } finally {
      owner.end();
    }
    const failed = results.filter((item) => item.outcome === "FAIL");
    expect(failed, failed.map((item) => `${item.op}: ${item.note}`).join("\n")).toEqual([]);
  }, 300_000);
});
