import { describe, expect, it } from "vitest";
import { createApiCompanyRepository } from "./api-company-repository";
import { fakeApi, json } from "./test-support";

/* P06-B (CO-4): paths, headers, bodies, exact decimals and refusals of the budget adapter against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const company = {
  id: C,
  spaceId: "sp1",
  scopeId: ROOT,
  title: "Acme",
  description: null,
  revision: 3,
  state: "ACTIVE",
};
const ME = {
  accessId: "m1",
  actorId: "a1",
  role: "OWNER",
  generation: 4,
  capabilities: ["directory.read", "finance.manage"],
};
const BASE = "/companies/c1/contexts/root-scope/finance";
type Call = Parameters<Parameters<typeof fakeApi>[0]>[0];

const fail = (status: number, reason?: string) =>
  json(
    {
      error: {
        code: "X",
        message: "x",
        requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4",
        ...(reason ? { details: [{ path: "", code: reason }] } : {}),
      },
    },
    status,
  );

function api(handle: (call: Call, parts: string[]) => Response | null) {
  return fakeApi((call, parts) => {
    const hit = handle(call, parts);
    if (hit) return hit;
    if (parts.length === 2) return json(company, 200, '"3"');
    if (parts[2] === "settings")
      return json({
        currency: "IRR",
        currencyLocked: false,
        legalName: null,
        fiscalStartMonth: null,
      });
    if (parts[2] === "departments")
      return json({ items: [], nextCursor: null });
    if (parts[4] === "access") return json(ME);
    return json({ items: [], nextCursor: null });
  });
}

const budget = (over: Record<string, unknown> = {}) => ({
  id: "b1",
  spaceId: "sp1",
  scopeId: ROOT,
  revision: 5,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  title: "Marketing",
  currency: "IRR",
  scale: 2,
  limit: "123456789012345678.50",
  spent: "100.25",
  reserved: "50.00",
  available: "123456789012345528.25",
  startDate: "2026-12-01",
  endDate: "2027-02-28",
  timezone: "Asia/Tehran",
  projectReferenceId: null,
  archived: false,
  ...over,
});
const change = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  budgetId: "b1",
  budgetRevision: 5,
  amount: "10.50",
  direction: "INCREASE",
  currency: "IRR",
  requester: { accessId: "m1", generation: 4, displayName: "Mehran" },
  reason: "Hire",
  state: "PENDING",
  decidedAt: null,
  decisionReason: null,
  adjustmentId: null,
  revision: 2,
  createdAt: "2026-12-02T00:00:00.000Z",
  can: { decide: false, withdraw: true },
  ...over,
});
const alert = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  budgetId: "b1",
  threshold: "500.00",
  basis: "SPENT",
  revision: 1,
  createdAt: "2026-12-03T00:00:00.000Z",
  updatedAt: "2026-12-03T00:00:00.000Z",
  revokedAt: null,
  triggered: false,
  ...over,
});
const commitment = (over: Record<string, unknown> = {}) => ({
  id: "k1",
  spaceId: "sp1",
  scopeId: ROOT,
  revision: 3,
  createdAt: "2026-12-04T00:00:00.000Z",
  updatedAt: "2026-12-04T00:00:00.000Z",
  budgetId: "b1",
  amount: "25.00",
  remaining: "25.00",
  state: "ACTIVE",
  ...over,
});

describe("P06-B · CO-4 budgets", () => {
  it("GET budgets: one list per context, exact decimal strings, no change-request reads", async () => {
    const fake = api((call, parts) =>
      call.method === "GET" && parts[5] === "budgets" && parts.length === 6
        ? json({
            items: [budget(), budget({ id: "b2", archived: true })],
            nextCursor: null,
          })
        : null,
    );
    const repo = createApiCompanyRepository(fake.client);
    const rows = await repo.budgetRows!(C);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "b1",
      departmentId: null,
      limit: "123456789012345678.50",
      spent: "100.25",
      reserved: "50.00",
      available: "123456789012345528.25",
      currency: "IRR",
      scale: 2,
      archived: false,
      revision: 5,
    });
    // The legacy name serves the other screens from the same single list and drops archived rows.
    expect((await repo.budgets(C)).map((line) => line.id)).toEqual(["b1"]);
    expect(
      fake.calls
        .filter(
          (call) => call.path.includes("budgets") && call.method === "GET",
        )
        .every((call) => call.path === `${BASE}/budgets`),
    ).toBe(true);
    expect(
      fake.calls.some((call) => call.path.includes("change-requests")),
    ).toBe(false);
  });

  it("POST budgets: company currency, planner time zone, one id as resource id and Idempotency-Key; validates locally", async () => {
    const fake = api((call, parts) =>
      call.method === "POST" && parts[5] === "budgets"
        ? json(budget({ id: call.body.id, title: call.body.title }), 201)
        : null,
    );
    const repo = createApiCompanyRepository(fake.client);
    const input = {
      actionId: "11111111-1111-4111-8111-111111111111",
      title: "  Marketing ",
      amount: "1500000.5",
      startDate: "2026-12-01",
      endDate: "2027-02-28",
      projectReferenceId: "p1",
    };
    expect(await repo.createBudget!(C, null, input)).toMatchObject({
      id: input.actionId,
      title: "Marketing",
    });
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post.path).toBe(`${BASE}/budgets`);
    expect(post.key).toBe(input.actionId);
    expect(post.body).toMatchObject({
      id: input.actionId,
      title: "Marketing",
      amount: "1500000.5",
      currency: "IRR",
      startDate: "2026-12-01",
      endDate: "2027-02-28",
      projectReferenceId: "p1",
    });
    expect(typeof post.body.timezone).toBe("string");
    await expect(
      repo.createBudget!(C, null, { ...input, amount: "1e3" }),
    ).rejects.toMatchObject({ code: "invalid", message: "invalid-money" });
    await expect(
      repo.createBudget!(C, null, { ...input, amount: "0" }),
    ).rejects.toMatchObject({ message: "invalid-money" });
    await expect(
      repo.createBudget!(C, null, { ...input, endDate: "2026-11-01" }),
    ).rejects.toMatchObject({ message: "window" });
    await expect(
      repo.createBudget!(C, null, { ...input, title: "  " }),
    ).rejects.toMatchObject({ message: "title-required" });
    expect(fake.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("GET budgets/{target} and PATCH …/archive with the revision read just before", async () => {
    let archived = false;
    const fake = api((call, parts) => {
      if (parts[5] === "budgets" && parts[7] === "archive") {
        archived = Boolean(call.body.archived);
        return json(budget({ archived, revision: 6 }), 200, '"6"');
      }
      if (parts[5] === "budgets" && parts.length === 7)
        return json(
          budget({ archived, revision: archived ? 6 : 5 }),
          200,
          archived ? '"6"' : '"5"',
        );
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.budgetRow!(C, null, "b1")).toMatchObject({
      id: "b1",
      revision: 5,
    });
    expect(await repo.setBudgetArchived!(C, null, "b1", true)).toMatchObject({
      archived: true,
    });
    const patch = fake.calls.find((call) => call.method === "PATCH")!;
    expect(patch).toMatchObject({
      path: `${BASE}/budgets/b1/archive`,
      ifMatch: '"5"',
      body: { archived: true },
    });
    await repo.setBudgetArchived!(C, null, "b1", false);
    expect(
      fake.calls.filter((call) => call.method === "PATCH").at(-1),
    ).toMatchObject({ ifMatch: '"6"', body: { archived: false } });
  });
});

describe("P06-B · CO-4 commitments", () => {
  it("lists, creates (key = id) and releases with the listed revision", async () => {
    const fake = api((call, parts) => {
      if (
        parts[5] === "budgets" &&
        parts[7] === "commitments" &&
        call.method === "GET"
      )
        return json({ items: [commitment()], nextCursor: null });
      if (parts[5] === "budgets" && parts[7] === "commitments")
        return json(
          commitment({
            id: call.body.id,
            amount: call.body.amount,
            remaining: call.body.amount,
          }),
          201,
        );
      if (parts[5] === "commitments" && parts[7] === "release")
        return json(
          commitment({ state: "RELEASED", remaining: "0.00", revision: 4 }),
          200,
          '"4"',
        );
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const [row] = await repo.budgetCommitments!(C, null, "b1");
    expect(row).toMatchObject({
      id: "k1",
      amount: "25.00",
      remaining: "25.00",
      state: "active",
      revision: 3,
    });
    expect(
      await repo.createBudgetCommitment!(C, null, "b1", {
        actionId: "22222222-2222-4222-8222-222222222222",
        amount: "12.34",
      }),
    ).toMatchObject({ amount: "12.34" });
    const post = fake.calls.find(
      (call) => call.method === "POST" && call.path.endsWith("/commitments"),
    )!;
    expect(post).toMatchObject({
      path: `${BASE}/budgets/b1/commitments`,
      key: "22222222-2222-4222-8222-222222222222",
      body: { id: "22222222-2222-4222-8222-222222222222", amount: "12.34" },
    });
    expect(await repo.releaseBudgetCommitment!(C, null, row!)).toMatchObject({
      state: "released",
      remaining: "0.00",
    });
    expect(
      fake.calls.find((call) => call.path.endsWith("/release")),
    ).toMatchObject({
      method: "POST",
      path: `${BASE}/commitments/k1/release`,
      ifMatch: '"3"',
    });
  });

  it("refuses a commitment beyond what is available with the server's reason", async () => {
    const fake = api((call, parts) =>
      call.method === "POST" && parts[7] === "commitments"
        ? fail(409, "BUDGET_LIMIT_EXCEEDED")
        : null,
    );
    const repo = createApiCompanyRepository(fake.client);
    await expect(
      repo.createBudgetCommitment!(C, null, "b1", {
        actionId: "x",
        amount: "9999",
      }),
    ).rejects.toMatchObject({ code: "conflict", message: "budget-limit" });
  });

  it("tells the reviewed commitment and currency refusals apart and keeps any other 409 generic", async () => {
    const refuse = (reason: string) =>
      createApiCompanyRepository(
        api((call, parts) =>
          call.method === "POST" && parts[7] === "commitments"
            ? fail(409, reason)
            : null,
        ).client,
      ).createBudgetCommitment!(C, null, "b1", { actionId: "x", amount: "1" });
    await expect(refuse("COMMITMENT_EXHAUSTED")).rejects.toMatchObject({
      code: "conflict",
      message: "commitment-exhausted",
    });
    await expect(refuse("COMPANY_CURRENCY_MISMATCH")).rejects.toMatchObject({
      code: "conflict",
      message: "currency-mismatch",
    });
    await expect(refuse("SOMETHING_INTERNAL")).rejects.toMatchObject({
      code: "conflict",
      message: "stale",
    });
  });
});

describe("P06-B · CO-4 change requests", () => {
  it("lists newest first with the server's can flags, creates INCREASE / DECREASE, reads one", async () => {
    const fake = api((call, parts) => {
      if (
        parts[5] === "budgets" &&
        parts[7] === "change-requests" &&
        call.method === "GET"
      ) {
        return json({
          items: [
            change({
              id: "old",
              state: "REJECTED",
              createdAt: "2026-11-01T00:00:00.000Z",
              can: { decide: false, withdraw: false },
              decisionReason: "No",
            }),
            change({
              can: { decide: true, withdraw: false },
              requester: { accessId: "m9", generation: 1, displayName: "Sara" },
            }),
          ],
          nextCursor: null,
        });
      }
      if (parts[5] === "budgets" && parts[7] === "change-requests")
        return json(
          change({
            id: call.body.id,
            amount: call.body.amount,
            direction: call.body.direction,
          }),
          201,
        );
      if (parts[5] === "budget-change-requests" && parts.length === 7)
        return json(change(), 200, '"2"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const rows = await repo.budgetChanges!(C, null, "b1");
    expect(rows.map((row) => row.id)).toEqual(["r1", "old"]);
    expect(rows[0]).toMatchObject({
      state: "pending",
      canDecide: true,
      canWithdraw: false,
      mine: false,
      requesterName: "Sara",
      amount: "10.50",
      direction: "increase",
    });
    expect(rows[1]).toMatchObject({
      state: "rejected",
      decisionReason: "No",
      canDecide: false,
    });
    const made = await repo.createBudgetChange!(C, null, "b1", {
      actionId: "33333333-3333-4333-8333-333333333333",
      direction: "decrease",
      amount: "0.01",
      reason: " Cut ",
    });
    expect(made).toMatchObject({
      direction: "decrease",
      amount: "0.01",
      mine: true,
    });
    const post = fake.calls.find((call) => call.method === "POST")!;
    expect(post).toMatchObject({
      path: `${BASE}/budgets/b1/change-requests`,
      key: "33333333-3333-4333-8333-333333333333",
      body: {
        id: "33333333-3333-4333-8333-333333333333",
        amount: "0.01",
        direction: "DECREASE",
        reason: "Cut",
      },
    });
    expect(await repo.budgetChange!(C, null, "r1")).toMatchObject({
      id: "r1",
      canWithdraw: true,
    });
    expect(fake.calls.at(-1)).toMatchObject({
      method: "GET",
      path: `${BASE}/budget-change-requests/r1`,
    });
    await expect(
      repo.createBudgetChange!(C, null, "b1", {
        actionId: "x",
        direction: "increase",
        amount: "5",
        reason: "   ",
      }),
    ).rejects.toMatchObject({ message: "reason-required" });
  });

  it("a direct decision reads the request first, sends its revision and needs a reason to reject", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "budget-change-requests" && parts[7] === "decision")
        return json(
          change({
            state: call.body.decision === "APPROVE" ? "APPROVED" : "REJECTED",
            revision: 3,
            can: { decide: false, withdraw: false },
          }),
          200,
          '"3"',
        );
      if (parts[5] === "budget-change-requests" && parts.length === 7)
        return json(change({ revision: 2 }), 200, '"2"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(
      await repo.decideBudgetChange!(C, null, "r1", "approve", null),
    ).toMatchObject({ state: "approved" });
    expect(
      fake.calls.find((call) => call.path.endsWith("/decision")),
    ).toMatchObject({
      method: "POST",
      path: `${BASE}/budget-change-requests/r1/decision`,
      ifMatch: '"2"',
      body: { decision: "APPROVE" },
    });
    await expect(
      repo.decideBudgetChange!(C, null, "r1", "reject", "  "),
    ).rejects.toMatchObject({ message: "reason-required" });
    expect(
      await repo.decideBudgetChange!(C, null, "r1", "reject", " Too high "),
    ).toMatchObject({ state: "rejected" });
    expect(
      fake.calls.filter((call) => call.path.endsWith("/decision")).at(-1)!.body,
    ).toEqual({ decision: "REJECT", reason: "Too high" });
  });

  it("never bypasses a chain: a controlled request is refused with chain-controlled and not retried", async () => {
    const fake = api((call, parts) => {
      if (parts[7] === "decision")
        return fail(409, "CONTROLLED_FINANCIAL_APPROVAL_REQUIRED");
      if (parts[5] === "budget-change-requests" && parts.length === 7)
        return json(change(), 200, '"2"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await expect(
      repo.decideBudgetChange!(C, null, "r1", "approve", null),
    ).rejects.toMatchObject({ code: "conflict", message: "chain-controlled" });
    expect(
      fake.calls.filter((call) => call.path.endsWith("/decision")),
    ).toHaveLength(1);
  });

  it("maps the server's other reasons", async () => {
    let reason = "";
    let status = 409;
    const fake = api((call, parts) => {
      if (call.method === "POST") return fail(status, reason);
      if (parts[5] === "budget-change-requests" && parts.length === 7)
        return json(change(), 200, '"2"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const decide = () =>
      repo.decideBudgetChange!(C, null, "r1", "approve", null);
    for (const [code, code409, message] of [
      ["SELF_APPROVAL_FORBIDDEN", 403, "self-approval"],
      ["APPROVAL_POLICY_REQUIRED", 409, "policy-applies"],
      ["BUDGET_CHANGE_CLOSED", 409, "change-closed"],
      ["BUDGET_CHANGED", 409, "budget-changed"],
      ["BUDGET_LIMIT_EXCEEDED", 409, "budget-limit"],
    ] as const) {
      reason = code;
      status = code409;
      await expect(decide()).rejects.toMatchObject({ message });
    }
    reason = "BUDGET_CHANGE_PENDING";
    status = 409;
    await expect(
      repo.createBudgetChange!(C, null, "b1", {
        actionId: "x",
        direction: "increase",
        amount: "5",
        reason: "r",
      }),
    ).rejects.toMatchObject({ message: "change-pending" });
    reason = "INVALID_EXACT_MONEY";
    status = 400;
    await expect(
      repo.createBudgetCommitment!(C, null, "b1", {
        actionId: "x",
        amount: "5",
      }),
    ).rejects.toMatchObject({ code: "invalid", message: "invalid-money" });
    reason = "";
    status = 409;
    await expect(decide()).rejects.toMatchObject({
      code: "conflict",
      message: "stale",
    });
  });

  it("withdraw reads the request and sends its revision", async () => {
    const fake = api((call, parts) => {
      if (parts[7] === "withdraw")
        return json(
          change({
            state: "WITHDRAWN",
            revision: 3,
            can: { decide: false, withdraw: false },
          }),
          200,
          '"3"',
        );
      if (parts[5] === "budget-change-requests" && parts.length === 7)
        return json(change({ revision: 2 }), 200, '"2"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.withdrawBudgetChange!(C, null, "r1")).toMatchObject({
      state: "withdrawn",
    });
    expect(
      fake.calls.find((call) => call.path.endsWith("/withdraw")),
    ).toMatchObject({
      method: "POST",
      path: `${BASE}/budget-change-requests/r1/withdraw`,
      ifMatch: '"2"',
    });
  });

  it("the legacy requestBudgetChange computes the delta with exact decimals", async () => {
    const fake = api((call, parts) => {
      if (parts[5] === "budgets" && parts[7] === "change-requests")
        return json(
          change({
            id: call.body.id,
            amount: call.body.amount,
            direction: call.body.direction,
          }),
          201,
        );
      if (parts[5] === "budgets" && parts.length === 7)
        return json(budget({ limit: "1000000.50" }), 200, '"5"');
      if (parts[5] === "budgets")
        return json({
          items: [budget({ limit: "1000000.50" })],
          nextCursor: null,
        });
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await repo.requestBudgetChange("c1", "b1", 2_000_000, "Launch");
    expect(
      fake.calls.find((call) => call.method === "POST")!.body,
    ).toMatchObject({
      amount: "999999.50",
      direction: "INCREASE",
      reason: "Launch",
    });
  });
});

describe("P06-B · CO-4 alert rules", () => {
  it("lists a context once with triggered and revoked flags, creates and revokes", async () => {
    const fake = api((call, parts) => {
      if (
        parts[5] === "budget-alerts" &&
        parts.length === 6 &&
        call.method === "GET"
      )
        return json({
          items: [
            alert({
              id: "a0",
              triggered: true,
              createdAt: "2026-12-05T00:00:00.000Z",
            }),
            alert({ revokedAt: "2026-12-06T00:00:00.000Z" }),
          ],
          nextCursor: null,
        });
      if (parts[5] === "budget-alerts" && parts.length === 6)
        return json(
          alert({
            id: call.body.id,
            threshold: call.body.threshold,
            basis: call.body.basis,
          }),
        );
      if (parts[7] === "revoke")
        return json(
          alert({ revokedAt: "2026-12-07T00:00:00.000Z", revision: 2 }),
          200,
          '"2"',
        );
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const rules = await repo.budgetAlerts!(C, null);
    expect(rules).toMatchObject([
      {
        id: "a0",
        triggered: true,
        revoked: false,
        basis: "spent",
        threshold: "500.00",
      },
      { id: "a1", triggered: false, revoked: true },
    ]);
    const created = await repo.createBudgetAlert!(C, null, {
      actionId: "44444444-4444-4444-8444-444444444444",
      budgetId: "b1",
      threshold: "750.5",
      basis: "committed",
    });
    expect(created).toMatchObject({ threshold: "750.5", basis: "committed" });
    expect(fake.calls.find((call) => call.method === "POST")).toMatchObject({
      path: `${BASE}/budget-alerts`,
      key: "44444444-4444-4444-8444-444444444444",
      body: {
        id: "44444444-4444-4444-8444-444444444444",
        budgetId: "b1",
        threshold: "750.5",
        basis: "COMMITTED",
      },
    });
    expect(await repo.revokeBudgetAlert!(C, null, rules[1]!)).toMatchObject({
      revoked: true,
    });
    expect(
      fake.calls.find((call) => call.path.endsWith("/revoke")),
    ).toMatchObject({
      method: "POST",
      path: `${BASE}/budget-alerts/a1/revoke`,
      ifMatch: '"1"',
    });
    await expect(
      repo.createBudgetAlert!(C, null, {
        actionId: "x",
        budgetId: "b1",
        threshold: "12%",
        basis: "spent",
      }),
    ).rejects.toMatchObject({ message: "invalid-money" });
  });
});

describe("P06-B · CO-4 department isolation", () => {
  it("reads only contexts the caller manages; a Dept Manager never asks the root", async () => {
    const dept = {
      id: "d1",
      title: "Ops",
      scopeId: "dept-scope",
      spaceId: "sp1",
      state: "ACTIVE",
      revision: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const fake = fakeApi((call, parts) => {
      if (parts.length === 2) return json(company, 200, '"3"');
      if (parts[2] === "settings")
        return json({
          currency: "IRR",
          currencyLocked: false,
          legalName: null,
          fiscalStartMonth: null,
        });
      if (parts[2] === "departments")
        return json({ items: [dept], nextCursor: null });
      if (parts[4] === "access")
        return json({
          ...ME,
          role: parts[3] === "dept-scope" ? "DEPT_MANAGER" : "MEMBER",
        });
      if (parts[5] === "budgets")
        return json({
          items: [budget({ id: "b-ops", scopeId: "dept-scope", title: "Ops" })],
          nextCursor: null,
        });
      return json({ items: [], nextCursor: null });
    });
    const repo = createApiCompanyRepository(fake.client);
    const rows = await repo.budgetRows!(C);
    expect(rows.map((row) => [row.id, row.departmentId])).toEqual([
      ["b-ops", "d1"],
    ]);
    expect(
      fake.calls
        .filter((call) => call.path.endsWith("/finance/budgets"))
        .map((call) => call.path),
    ).toEqual(["/companies/c1/contexts/dept-scope/finance/budgets"]);
  });
});
