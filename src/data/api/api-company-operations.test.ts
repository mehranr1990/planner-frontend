import { describe, expect, it } from "vitest";
import { companyCapabilitiesOf, createApiCompanyRepository } from "./api-company-repository";
import { fakeApi, json } from "./test-support";

/* Companies Session 4 (overview KPIs, staff, associations, resource requests, expenses, grants, KB create, documents) against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const company = { id: C, spaceId: "sp1", scopeId: ROOT, title: "Acme", description: null, revision: 3, state: "ACTIVE" };
const ME = { accessId: "m1", actorId: "a1", role: "OWNER", generation: 4, capabilities: ["directory.read", "staff.manage", "finance.manage", "knowledge.manage", "invitation.member"] };
const dept = (id: string) => ({ id, scopeId: `${id}-scope`, title: id.toUpperCase(), kind: "DEPARTMENT", departmentId: null, revision: 1 });
const member = (id: string, name: string, role = "MEMBER") => ({ id, displayName: name, spaceId: "sp1", scopeId: ROOT, actorId: `a-${id}`, memberRole: role, state: "ACTIVE", generation: 2, revision: 1, role });
const kpis = (projects: number, basisPoints: number | null) => ({
  tasks: { projectCount: projects, completion: { numerator: 1, denominator: 2, basisPoints }, overdueTaskCount: 0, completedInWindow: 0 },
  goals: { goalCount: 3, measuredGoals: 2, averageProgress: 40 },
  capacity: { memberCount: 7, knownCapacityDays: 1, unknownCapacityDays: 0, availableMinutes: 1000, estimatedMinutes: 500, unknownEstimates: 0 },
  expenses: { currency: "IRR", spent: "10", budgetCount: 1, budgetSpent: "10", budgetLimit: "100", usageBasisPoints: 1000 },
});

type Call = { method: string; path: string; body: Record<string, unknown>; query: Record<string, string>; ifMatch: string | null };
function companyApi(handle: (call: Call, parts: string[]) => Response | null) {
  return fakeApi((call, parts) => {
    const hit = handle(call, parts);
    if (hit) return hit;
    if (parts.length === 2) return json(company, 200, '"3"');
    if (parts[2] === "settings") return json({ currency: "IRR", currencyLocked: false, legalName: null, fiscalStartMonth: null });
    if (parts[2] === "departments" && parts[4] === "units") return json({ items: [], nextCursor: null });
    if (parts[2] === "departments") return json({ items: [dept("d1")], nextCursor: null });
    if (parts[4] === "access") return json(ME);
    if (parts[4] === "members") return json({ items: [member("m1", "Mehran", "OWNER"), member("m2", "Sara", "ORG_ADMIN")], nextCursor: null });
    return json({ items: [], nextCursor: null });
  });
}

describe("companies — session 4", () => {
  it("overview uses real KPIs and leaves unserved figures null", async () => {
    const api = companyApi((_call, parts) => {
      if (parts[5] === "kpis") return json(parts[3] === ROOT ? kpis(4, null) : kpis(2, 5000));
      if (parts[4] === "association-summaries" && parts[3] === ROOT)
        return json({ items: [{ associationId: "as1", kind: "TEAM", sourceId: "t1", state: "ATTACHED", source: { title: "Core", lifecycleState: "ACTIVE", responsibleDisplayName: "Sara", memberCount: 5 } }], nextCursor: null });
      if (parts[5] === "finance")
        return json({ currencies: [], budgets: [{ id: "b1", currency: "IRR", scale: 0, limit: "100", spent: "30", reserved: "20", available: "50", archived: false }] });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const data = await repo.overview(C, null, "owner");
    expect(data.portfolio).toMatchObject({ active: 4, onTrack: null, history: [] });
    expect(data.kpis).toMatchObject({ teams: 1, people: 7, goals: 3, goalsProgress: 40, goalsOnPace: null, teamsSentPlan: null, joinedThisQuarter: null });
    expect(data.departments).toEqual([{ departmentId: "d1", name: "D1", progress: 50, status: null, capacity: 50 }]);
    expect(data.budget).toMatchObject({ budget: 100, approved: 30, committed: 20, left: 50, pending: null });
    expect(data.watch).toBeNull();
  });

  it("staff comes from the directory; an edit sends position then work details with the profile revision", async () => {
    const row = { profileId: "p2", scopeId: ROOT, member: { accessId: "m2", generation: 2, displayName: "Sara" }, position: "Lead", workStatus: "ACTIVE", workEmail: "s@acme.ir", workPhone: null, workLocation: "HQ", workHours: null };
    const profile = { id: "p2", member: row.member, position: "Lead", supervisor: { accessId: "m1", generation: 4, displayName: "Mehran" }, workStatus: "ACTIVE", workEmail: null, redactedAt: null, revision: 5 };
    const api = companyApi((call, parts) => {
      if (parts[4] === "directory") return json({ items: parts[3] === ROOT ? [row] : [], nextCursor: null });
      if (parts[4] === "staff-profiles" && parts.length === 5) return json({ items: parts[3] === ROOT ? [profile] : [], nextCursor: null });
      if (parts[4] === "staff-profiles" && parts[6] === "work-details") return json({ profileId: "p2", revision: 7 });
      if (parts[4] === "staff-profiles" && call.method === "PATCH") return json({ ...profile, position: "Head", revision: 6 });
      if (parts[4] === "staff-profiles") return json(profile);
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const [person] = await repo.staff(C, "owner");
    expect(person).toMatchObject({ id: "m2", role: "admin", position: "Lead", supervisorName: "Mehran", location: "HQ", bookedPercent: null, equipment: null });
    await repo.updateWorkProfile(C, "m2", { position: "Head", location: "HQ 2", workHours: "9–17", phone: null });
    const patch = api.calls.find((call) => call.method === "PATCH")!;
    const put = api.calls.find((call) => call.path.endsWith("/work-details"))!;
    expect(patch).toMatchObject({ ifMatch: '"5"', body: { position: "Head" } });
    expect(put).toMatchObject({ ifMatch: '"6"', body: { workLocation: "HQ 2", workHours: "9–17", workPhone: null } });
  });

  it("resource requests: whole local days, withdraw with If-Match", async () => {
    const request = { id: "rr1", resourceId: "r1", workflowVersionId: "wv", requester: { accessId: "m1", generation: 4, displayName: "Mehran" }, startAt: "2026-11-20T20:30:00.000Z", endAt: "2026-11-22T20:30:00.000Z", reason: "Trip", state: "PENDING", step: 0, stepCount: 1, pendingRoles: ["DEPT_MANAGER"], allocationId: null, decidedAt: null, revision: 2, createdAt: "2026-11-14T08:00:00.000Z" };
    const api = companyApi((call, parts) => {
      if (parts[4] === "resources" && parts.length === 5) return json({ items: parts[3] === ROOT ? [{ id: "r1", title: "Laptop", state: "ACTIVE", typeId: null, revision: 1 }] : [], nextCursor: null });
      if (parts[4] === "resources" && parts[6] === "requests") return json(request, 201);
      if (parts[4] === "resource-requests" && parts.length === 5) return json({ items: parts[3] === ROOT ? [request] : [], nextCursor: null });
      if (parts[4] === "resource-requests" && parts[6] === "withdraw") return json({ ...request, state: "WITHDRAWN" });
      if (parts[4] === "resource-requests") return json(request);
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const created = await repo.requestResource(C, { resourceId: "r1", from: "2026-11-21", to: "2026-11-22", reason: "Trip" });
    expect(created).toMatchObject({ id: "rr1", resourceName: "Laptop", status: "pending" });
    const post = api.calls.find((call) => call.path.endsWith("/requests"))!;
    expect(post.body).toMatchObject({ reason: "Trip" });
    expect(Date.parse(post.body.endAt as string) - Date.parse(post.body.startAt as string)).toBe(2 * 86_400_000);
    await repo.withdrawResourceRequest(C, "rr1");
    expect(api.calls.find((call) => call.path.endsWith("/withdraw"))).toMatchObject({ ifMatch: '"2"' });
  });

  const expenseFixture = (state: string, amount = "250000") => ({
    id: "e1",
    revision: 1,
    state: "PENDING",
    effectiveVersionId: null,
    current: { id: "v1", state, kind: "ORIGINAL", requester: { accessId: "m1", generation: 4 }, reviewer: null, payer: { accessId: "m1", generation: 4 }, amount, currency: "IRR", scale: 0, categoryId: "cat1", occurredDate: "2026-11-10", timezone: "Asia/Tehran", vendor: "Taxi", projectReferenceId: null, allocations: [], submittedAt: null, decidedAt: null, number: 1, revision: 1, id_: "v1" },
    createdAt: "2026-11-10T08:00:00.000Z",
  });
  const refusal = (code: string, status = 409) => json({ error: { code: "CONFLICT", message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ path: "", code }] } }, status);
  const input = { title: "Taxi", amount: 250000, date: "2026-11-10", category: "cat1", departmentId: "d1", projectId: null, payer: "me" as const, receipt: null };

  it("an expense is saved with a live category id and the fixed currency, uploads real receipt bytes and is submitted by policy", async () => {
    const expense = expenseFixture("DRAFT");
    let listed = false;
    const api = companyApi((call, parts) => {
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "Office supplies", archived: false, revision: 1 }], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 5 && call.method === "POST") return json(expense, 201);
      if (parts[4] === "expenses" && parts.length === 5) return json({ items: listed && parts[3] === "d1-scope" ? [expense] : [], nextCursor: null });
      if (parts[8] === "receipts" && call.method === "POST" && parts.length === 9) return json({ id: "rc1", revision: 1, status: "INITIATED" }, 201);
      if (parts[10] === "complete") return json({ id: "rc1", revision: 2, status: "READY" });
      if (parts[parts.length - 1] === "submit-by-policy") {
        listed = true;
        return json({ id: "e1", revision: 2 });
      }
      if (parts[4] === "expenses" && parts.length === 6) return json(expense, 200, '"1"');
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const file = new Blob(["%PDF"], { type: "application/pdf" });
    await repo.saveExpense(C, { ...input, receipt: { name: "r.pdf", file } }, true);
    const create = api.calls.find((call) => call.method === "POST" && call.path.endsWith("/expenses"))!;
    expect(create.body).toMatchObject({ amount: "250000", currency: "IRR", categoryId: "cat1", vendor: "Taxi", payer: { accessId: "m1", generation: 4 } });
    expect(api.calls.find((call) => call.path.endsWith("/complete"))).toMatchObject({ ifMatch: '"1"' });
    // The Client never picks a chain itself: it asks the server to route by policy.
    expect(api.calls.some((call) => call.path.endsWith("/workflow-submit"))).toBe(false);
    expect(api.calls.find((call) => call.path.endsWith("/submit-by-policy"))).toMatchObject({ ifMatch: '"1"' });
  });

  it("when no policy applies the draft is kept and the reason is explicit — never a saved-draft success", async () => {
    const expense = expenseFixture("DRAFT", "5");
    const api = companyApi((call, parts) => {
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "meals", archived: false, revision: 1 }], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 5 && call.method === "POST") return json(expense, 201);
      if (parts[4] === "expenses" && parts.length === 5) return json({ items: [expense], nextCursor: null });
      if (parts[parts.length - 1] === "submit-by-policy") return refusal("APPROVAL_POLICY_REQUIRED");
      if (parts[4] === "expenses" && parts.length === 6) return json(expense, 200, '"1"');
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const error = await repo.saveExpense(C, { ...input, amount: 5, payer: "card" }, true).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ name: "ExpenseSubmitError", reason: "no-policy", code: "conflict", expense: { id: "e1", status: "draft" } });
    expect(api.calls.some((call) => call.path.endsWith("/workflow-submit") || call.path.endsWith("/submit"))).toBe(false);
  });

  it("a chosen chain or one named reviewer is sent through its own route, and a policy that applies refuses both", async () => {
    const expense = expenseFixture("DRAFT");
    const api = companyApi((call, parts) => {
      if (parts[4] === "expenses" && parts.length === 5) return json({ items: [expense], nextCursor: null });
      if (parts[parts.length - 1] === "workflow-submit") return call.body.workflowVersionId === "wv-other" ? refusal("APPROVAL_POLICY_WORKFLOW_MISMATCH") : json({ id: "ap1" });
      if (parts[parts.length - 1] === "submit") return call.body.reviewer && (call.body.reviewer as { accessId: string }).accessId === "m3" ? refusal("APPROVAL_POLICY_REQUIRED") : parts[3] ? json({ id: "e1" }) : null;
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "Travel", archived: false, revision: 1 }], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 6) return json(expense, 200, '"1"');
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await repo.expenses(C);
    await repo.submitExpense(C, "e1", { kind: "chain", workflowVersionId: "wv2" });
    expect(api.calls.find((call) => call.path.endsWith("/workflow-submit"))).toMatchObject({ ifMatch: '"1"', body: { workflowVersionId: "wv2" } });
    await expect(repo.submitExpense(C, "e1", { kind: "chain", workflowVersionId: "wv-other" })).rejects.toMatchObject({ reason: "policy-chain-mismatch" });
    await repo.submitExpense(C, "e1", { kind: "reviewer", accessId: "m2", generation: 2 });
    expect(api.calls.find((call) => call.method === "POST" && call.path.endsWith("/submit"))).toMatchObject({ ifMatch: '"1"', body: { reviewer: { accessId: "m2", generation: 2 } } });
    await expect(repo.submitExpense(C, "e1", { kind: "reviewer", accessId: "m3", generation: 2 })).rejects.toMatchObject({ reason: "policy-applies" });
  });

  it("the legacy reviewer decides an expense that is not under a chain; a chain-controlled one is refused", async () => {
    const expense = expenseFixture("SUBMITTED");
    const api = companyApi((call, parts) => {
      if (parts[4] === "expenses" && parts.length === 5) return json({ items: [expense], nextCursor: null });
      if (parts[parts.length - 1] === "decision") return call.body.decision === "REJECT" ? refusal("CONTROLLED_FINANCIAL_APPROVAL_REQUIRED") : json({ id: "e1" });
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "Travel", archived: false, revision: 1 }], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 6) return json(expense, 200, '"1"');
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await expect(repo.decideExpense(C, "e1", "rejected", "")).rejects.toMatchObject({ code: "invalid", message: "reason-required" });
    await repo.decideExpense(C, "e1", "approved", null);
    expect(api.calls.find((call) => call.path.endsWith("/decision"))).toMatchObject({ ifMatch: '"1"', body: { decision: "APPROVE" } });
    await expect(repo.decideExpense(C, "e1", "rejected", "too high")).rejects.toMatchObject({ code: "conflict", message: "chain-controlled" });
  });

  it("a category that is not configured is refused before any write", async () => {
    const api = companyApi(() => null);
    const repo = createApiCompanyRepository(api.client);
    await expect(repo.saveExpense(C, { title: "X", amount: 5, date: "2026-11-10", category: "not-a-category", departmentId: "d1", projectId: null, payer: "card", receipt: null }, false)).rejects.toMatchObject({ code: "invalid", message: "category-unavailable" });
    expect(api.writes()).toEqual([]);
  });

  it("grants always expire, never to oneself; a handover names an eligible Org Admin", async () => {
    const api = companyApi((call, parts) => {
      if (parts[2] === "employee-grants" && call.method === "POST") return json({ id: "g1" }, 201);
      if (parts[2] === "employee-grants") return json({ items: [] });
      if (parts[2] === "ownership-handovers" && call.method === "POST") return json({ id: "h1", state: "PENDING" }, 201);
      if (parts[2] === "ownership-handovers") return json({ items: api.calls.some((entry) => entry.method === "POST" && entry.path.endsWith("/ownership-handovers")) ? [{ id: "h1", toAccessId: "m2", state: "PENDING", expiresAt: "2999-01-01T00:00:00Z" }] : [], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await expect(repo.setGrant(C, "m2", "hr", null, true)).rejects.toMatchObject({ message: "until-required" });
    await expect(repo.setGrant(C, "m1", "hr", "2099-01-01", true)).rejects.toMatchObject({ message: "self-grant" });
    await repo.setGrant(C, "m2", "finance", "2099-01-01", true);
    expect(api.calls.find((call) => call.path.endsWith("/employee-grants") && call.method === "POST")!.body).toMatchObject({ grantee: { accessId: "m2", generation: 2 }, kind: "FINANCE" });
    const settings = await repo.requestTransfer(C, "m2", "ignored");
    expect(api.calls.find((call) => call.method === "POST" && call.path.endsWith("/ownership-handovers"))!.body).toEqual({ successorAccessId: "m2" });
    expect(settings.transfer).toEqual({ toName: "Sara", status: "pending" });
  });

  it("an employee document uploads the picked bytes; KB create makes the document then publishes its page", async () => {
    const api = companyApi((call, parts) => {
      if (parts[2] === "employee-files" && parts[4] === "documents" && parts.length === 5) return json({ id: "doc1", revision: 1, status: "INITIATED" }, 201);
      if (parts[2] === "employee-files" && parts[6] === "complete") return json({ id: "doc1", revision: 2, status: "READY" });
      if (parts[2] === "employee-files") return json({ status: "open", subjectAccessId: "m2", own: false, access: { kind: "HR", expiresAt: null }, canAddDocument: true, documents: [], log: [] });
      if (parts[5] === "documents" && parts.length === 6 && call.method === "POST") return json({ id: "kd1", folderId: "f1", title: "Policy", archived: false, publishedVersionId: null, updatedAt: "x" }, 201);
      if (parts[7] === "page" && parts[8] === "versions") return json({ revision: 2, number: 1, ackRequired: false });
      if (parts[7] === "page" && parts[8] === "publish") return json({ revision: 3 });
      if (parts[7] === "page") return json({ revision: 1, body: "# Hi", versions: [], canEdit: true, acknowledged: false, remindedNumber: null });
      if (parts[5] === "documents" && parts.length === 6) return json({ items: [], nextCursor: null });
      if (parts[5] === "documents" && parts.length === 7) return json({ id: "kd1", folderId: "f1", title: "Policy", archived: false, publishedVersionId: null, updatedAt: "x" });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await expect(repo.addDocument(C, "m2", "x.exe", new Blob(["x"], { type: "application/x-msdownload" }))).rejects.toMatchObject({ message: "file-type" });
    const access = await repo.addDocument(C, "m2", "contract.pdf", new Blob(["%PDF"], { type: "application/pdf" }));
    expect(access).toMatchObject({ status: "open", canAddDocument: true });
    expect(api.calls.find((call) => call.path.endsWith("/documents") && call.method === "POST")!.body).toMatchObject({ kind: "OTHER", upload: { filename: "contract.pdf", mimeType: "application/pdf", expectedSize: 4 } });
    const page = await repo.kbCreate(C, { folderId: "f1", title: "Policy", body: "# Hi" });
    expect(page).toMatchObject({ id: "kd1", body: "# Hi" });
    expect(api.calls.find((call) => call.path.endsWith("/page/versions"))).toMatchObject({ ifMatch: '"1"', body: { body: "# Hi" } });
  });

  describe("resource approvals in the inbox", () => {
    const request = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      resourceId: "r1",
      workflowVersionId: "rw1",
      requester: { accessId: "m2", generation: 2, displayName: "Sara" },
      startAt: "2026-11-20T20:30:00.000Z",
      endAt: "2026-11-21T20:30:00.000Z",
      reason: "Trip",
      state: "PENDING",
      step: 1,
      stepCount: 2,
      pendingRoles: ["OWNER"],
      allocationId: null,
      decidedAt: null,
      revision: 6,
      createdAt: "2026-11-14T08:00:00.000Z",
      ...extra,
    });
    const workflow = { id: "rw1", typeId: "t1", state: "PUBLISHED", steps: [{ roles: ["DEPT_MANAGER"] }, { roles: ["OWNER", "ORG_ADMIN"] }], publishedAt: "x", revision: 1 };
    const history = [{ id: "h1", requestId: "rq1", actorId: "a9", actorDisplayName: "Reza", kind: "APPROVE", step: 0, reason: null, createdAt: "2026-11-14T09:00:00.000Z" }];
    function inboxApi(decided: { state: string }) {
      return companyApi((call, parts) => {
        if (parts[3] !== ROOT) return null;
        if (parts[4] === "resource-requests" && parts.length === 5)
          return json({ items: [request("rq1", { state: decided.state }), request("rq2", { requester: { accessId: "m1", generation: 4, displayName: "Mehran" } })], nextCursor: null });
        if (parts[4] === "resource-requests" && parts[6] === "history") return json({ items: history });
        if (parts[4] === "resource-requests" && parts[6] === "decision") {
          decided.state = call.body.decision === "APPROVE" ? "APPROVED" : "REJECTED";
          return json(request("rq1", { state: decided.state }));
        }
        if (parts[4] === "resource-requests") return json(request(parts[5], { state: decided.state }));
        if (parts[4] === "resource-workflows") return json(workflow);
        if (parts[4] === "resources") return json({ items: [{ id: "r1", title: "Projector", state: "ACTIVE", typeId: null, revision: 1 }], nextCursor: null });
        return null;
      });
    }

    it("lists role-based steps for the authorized approver (never my own request) and approves with the request revision", async () => {
      const decided = { state: "PENDING" };
      const api = inboxApi(decided);
      const repo = createApiCompanyRepository(api.client);
      const rows = await repo.approvals(C);
      const row = rows.find((entry) => entry.id === "rq1")!;
      expect(row).toMatchObject({ subject: "resources", title: "Projector", status: "pending", forMe: true, mine: false, chainVersion: null, currentStep: 2 });
      expect(row.steps.map((step) => [step.roles, step.state])).toEqual([
        [["manager"], "done"],
        [["owner", "admin"], "current"],
      ]);
      expect(row.steps[0].decision).toMatchObject({ kind: "approved", by: "Reza" });
      expect(rows.find((entry) => entry.id === "rq2")).toMatchObject({ forMe: false, mine: true });
      const approved = await repo.decide(C, "rq1", "approved", null);
      expect(approved.status).toBe("approved");
      const post = api.calls.find((call) => call.path.endsWith("/decision"))!;
      expect(post).toMatchObject({ ifMatch: '"6"', body: { decision: "APPROVE" } });
      expect(post.path).toContain("/resource-requests/rq1/decision");
    });

    it("a rejection needs a reason (no request without one) and sends it; a decided request is not decided again", async () => {
      const decided = { state: "PENDING" };
      const api = inboxApi(decided);
      const repo = createApiCompanyRepository(api.client);
      await repo.approvals(C);
      await expect(repo.decide(C, "rq1", "rejected", " ")).rejects.toMatchObject({ code: "invalid", message: "reason-required" });
      expect(api.writes()).toEqual([]);
      const rejected = await repo.decide(C, "rq1", "rejected", "Already booked");
      expect(rejected.status).toBe("rejected");
      expect(api.calls.find((call) => call.path.endsWith("/decision"))).toMatchObject({ ifMatch: '"6"', body: { decision: "REJECT", reason: "Already booked" } });
      await expect(repo.decide(C, "rq1", "approved", null)).rejects.toMatchObject({ code: "conflict" });
      expect(api.writes().filter((write) => write.endsWith("/decision"))).toHaveLength(1);
    });
  });

  it("invitations go by email to the chosen department; position and the supervisor root membership travel with it", async () => {
    const api = companyApi((_call, parts) => (parts[4] === "invitations" ? json({ invitation: { id: "i1" }, proof: "secret" }, 201) : null));
    const repo = createApiCompanyRepository(api.client);
    await repo.invite(C, { email: "a@b.ir", role: "member", departmentId: "d1", position: "", supervisorId: null });
    const plain = api.calls.find((call) => call.path.endsWith("/invitations"))!;
    expect(plain).toMatchObject({ path: expect.stringContaining("d1-scope"), body: { memberRole: "MEMBER", recipient: { email: "a@b.ir" } } });
    expect(plain.body).not.toHaveProperty("position");
    expect(plain.body).not.toHaveProperty("supervisorMemberId");

    await repo.invite(C, { email: "b@b.ir", role: "member", departmentId: "d1", position: "  مدیر فروش  ", supervisorId: "m2" });
    expect(api.calls.filter((call) => call.path.endsWith("/invitations")).at(-1)).toMatchObject({ body: { position: "مدیر فروش", supervisorMemberId: "m2" } });

    const before = api.writes().length;
    // Not a member of this company (root roster) → refused before sending.
    await expect(repo.invite(C, { email: "c@b.ir", role: "member", departmentId: "d1", position: "", supervisorId: "stranger" })).rejects.toMatchObject({ code: "conflict", message: "supervisor-ineligible" });
    await expect(repo.invite(C, { email: "c@b.ir", role: "member", departmentId: "d1", position: "x".repeat(301), supervisorId: null })).rejects.toMatchObject({ code: "invalid" });
    expect(api.writes()).toHaveLength(before);
  });

  it("role change PATCHes the person's seat in that context with its revision; unknown seat → not-found", async () => {
    const api = companyApi((call, parts) => (call.method === "PATCH" && parts[4] === "members" ? json({ ...member("m2", "Sara", "MEMBER"), revision: 2 }) : null));
    const repo = createApiCompanyRepository(api.client);
    await repo.setRole(C, "m2", null, "member");
    expect(api.calls.find((call) => call.method === "PATCH")).toMatchObject({ path: `/companies/${C}/contexts/${ROOT}/members/m2`, ifMatch: '"1"', body: { memberRole: "MEMBER", state: "ACTIVE" } });
    const before = api.writes().length;
    await expect(repo.setRole(C, "nobody", null, "member")).rejects.toMatchObject({ code: "not-found" });
    // Already that role: nothing sent.
    await repo.setRole(C, "m2", null, "admin");
    expect(api.writes()).toHaveLength(before);
  });

  it("creates a resource type in the chosen context with an Idempotency-Key", async () => {
    const api = companyApi((call, parts) =>
      call.method === "POST" && parts[4] === "resource-types" ? json({ id: String(call.body.id), title: call.body.title, spaceId: "sp1", scopeId: parts[3], revision: 1, createdAt: "2026-11-26T08:00:00.000Z", updatedAt: "2026-11-26T08:00:00.000Z" }, 201) : null,
    );
    const repo = createApiCompanyRepository(api.client);
    const created = await repo.createResourceType(C, null, "  لپ‌تاپ ");
    expect(created).toMatchObject({ key: null, title: "لپ‌تاپ" });
    const post = api.calls.find((call) => call.path.endsWith("/resource-types"))!;
    expect(post).toMatchObject({ method: "POST", path: `/companies/${C}/contexts/${ROOT}/resource-types`, body: { title: "لپ‌تاپ" } });
    expect(post.key).toBeTruthy();
    await expect(repo.createResourceType(C, null, " ")).rejects.toMatchObject({ code: "invalid" });
  });

  it("a plain member does not get the figure sections (overview, budgets, reports); managers do", () => {
    const member = companyCapabilitiesOf({ ...ME, role: "MEMBER", capabilities: ["directory.read"] }, []);
    expect([member.modules.overview, member.modules.budgets, member.modules.reports]).toEqual([false, false, false]);
    expect(member.modules.people).toBe(true);
    expect(companyCapabilitiesOf({ ...ME, role: "OWNER" }, []).modules.overview).toBe(true);
    expect(companyCapabilitiesOf({ ...ME, role: "DEPT_MANAGER", capabilities: [] }, ["d1"]).modules.overview).toBe(true);
  });
});
