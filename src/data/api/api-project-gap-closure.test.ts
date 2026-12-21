import { describe, expect, it } from "vitest";
import { createApiProjectWorkInsights } from "./api-project-work-insights";
import { createApiProjectRiskRepository } from "./api-project-risks-repository";
import { createApiProjectRepositories } from "./api-project-repositories";
import { err, fakeApi, json } from "./test-support";
import { riskProbabilityLevel } from "../project-domain";

/* Contract fakes (not live evidence): workload / analytics from the visible task list, the risk register, the role-default access policy. */

const P = "p1";
const member = (id: string, role: string | null) => ({
  id, spaceId: "s1", scopeId: "sc", actorId: "a-" + id, memberRole: role === "OWNER" ? null : role, role, state: "ACTIVE", generation: 1, revision: 2, displayName: "Sara " + id,
});
const viewItem = (id: string, status: string, due: string | null, minutes: number | null, completedAt: string | null = null) => ({
  id,
  task: { id, title: id, status, priority: "NONE", revision: 1, deletedAt: null, completedAt },
  schedule: { id, revision: 1, plannedStartAt: null, dueAt: due ? `${due}T20:00:00.000Z` : null, scheduledDate: null },
  estimatedMinutes: minutes,
  workflow: { binding: null },
});
const manages = (role: string) => ["OWNER", "ADMIN", "MANAGER"].includes(role);
const me = (role: string, accessId = "m1") => ({ accessId, actorId: "a-" + accessId, role, state: "ACTIVE", generation: 1, scope: "FULL", projectState: "ACTIVE", capabilities: manages(role) ? ["assignment.assign"] : [] });
const assigned = (taskId: string) => ({ id: "as-" + taskId, recipientAccessId: taskId === "t2" ? "m1" : "m2", decision: "ACCEPTED", endedAt: null, createdAt: "2026-11-01T00:00:00.000Z", createdByActorId: "a-m1", projectId: P, taskId });

function work(role = "OWNER", accessId = "m1") {
  return fakeApi((_call, parts) => {
    if (parts[3] === "me") return json(me(role, accessId));
    if (parts[2] === "members") return json({ items: [member("m1", "OWNER"), member("m2", "MEMBER")], nextCursor: null });
    if (parts[2] === "views")
      return json({
        kind: "LIST",
        items: [
          // Sat 2026-11-14 week: t1 8h for m2 due Thu, t2 unestimated for m1, t3 canceled (no load), t4 done last week.
          viewItem("t1", "OPEN", "2026-11-19", 480),
          viewItem("t2", "IN_PROGRESS", "2026-11-18", null),
          viewItem("t3", "CANCELED", "2026-11-18", 600),
          viewItem("t4", "DONE", "2026-11-10", 120, "2026-11-09T10:00:00.000Z"),
        ],
        nextCursor: null,
        dependencies: [],
      });
    if (parts[3] === "sections") return json({ items: [], nextCursor: null });
    if (parts[4] === "association") return json({ id: parts[3], sectionId: null, milestoneId: null, revision: 1 });
    // Members read only their own assignments (/me/work); the per-task list needs assignment.assign (FL-P01).
    if (parts[0] === "me") return json({ items: parts[2] === "tasks" ? ["t1", "t2", "t3", "t4"].map(assigned).filter((entry) => entry.recipientAccessId === accessId).map((assignment) => ({ id: assignment.taskId, projectId: P, assignment })) : [], nextCursor: null });
    if (parts[4] === "assignments" && !manages(role)) return err(403);
    if (parts[4] === "assignments")
      return json({ items: [assigned(parts[3]!)], nextCursor: null });
    if (parts[2] === "metadata") return json({ id: P, key: "APL", color: null, startDate: "2026-10-31", endDate: null, statusNote: null, revision: 1 });
    return err(404);
  });
}

describe("live project workload and analytics (computed from the visible tasks)", () => {
  it("workload: estimates spread to the assignees' week, canceled tasks carry no load, capacity unknown", async () => {
    const insights = createApiProjectWorkInsights(work().client, { today: () => "2026-11-14", now: () => "2026-11-14T10:00:00.000Z" });
    const grid = await insights.workload.byPeriod(P, { from: "2026-11-14", unit: "week", count: 1, calendar: "gregorian" });
    expect(grid.weeks).toEqual(["2026-11-14"]);
    const rows = Object.fromEntries(grid.rows.map((row) => [row.person.id, row]));
    expect(rows.m2!.cells[0]).toMatchObject({ hours: 8, count: 1 });
    expect(rows.m2!.capacity).toBeNull();
    expect(rows.m1!.cells[0]).toMatchObject({ hours: 0, count: 1 });
    expect(rows.m1!.unestimated).toBe(1);
    expect(await insights.workload.week(P)).toEqual([{ person: rows.m2!.person, hours: 8, capacity: null }]);
  });

  it("workload: a Member sees only their own row; a Viewer is refused", async () => {
    const own = await createApiProjectWorkInsights(work("MEMBER", "m2").client, { today: () => "2026-11-14" }).workload.byWeek(P, { from: "2026-11-14", weeks: 1 });
    expect(own.rows.map((row) => row.person.id)).toEqual(["m2"]);
    expect(own.unassigned).toEqual([]);
    await expect(
      createApiProjectWorkInsights(work("VIEWER", "m3").client, { today: () => "2026-11-14" }).workload.byWeek(P, { from: "2026-11-14", weeks: 1 }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("analytics: every figure is the server's report and analytics; nothing is derived from tasks, and unserved series are absent", async () => {
    const report = { projectId: P, fromAt: "x", toAt: "y", asOf: "2026-11-14T10:00:00.000Z", basis: "CURRENT_VISIBLE_TASKS_AND_EXPLICIT_SHARED_WORK", taskCount: 41, statusCounts: { OPEN: 10, IN_PROGRESS: 6, DONE: 24, CANCELED: 1 }, completedInWindow: 9, overdueTaskCount: 3, estimatedMinutes: 100, unknownEstimates: 2, recordedSeconds: 60, workLogCount: 1, openRiskCount: 0, openIssueCount: 0 };
    const analytics = {
      projectId: P, fromAt: "x", toAt: "y", asOf: "2026-11-14T10:00:00.000Z", taskCount: 41, completedTasks: 9, overdueTasks: 3, estimatedMinutes: 100, unknownEstimates: 2, recordedSeconds: 60,
      onTime: { completedWithDueDate: 8, completedOnTime: 6, percent: 75 },
      cycleTime: { knownCompletedTasks: 5, unknownCompletedTasks: 4, medianSeconds: 172800 },
      weeklyThroughput: [{ fromAt: "2026-10-24T00:00:00.000Z", toAt: "2026-10-31T00:00:00.000Z", completedTasks: 0 }, { fromAt: "2026-10-31T00:00:00.000Z", toAt: "2026-11-07T00:00:00.000Z", completedTasks: 4 }],
      assignees: [{ accessId: "m2", generation: 1, taskCount: 5, completedTasks: 4, overdueTasks: 1, estimatedMinutes: 0, unknownEstimates: 0, recordedSeconds: 0 }, { accessId: "gone", generation: 1, taskCount: 1, completedTasks: 1, overdueTasks: 0, estimatedMinutes: 0, unknownEstimates: 0, recordedSeconds: 0 }],
    };
    const fake = fakeApi((_call, parts) => {
      if (parts[2] === "members") return json({ items: [member("m1", "OWNER"), member("m2", "MEMBER")], nextCursor: null });
      if (parts[2] === "reports") return json(report);
      if (parts[2] === "analytics") return json(analytics);
      return err(404);
    });
    const summary = await createApiProjectWorkInsights(fake.client, { today: () => "2026-11-14", now: () => "2026-11-14T10:00:00.000Z" }).reports.summary(P, { range: "4w", weekStartsOn: 6 });
    expect(summary.kpis).toEqual({ done: 24, total: 41, onTime: 6, doneWithDue: 8, cycleMedianDays: 2, cycleSample: 5, overdue: 3, overdueBlocked: null });
    expect(summary.throughput).toEqual([0, 4]);
    expect(summary.weeks).toEqual(["2026-10-24", "2026-10-31"]);
    expect(summary.byStatus).toEqual([{ statusId: "OPEN", count: 10 }, { statusId: "IN_PROGRESS", count: 6 }, { statusId: "DONE", count: 24 }, { statusId: "CANCELED", count: 1 }]);
    expect(summary.byAssignee).toEqual([{ person: expect.objectContaining({ id: "m2" }), done: 4 }]);
    // The server serves no scope-over-time series: no burn-up is invented.
    expect(summary.scope).toEqual([]);
    expect(summary.enoughData).toBe(true);
    // No task list is read: nothing is derived in the browser.
    expect(fake.calls.some((call) => call.path.includes("/views") || call.path.includes("/assignments"))).toBe(false);
    expect(fake.calls.filter((call) => call.path.endsWith("/reports/current") || call.path.endsWith("/analytics")).every((call) => Date.parse(call.query.toAt!) - Date.parse(call.query.fromAt!) === 28 * 86_400_000)).toBe(true);
  });
});

describe("live project risk register", () => {
  const item = (over: Record<string, unknown> = {}) => ({
    id: "r1", projectId: P, kind: "RISK", title: "Vendor late", description: "d", severity: "HIGH", probability: 70, owner: { accessId: "m2", generation: 1 },
    mitigation: "Second vendor", status: "MITIGATING", revision: 3, createdByActorId: "a-m1", createdAt: "2026-11-01T08:00:00.000Z", retiredAt: null, ...over,
  });
  const register = () =>
    fakeApi((call, parts) => {
      if (parts[2] === "members") return json({ items: [member("m1", "OWNER"), member("m2", "MEMBER")], nextCursor: null });
      if (parts[4] === "history")
        return json({
          items: [
            { id: "h1", itemId: "r1", actorId: "a-m1", revision: 1, before: null, after: item({ status: "OPEN" }), createdAt: "2026-11-01T08:00:00.000Z" },
            { id: "h2", itemId: "r1", actorId: "a-m2", revision: 3, before: item({ status: "OPEN" }), after: item(), createdAt: "2026-11-05T08:00:00.000Z" },
          ],
          nextCursor: null,
        });
      if (parts[2] === "register-items" && call.method === "PUT") return json(item({ ...call.body, revision: 4 }));
      if (parts[4] === "close") return json(item({ status: "CLOSED", closeReason: call.body.reason, closeNote: call.body.note, revision: 4 }));
      if (parts[4] === "checklist") return json(item({ checklist: [{ id: "c1", title: "Call vendor", completed: call.body.completed, position: 0 }], revision: 4 }));
      if (parts[4] === "convert") return json(item({ convertedIssueId: "i1", revision: 4 }));
      if (parts[2] === "comments" && call.method === "POST") return json({ id: "k1", body: call.body.body, createdByActorId: "a-m2", createdAt: "2026-11-14T09:00:00.000Z", deletedAt: null }, 201);
      if (parts[5] === "comments") return json({ items: [{ id: "k0", body: "Earlier", createdByActorId: "a-m1", createdAt: "2026-11-13T09:00:00.000Z", deletedAt: null }], nextCursor: null });
      if (parts[2] === "register-items" && parts[3] === "i1") return json(item({ id: "i1", kind: "ISSUE", code: "I-01", status: "OPEN" }));
      if (parts[2] === "register-items" && parts.length === 4) return json(item({ code: "R-07", checklist: [{ id: "c1", title: "Call vendor", completed: false, position: 0 }] }));
      if (parts[2] === "register-items") return json({ items: [item(), item({ id: "r2", status: "CLOSED" }), item({ id: "r3", retiredAt: "2026-11-02T00:00:00.000Z" })], nextCursor: null });
      return err(404);
    });

  it("maps served fields with the exact probability and its band, updatedAt from the history", async () => {
    const repo = createApiProjectRiskRepository(register().client);
    const open = await repo.list(P, { open: true });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ id: "r1", code: null, kind: "risk", severity: "high", probability: "high", probabilityPercent: 70, status: "mitigating", open: true, mitigation: "Second vendor", updatedAt: "2026-11-05T08:00:00.000Z", blocksTasks: 0, revision: 3 });
    expect(open[0]!.owner.id).toBe("m2");
    expect(open[0]!.raisedBy.id).toBe("m1");
    expect((await repo.history(P, "r1")).map((line) => [line.field, line.from, line.to])).toEqual([["status", "open", "mitigating"], ["created", undefined, undefined]]);
  });

  it("bands the exact probability Low 0–33 · Medium 34–66 · High 67–100 (PB-13)", () => {
    expect([0, 33, 34, 66, 67, 100].map(riskProbabilityLevel)).toEqual(["low", "low", "medium", "medium", "high", "high"]);
  });

  it("saves the exact probability unchanged and refuses non-integers or out-of-range values without a request", async () => {
    for (const percent of [0, 33, 34, 66, 67, 100]) {
      const api = register();
      const saved = await createApiProjectRiskRepository(api.client).update(P, "r1", { probabilityPercent: percent }, 3);
      expect(api.calls.find((call) => call.method === "PUT")!.body.probability).toBe(percent);
      expect(saved).toMatchObject({ probabilityPercent: percent, probability: riskProbabilityLevel(percent) });
    }
    const api = register();
    const repo = createApiProjectRiskRepository(api.client);
    for (const percent of [-1, 101, 33.5, Number.NaN]) await expect(repo.update(P, "r1", { probabilityPercent: percent }, 3)).rejects.toMatchObject({ code: "invalid" });
    expect(api.writes()).toHaveLength(0);
  });

  it("update = full PUT with If-Match keeping unserved-by-UI fields; a bare probability band is refused without a request", async () => {
    const api = register();
    const repo = createApiProjectRiskRepository(api.client);
    await repo.update(P, "r1", { severity: "critical", status: "open", ownerId: "m1" }, 3);
    const put = api.calls.find((call) => call.method === "PUT")!;
    expect(put.ifMatch).toBe('"3"');
    expect(put.body).toEqual({ kind: "RISK", title: "Vendor late", description: "d", severity: "CRITICAL", probability: 70, owner: { accessId: "m1", generation: 1 }, mitigation: "Second vendor", status: "OPEN" });
    const writes = api.writes().length;
    await expect(repo.update(P, "r1", { probability: "low" }, 3)).rejects.toMatchObject({ code: "unsupported" });
    await expect(repo.setChecklistItem(P, "r1", "c1", { taskId: "t1" }, 3)).rejects.toMatchObject({ code: "unsupported" });
    expect(api.writes()).toHaveLength(writes);
  });

  it("checklist tick, close with reason + note, convert to an issue and REGISTER_ITEM comments", async () => {
    const api = register();
    const repo = createApiProjectRiskRepository(api.client);
    const risk = await repo.get(P, "r1");
    expect([risk.code, risk.checklist]).toEqual(["R-07", [{ id: "c1", text: "Call vendor", done: false }]]);
    await expect(repo.close(P, "r1", { reason: "mitigated" }, 2)).rejects.toMatchObject({ code: "conflict" });
    const ticked = await repo.setChecklistItem(P, "r1", "c1", { done: true }, 3);
    expect(ticked.checklist).toEqual([{ id: "c1", text: "Call vendor", done: true }]);
    const closed = await repo.close(P, "r1", { reason: "mitigated", note: " Vendor B signed " }, 3);
    expect([closed.status, closed.closeReason, closed.closeNote]).toEqual(["closed", "mitigated", "Vendor B signed"]);
    const issue = await repo.convert(P, "r1", 3);
    expect([issue.id, issue.kind, issue.code]).toEqual(["i1", "issue", "I-01"]);
    await expect(repo.resolve(P, "r1", " ", 3)).rejects.toMatchObject({ code: "invalid" });
    expect((await repo.comments(P, "r1")).map((comment) => [comment.body, comment.author.id])).toEqual([["Earlier", "m1"]]);
    await repo.addComment(P, "r1", " Ping ");
    const calls = api.calls.filter((call) => call.method === "POST");
    expect(calls.map((call) => [call.path, call.ifMatch, Boolean(call.key)])).toEqual([
      [`/projects/${P}/register-items/r1/checklist`, '"3"', true],
      [`/projects/${P}/register-items/r1/close`, '"3"', false],
      [`/projects/${P}/register-items/r1/convert`, '"3"', true],
      [`/projects/${P}/comments`, null, true],
    ]);
    expect(calls.map((call) => call.body)).toEqual([
      { kind: "UPDATE", id: "c1", completed: true },
      { reason: "mitigated", note: "Vendor B signed" },
      { id: calls[2]!.body.id, targetKind: "ISSUE" },
      { id: calls[3]!.body.id, body: "Ping", target: { kind: "REGISTER_ITEM", id: "r1" } },
    ]);
  });
});

describe("live project access policy (role defaults)", () => {
  it("reads the role defaults and publishes with If-Match on the version shown, export limits unchanged", async () => {
    const policy = {
      roleDefaults: { OWNER: ["task.read"], ADMIN: ["task.read"], MANAGER: ["task.read"], MEMBER: ["task.read"], VIEWER: ["task.read"] },
      exportMaxRecords: 5000,
      exportMaxBytes: 1048576,
      version: 2,
    };
    const api = fakeApi((call, parts) => {
      if (parts[2] === "access-policy" && call.method === "PUT") return json({ ...call.body, version: 3 }, 200, '"3"');
      if (parts[2] === "access-policy") return json(policy, 200, '"2"');
      return err(404);
    });
    const { settings } = createApiProjectRepositories(api.client, { today: () => "2026-11-14" });
    const read = await settings.rolePolicy!(P);
    expect(read.roleDefaults.viewer).toEqual(["task.read"]);
    await expect(settings.setRolePolicy!(P, read.roleDefaults, 1)).rejects.toMatchObject({ code: "conflict" });
    const saved = await settings.setRolePolicy!(P, { ...read.roleDefaults, member: ["task.read", "task.create"] }, 2);
    const put = api.calls.find((call) => call.method === "PUT")!;
    expect([put.ifMatch, put.body.exportMaxRecords, (put.body.roleDefaults as Record<string, string[]>).MEMBER]).toEqual(['"2"', 5000, ["task.read", "task.create"]]);
    expect(saved.version).toBe(3);
    // The mock-only toggles stay refused in live mode (never faked).
    await expect(settings.access(P)).rejects.toMatchObject({ code: "unsupported" });
  });
});
