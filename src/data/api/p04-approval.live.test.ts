import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApiProjectRepositories } from "./api-project-repositories";
import { createApiProjectWork } from "./api-project-work";
import { liveConfigured, liveSession } from "./live-support";

/*
 * P04 · approval-gated transitions, end to end against a LOCAL Backend with an isolated synthetic database:
 * the Workflow editor's own repository saves an approver on a transition, publishing keeps existing tasks on
 * their version, the gated transition waits for an approval, a designated member approves or rejects, and the
 * requester (self-approval) and an undesignated member are refused.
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
afterAll(() => console.log("P04 APPROVAL LIVE RESULTS\n" + results.map((r) => `${r.outcome.padEnd(5)} ${r.op}${r.note ? " — " + r.note : ""}`).join("\n")));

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

describe.skipIf(!liveConfigured || !sink)("P04 approval-gated transitions (live, local)", () => {
  it("configure, publish, request, refuse the wrong people, approve, reject, never migrate", async () => {
    const stamp = Date.now().toString(36);
    const emails = { owner: `p04a-owner-${stamp}@example.test`, approver: `p04a-appr-${stamp}@example.test`, other: `p04a-other-${stamp}@example.test` };
    await register(emails.owner, "Olga Owner");
    await register(emails.approver, "Abel Approver");
    await register(emails.other, "Otto Other");
    const session = async (email: string) => {
      await sleep(11_000);
      return liveSession({ email, password: PASSWORD });
    };
    const owner = await session(emails.owner);
    const approver = await session(emails.approver);
    const other = await session(emails.other);
    const today = () => owner.today;
    const repos = createApiProjectRepositories(owner.client, { today });
    const work = createApiProjectWork(owner.client);
    const workApprover = createApiProjectWork(approver.client);
    const workOther = createApiProjectWork(other.client);
    let projectId = "";
    let phaseId = "";
    let approverId = "";
    const statusId = async (name: string) => (await repos.workflows.published(projectId)).statuses.find((status) => status.name === name)!.id;
    try {
      await step("setup: project, phase, two invited members who accept", async () => {
        projectId = (await repos.projectCreate.create({ name: `P04a ${stamp}`, key: `A${stamp.slice(-4).toUpperCase()}`, startDate: owner.today, endDate: "2027-12-31", template: "blank" })).id;
        phaseId = (await repos.milestones.createPhase(projectId, { name: "Build", start: null, end: null })).id;
        await repos.memberInvites.send(projectId, [emails.approver, emails.other], "member");
        for (const [client, label] of [[approver.client, "approver"], [other.client, "other"]] as const) {
          const invitations = createApiProjectRepositories(client, { today }).invitations;
          const mine = await invitations.listMine();
          expect(mine.length, label).toBeGreaterThan(0);
          await invitations.accept(mine[0]!.id);
        }
        const members = await repos.projectTasks.members(projectId);
        approverId = members.find((person) => person.name === "Abel Approver")!.id;
        expect(approverId).toBeTruthy();
      });
      await step("the editor's repository saves an approval-gated transition and reads it back", async () => {
        const saved = await repos.workflowDrafts.saveDraft(projectId, {
          statuses: [{ id: "s-todo", name: "To do", category: "todo" }, { id: "s-doing", name: "Doing", category: "active" }, { id: "s-done", name: "Done", category: "done" }],
          transitions: { "s-todo": ["s-doing"], "s-doing": ["s-done"] },
          approvals: { "s-todo>s-doing": [approverId] },
        });
        const gated = Object.entries(saved.approvals ?? {});
        expect(gated).toHaveLength(1);
        expect(gated[0]![1]).toEqual([approverId]);
        // an unknown approver is refused before any request
        await expect(repos.workflowDrafts.saveDraft(projectId, { statuses: saved.statuses, transitions: saved.transitions, approvals: { [gated[0]![0]]: ["00000000-0000-4000-8000-000000000000"] } })).rejects.toMatchObject({ code: "invalid" });
        await repos.workflowDrafts.publish(projectId, {});
      });
      let taskId = "";
      await step("a gated transition does not move the task; it waits for approval", async () => {
        taskId = (await repos.projectTasks.create(projectId, { title: "Gated", phaseId })).id;
        expect((await work.workflowOf(projectId, taskId)).binding?.stateLabel).toBe("To do");
        const task = await repos.projectTasks.get(projectId, taskId);
        await repos.projectTasks.transition(projectId, taskId, await statusId("Doing"), task.revision);
        const state = await work.workflowOf(projectId, taskId);
        expect(state.binding?.stateLabel).toBe("To do");
        expect(state.approvals.filter((approval) => approval.state === "REQUESTED")).toHaveLength(1);
      });
      await step("the requester cannot approve their own request; an undesignated member cannot decide", async () => {
        const approval = (await work.workflowOf(projectId, taskId)).approvals.find((item) => item.state === "REQUESTED")!;
        await expect(work.decideApproval(projectId, taskId, approval.id, "approve")).rejects.toMatchObject({ code: "forbidden" });
        await expect(workOther.decideApproval(projectId, taskId, approval.id, "approve")).rejects.toMatchObject({ code: "forbidden" });
        await expect(workOther.decideApproval(projectId, taskId, approval.id, "reject")).rejects.toMatchObject({ code: "forbidden" });
        expect((await work.workflowOf(projectId, taskId)).binding?.stateLabel).toBe("To do");
      });
      await step("the designated approver approves and the task moves", async () => {
        const approval = (await workApprover.workflowOf(projectId, taskId)).approvals.find((item) => item.state === "REQUESTED")!;
        const after = await workApprover.decideApproval(projectId, taskId, approval.id, "approve");
        expect(after.binding?.stateLabel).toBe("Doing");
        expect(after.approvals.find((item) => item.id === approval.id)?.state).toBe("APPROVED");
      });
      await step("a rejection leaves the task where it was", async () => {
        const second = (await repos.projectTasks.create(projectId, { title: "Rejected", phaseId })).id;
        const task = await repos.projectTasks.get(projectId, second);
        await repos.projectTasks.transition(projectId, second, await statusId("Doing"), task.revision);
        const approval = (await workApprover.workflowOf(projectId, second)).approvals.find((item) => item.state === "REQUESTED")!;
        const after = await workApprover.decideApproval(projectId, second, approval.id, "reject");
        expect(after.binding?.stateLabel).toBe("To do");
        expect(after.approvals.find((item) => item.id === approval.id)?.state).toBe("REJECTED");
      });
      await step("publishing a new version never migrates existing tasks", async () => {
        await repos.workflowDrafts.saveDraft(projectId, {
          statuses: (await repos.workflows.published(projectId)).statuses.filter((status) => !status.key).map((status) => ({ ...status })),
          transitions: (await repos.workflows.published(projectId)).transitions,
        });
        const before = await work.workflowOf(projectId, taskId);
        await repos.workflowDrafts.publish(projectId, {});
        const after = await work.workflowOf(projectId, taskId);
        expect(after.binding?.version).toBe(before.binding?.version);
        expect(after.moveTo?.version).toBe((before.binding?.version ?? 0) + 1);
      });
    } finally {
      owner.end();
      approver.end();
      other.end();
    }
    const failed = results.filter((item) => item.outcome === "FAIL");
    expect(failed, failed.map((item) => `${item.op}: ${item.note}`).join("\n")).toEqual([]);
  }, 600_000);
});
