import { describe, expect, it } from "vitest";
import { createApiCompanyRepository } from "./api-company-repository";
import { fakeApi, json } from "./test-support";

/* P06-A (CO-1 · CO-2 · CO-9): request shapes, revisions and refusals of the finance configuration / approval adapters against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const company = { id: C, spaceId: "sp1", scopeId: ROOT, title: "Acme", description: null, revision: 3, state: "ACTIVE" };
const ME = { accessId: "m1", actorId: "a1", role: "OWNER", generation: 4, capabilities: ["directory.read", "finance.manage"] };
const member = (id: string, name: string, role: string) => ({ id, displayName: name, spaceId: "sp1", scopeId: ROOT, actorId: `a-${id}`, memberRole: role, role, state: "ACTIVE", generation: 2, revision: 1 });
const person = (accessId: string, name: string) => ({ accessId, generation: 2, displayName: name });
type Call = { method: string; path: string; body: Record<string, unknown>; query: Record<string, string>; ifMatch: string | null; key: string | null };

function api(handle: (call: Call, parts: string[]) => Response | null) {
  return fakeApi((call, parts) => {
    const hit = handle(call, parts);
    if (hit) return hit;
    if (parts.length === 2) return json(company, 200, '"3"');
    if (parts[2] === "settings") return json({ currency: "IRR", currencyLocked: false, legalName: null, fiscalStartMonth: null });
    if (parts[2] === "departments") return json({ items: [], nextCursor: null });
    if (parts[4] === "access") return json(ME);
    if (parts[4] === "members") return json({ items: [member("m1", "Mehran", "OWNER"), member("m2", "Sara", "ORG_ADMIN"), member("m3", "Omid", "MEMBER")], nextCursor: null });
    return json({ items: [], nextCursor: null });
  });
}
const version = (state: string, revision = 1) => ({
  id: "wv1", workflowId: "wf1", number: 1, title: "Expense approval", state, revision, spaceId: "sp1", scopeId: ROOT, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
  steps: [{ id: "st1", position: 0, label: "Review", primary: person("m2", "Sara"), alternate: null }],
});

describe("P06-A · CO-1 categories and project references", () => {
  it("lists, creates (idempotent), renames and archives a category with its own revision", async () => {
    let rows = [{ id: "cat1", title: "Travel", archived: false, revision: 2 }];
    const fake = api((call, parts) => {
      if (parts[5] === "categories" && parts.length === 6 && call.method === "GET") return json({ items: rows, nextCursor: null });
      if (parts[5] === "categories" && call.method === "POST") return json({ id: call.body.id, title: call.body.title, archived: false, revision: 1 }, 201);
      if (parts[5] === "categories" && call.method === "PATCH") {
        rows = [{ ...rows[0]!, ...(call.body as object), revision: 3 }];
        return json(rows[0], 200, '"3"');
      }
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect((await repo.expenseCategories(C, null)).map((row) => row.title)).toEqual(["Travel"]);
    const created = await repo.createExpenseCategory(C, null, "  Office supplies ");
    expect(created.title).toBe("Office supplies");
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.key).toBeTruthy();
    expect(post.body).toMatchObject({ title: "Office supplies" });
    await repo.updateExpenseCategory(C, null, "cat1", { archived: true });
    expect(fake.calls.find((call) => call.method === "PATCH")).toMatchObject({ ifMatch: '"2"', body: { archived: true } });
    await expect(repo.createExpenseCategory(C, null, "   ")).rejects.toMatchObject({ code: "invalid", message: "title-required" });
  });

  it("links a project with an idempotency key and names it from the server", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "project-references" && call.method === "POST") return json({ id: "r1", project: { id: call.body.projectId, title: "Apollo" } }, 201);
      if (parts[5] === "project-references") return json({ items: [{ id: "r1", project: { id: "p1", title: "Apollo" } }], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.projectReferences(C, null)).toMatchObject([{ id: "r1", projectId: "p1", projectName: "Apollo" }]);
    expect(await repo.addProjectReference(C, null, "p2")).toMatchObject({ projectId: "p2", projectName: "Apollo" });
    expect(fake.calls.find((call) => call.method === "POST")).toMatchObject({ body: { projectId: "p2" } });
  });
});

describe("P06-A · CO-2 chains, policies and delegations", () => {
  it("a chain is a list of named people; a person may appear only once and at most five stages", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "approval-workflows" && parts.length === 6 && call.method === "GET") return json({ items: [{ id: "wf1", kind: "EXPENSE", title: "Expense approval" }], nextCursor: null });
      if (parts[5] === "approval-workflows" && parts.length === 7 && call.method === "GET") return json({ id: "wf1", kind: "EXPENSE", title: "Expense approval" });
      if (parts[5] === "approval-workflows" && parts[7] === "versions" && call.method === "GET") return json({ items: [version("DRAFT")], nextCursor: null });
      if (parts[5] === "approval-workflows" && parts[7] === "versions") return json(version("DRAFT"), 201);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const sara = { accessId: "m2", generation: 2, name: "Sara" };
    const omid = { accessId: "m3", generation: 2, name: "Omid" };
    await repo.saveFinanceChain(C, null, "expense", { title: "Expense approval", steps: [{ label: "Review", primary: sara, alternate: null }] });
    expect(fake.calls.find((call) => call.method === "POST" && call.path.endsWith("/versions"))!.body).toMatchObject({
      title: "Expense approval",
      steps: [{ label: "Review", primary: { accessId: "m2", generation: 2 }, alternate: null }],
    });
    await expect(repo.saveFinanceChain(C, null, "expense", { title: "x", steps: [{ label: "A", primary: sara, alternate: null }, { label: "B", primary: sara, alternate: omid }] })).rejects.toMatchObject({ message: "distinct-reviewers" });
    await expect(repo.saveFinanceChain(C, null, "expense", { title: "x", steps: Array.from({ length: 6 }, (_, index) => ({ label: `S${index}`, primary: { ...sara, accessId: `p${index}` }, alternate: null })) })).rejects.toMatchObject({ message: "steps-range" });
    const rows = await repo.financeChains(C, null);
    expect(rows[0]).toMatchObject({ kind: "expense", status: "draft", version: 1, steps: [{ label: "Review", primary: { name: "Sara" }, alternate: null }] });
  });

  it("publish sends the version's own revision; approvers are the Owner and Org Admins only", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "approval-workflow-versions" && call.method === "GET") return json(version("DRAFT", 4), 200, '"4"');
      if (parts[5] === "approval-workflow-versions") return json(version("PUBLISHED", 5));
      if (parts[5] === "approval-workflows" && parts.length === 6) return json({ items: [{ id: "wf1", kind: "EXPENSE", title: "x" }], nextCursor: null });
      if (parts[5] === "approval-workflows") return json({ items: [version("PUBLISHED", 5)], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const rows = await repo.setFinanceChainState(C, null, "wv1", "published");
    expect(fake.calls.find((call) => call.path.endsWith("/publish"))).toMatchObject({ method: "POST", ifMatch: '"4"' });
    expect(rows[0]!.status).toBe("published");
    expect((await repo.approverCandidates(C, null)).map((row) => row.name)).toEqual(["Mehran", "Sara"]);
  });

  it("a policy tier is sent in the company currency as exact strings, with hours as seconds", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "approval-policies" && call.method === "POST") return json({ id: call.body.id, kind: "EXPENSE", state: "DRAFT", revision: 1, effectiveFrom: call.body.effectiveFrom, effectiveUntil: null, rules: call.body.rules }, 200);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const policy = await repo.createApprovalPolicy(C, null, "expense", {
      effectiveFrom: "2026-12-01T00:00:00.000Z",
      effectiveUntil: null,
      tiers: [{ minimum: 100000, maximum: null, categoryId: null, workflowVersionId: "wv1", escalateAfterHours: 24 }],
    });
    expect(fake.calls.find((call) => call.method === "POST")!.body).toMatchObject({ kind: "EXPENSE", rules: [{ currency: "IRR", minimum: "100000", maximum: null, workflowVersionId: "wv1", escalateAfterSeconds: 86400 }] });
    expect(policy.tiers[0]).toMatchObject({ minimum: 100000, maximum: null, escalateAfterHours: 24 });
    await expect(repo.createApprovalPolicy(C, null, "expense", { effectiveFrom: "2026-12-01T00:00:00.000Z", effectiveUntil: null, tiers: [{ minimum: 10, maximum: 5, categoryId: null, workflowVersionId: "wv1", escalateAfterHours: null }] })).rejects.toMatchObject({ message: "tier-range" });
  });

  it("delegation names a person, one chain version and a window; revoking sends the delegation's revision", async () => {
    const row = { id: "d1", revision: 2, delegator: person("m1", "Mehran"), delegate: person("m2", "Sara"), workflowVersionId: "wv1", validFrom: "2026-12-01T00:00:00.000Z", expiresAt: "2026-12-02T00:00:00.000Z", revokedAt: null };
    const fake = api((call, parts) => {
      if (parts[4] === "approval-delegations" && parts[6] === "revoke") return json({ ...row, revokedAt: "2026-12-01T01:00:00.000Z" });
      if (parts[4] === "approval-delegations" && call.method === "POST") return json(row);
      if (parts[4] === "approval-delegations") return json({ items: [row], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await repo.createApprovalDelegation(C, null, { delegate: { accessId: "m2", generation: 2, name: "Sara" }, workflowVersionId: "wv1", validFrom: row.validFrom, expiresAt: row.expiresAt });
    expect(fake.calls.find((call) => call.method === "POST")).toMatchObject({ body: { delegate: { accessId: "m2", generation: 2 }, workflowVersionId: "wv1" } });
    await expect(repo.createApprovalDelegation(C, null, { delegate: { accessId: "m2", generation: 2, name: "Sara" }, workflowVersionId: "wv1", validFrom: row.expiresAt, expiresAt: row.validFrom })).rejects.toMatchObject({ message: "window" });
    await repo.revokeApprovalDelegation(C, null, "d1");
    expect(fake.calls.find((call) => call.path.endsWith("/revoke"))).toMatchObject({ ifMatch: '"2"' });
  });

  it("action state, escalate and restart use the approval's own revision; restart names the chain", async () => {
    const approval = { id: "ap1", revision: 7, state: "ACTIVE", stepIndex: 0, escalated: false };
    const fake = api((call, parts) => {
      if (parts[7] === "action-state") return json({ id: "ap1", revision: 7, state: "ACTIVE", currentStepId: "st1", policyVersionId: null, can: { approve: true, reject: true, escalate: true, restart: false } });
      if (parts[7] === "timeline") return json({ items: [{ id: "t1", approvalId: "ap1", action: "SUBMIT", reason: null, reviewer: person("m2", "Sara"), delegationId: "d1", resultingStatus: "ACTIVE", createdAt: "2026-12-01T00:00:00.000Z" }], nextCursor: null });
      if (parts[5] === "approvals" && call.method === "POST") return json(approval);
      if (parts[5] === "approvals") return json(approval, 200, '"7"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.approvalActionState(C, null, "ap1")).toEqual({ approve: true, reject: true, escalate: true, restart: false });
    await repo.escalateApproval(C, null, "ap1");
    expect(fake.calls.find((call) => call.path.endsWith("/escalate"))).toMatchObject({ ifMatch: '"7"' });
    await repo.restartApproval(C, null, "ap1", "wv2");
    expect(fake.calls.find((call) => call.path.endsWith("/restart"))).toMatchObject({ ifMatch: '"7"', body: { workflowVersionId: "wv2" } });
    expect(await repo.approvalTimeline(C, null, "ap1")).toMatchObject([{ action: "SUBMIT", reviewerName: "Sara", viaDelegation: true }]);
  });
});

describe("P06-A · CO-1 corrections, reversals, revisions", () => {
  const current = (kind: string, state: string, number: number) => ({
    id: `v${number}`, expenseId: "e1", number, kind, state, requester: person("m1", "Mehran"), reviewer: null, payer: null, amount: "100", currency: "IRR", scale: 0, categoryId: "cat1",
    occurredDate: "2026-12-01", timezone: "Asia/Tehran", vendor: "Taxi", projectReferenceId: null, allocations: [], submittedAt: null, decidedAt: null,
  });
  const expense = (revision: number, kind = "ORIGINAL", state = "APPROVED") => ({ id: "e1", revision, state: "APPROVED", effectiveVersionId: "v1", current: current(kind, state, kind === "ORIGINAL" ? 1 : 2), createdAt: "2026-12-01T00:00:00.000Z" });

  it("a correction and a reversal each create a draft revision, guarded by the expense revision and an idempotency key", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "Travel", archived: false, revision: 1 }], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 5) return json({ items: [expense(3)], nextCursor: null });
      if (parts[4] === "expenses" && parts[6] === "corrections") return json(expense(4, "CORRECTION", "DRAFT"), 201);
      if (parts[4] === "expenses" && parts[6] === "reversals") return json(expense(5, "REVERSAL", "DRAFT"), 201);
      if (parts[4] === "expenses" && parts.length === 6) return json(expense(3), 200, '"3"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await repo.correctExpense(C, null, "e1", { title: "Taxi", amount: 90, date: "2026-12-01", category: "cat1", departmentId: "", projectId: null, payer: "card", receipt: null });
    const correction = fake.calls.find((call) => call.path.endsWith("/corrections"))!;
    expect(correction).toMatchObject({ ifMatch: '"3"', body: { amount: "90", categoryId: "cat1", currency: "IRR" } });
    expect(correction.key).toBeTruthy();
    await repo.reverseExpense(C, null, "e1");
    expect(fake.calls.find((call) => call.path.endsWith("/reversals"))).toMatchObject({ ifMatch: '"3"' });
    // An archived or foreign category is refused before any write.
    await expect(repo.correctExpense(C, null, "e1", { title: "Taxi", amount: 90, date: "2026-12-01", category: "nope", departmentId: "", projectId: null, payer: "card", receipt: null })).rejects.toMatchObject({ message: "category-unavailable" });
  });

  it("revisions are listed newest first with their kind and the current one marked", async () => {
    const fake = api((_call, parts) => {
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "Travel", archived: false, revision: 1 }], nextCursor: null });
      if (parts[6] === "revisions") return json({ items: [current("ORIGINAL", "APPROVED", 1), current("CORRECTION", "DRAFT", 2)], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 6) return json(expense(4, "CORRECTION", "DRAFT"), 200, '"4"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const rows = await repo.expenseRevisions(C, null, "e1");
    expect(rows.map((row) => [row.number, row.kind, row.current])).toEqual([[2, "correction", true], [1, "original", false]]);
    expect(rows[0]!.categoryName).toBe("Travel");
  });

  it("review history is read for the expense; the named reviewer can be changed with the expense revision", async () => {
    const fake = api((call, parts) => {
      if (parts[6] === "review-history") return json({ items: [{ id: "r1", versionId: "v1", action: "SUBMIT", reviewer: person("m2", "Sara"), reason: null, createdAt: "2026-12-01T00:00:00.000Z" }], nextCursor: null });
      if (parts[5] === "categories") return json({ items: [{ id: "cat1", title: "Travel", archived: false, revision: 1 }], nextCursor: null });
      if (parts[4] === "expenses" && parts[6] === "reviewer") return json(expense(4));
      if (parts[4] === "expenses" && parts.length === 5) return json({ items: [expense(3)], nextCursor: null });
      if (parts[4] === "expenses" && parts.length === 6) return json(expense(3), 200, '"3"');
      void call;
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.expenseReviewHistory(C, null, "e1")).toMatchObject([{ action: "SUBMIT", reviewerName: "Sara" }]);
    await repo.reassignExpenseReviewer(C, "e1", { accessId: "m3", generation: 2 });
    expect(fake.calls.find((call) => call.method === "PUT")).toMatchObject({ ifMatch: '"3"', body: { reviewer: { accessId: "m3", generation: 2 } } });
  });
});
