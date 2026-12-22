import { describe, expect, it } from "vitest";
import { createApiCompanyRepository } from "./api-company-repository";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P06-B · CO-3: each of the 25 reimbursement / payment-run / acknowledgement operations — path, headers, body — plus exact money and refusal mapping. */

const C = "c1";
const ROOT = "root-scope";
const BASE = `/companies/${C}/contexts/${ROOT}`;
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
const person = (accessId: string, name: string) => ({
  accessId,
  generation: 2,
  displayName: name,
});
const KEY = "11111111-1111-4111-8111-111111111111";

const request = (
  state: string,
  revision = 1,
  extra: Record<string, unknown> = {},
) => ({
  id: "r1",
  spaceId: "sp1",
  scopeId: ROOT,
  revision,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  bucketId: "b1",
  expenseVersionId: "ev1",
  beneficiary: person("m1", "Mehran"),
  amount: "120.50",
  currency: "IRR",
  scale: 2,
  state,
  reserved: "0.00",
  acknowledged: "0.00",
  pending: "0.00",
  settlement: "UNACKNOWLEDGED",
  ...extra,
});
const payment = (
  state: string,
  revision = 1,
  author = person("m2", "Sara"),
) => ({
  id: "p1",
  spaceId: "sp1",
  scopeId: ROOT,
  revision,
  createdAt: "2026-12-03T00:00:00.000Z",
  updatedAt: "2026-12-03T00:00:00.000Z",
  requestId: "r1",
  bucketId: "b1",
  author,
  amount: "50.25",
  reference: "TRX-1",
  state,
});
const correction = (state: string, revision = 1) => ({
  id: "k1",
  spaceId: "sp1",
  scopeId: ROOT,
  revision,
  createdAt: "2026-12-04T00:00:00.000Z",
  updatedAt: "2026-12-04T00:00:00.000Z",
  paymentId: "p1",
  requestId: "r1",
  bucketId: "b1",
  author: person("m2", "Sara"),
  amount: "10.00",
  reason: "Overpaid",
  state,
});
const run = (
  state: string,
  revision = 1,
  can = { confirm: true, cancel: true },
) => ({
  id: "run1",
  label: "December",
  state,
  currency: "IRR",
  total: "50.25",
  reference: state === "CONFIRMED" ? "BATCH-9" : null,
  items: [{ reimbursementId: "r1", amount: "50.25", acknowledgementId: null }],
  closedAt: null,
  revision,
  createdAt: "2026-12-05T00:00:00.000Z",
  can,
});
const expense = (
  id: string,
  over: Record<string, unknown> = {},
  current: Record<string, unknown> = {},
) => ({
  id,
  spaceId: "sp1",
  scopeId: ROOT,
  revision: 2,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  state: "APPROVED",
  effectiveVersionId: `${id}-v`,
  current: {
    id: `${id}-v`,
    kind: "ORIGINAL",
    state: "APPROVED",
    requester: person("m1", "Mehran"),
    payer: person("m1", "Mehran"),
    amount: "980.1234",
    currency: "IRR",
    scale: 4,
    vendor: "Taxi",
    occurredDate: "2026-11-01",
    ...current,
  },
  ...over,
});
const page = (items: unknown[]) => json({ items, nextCursor: null });
const conflict = (reason?: string) =>
  json(
    {
      error: {
        code: "CONFLICT",
        message: "x",
        requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4",
        ...(reason ? { details: [{ path: "", code: reason }] } : {}),
      },
    },
    409,
  );

function api(handle: (call: FakeCall, path: string) => Response | null) {
  return fakeApi((call, parts) => {
    const hit = handle(call, call.path);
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
const only = (calls: FakeCall[], method: string, path: string) =>
  calls.filter((call) => call.method === method && call.path === path);
const writes = (calls: FakeCall[]) =>
  calls.filter((call) => call.method !== "GET");

describe("P06-B · CO-3 reimbursement requests", () => {
  it("lists, reads, creates (idempotent), edits, submits (policy / chain), cancels, closes, reads history and balances — one call each, correct shape", async () => {
    let state = "DRAFT";
    let revision = 1;
    const fake = api((call, path) => {
      if (path === `${BASE}/reimbursements` && call.method === "GET")
        return page([
          request("DRAFT", 1, { reserved: "5.50", settlement: "PARTIAL" }),
        ]);
      if (path === `${BASE}/reimbursements` && call.method === "POST")
        return json(
          request("DRAFT", 1, { id: call.body.id, amount: call.body.amount }),
          201,
          '"1"',
        );
      if (path === `${BASE}/reimbursements/r1` && call.method === "GET")
        return json(request(state, revision), 200, `"${revision}"`);
      if (path === `${BASE}/reimbursements/r1` && call.method === "PATCH")
        return json(request("DRAFT", ++revision, { amount: call.body.amount }));
      if (path === `${BASE}/finance/reimbursements/r1/submit-by-policy`)
        return ((state = "SUBMITTED"), ++revision, json({ id: "ap1" }));
      if (path === `${BASE}/reimbursements/r1/submit`)
        return ((state = "SUBMITTED"), ++revision, json({ id: "ap2" }));
      if (path === `${BASE}/reimbursements/r1/cancel`)
        return ((state = "CANCELED"), ++revision, json({}));
      if (path === `${BASE}/reimbursements/r1/close`)
        return ((state = "CLOSED"), ++revision, json({}));
      if (path === `${BASE}/reimbursements/r1/history`)
        return page([
          {
            id: "e2",
            kind: "APPROVAL",
            createdAt: "2026-12-02T00:00:00.000Z",
            entitlement: "0",
            reserved: "120.50",
            acknowledged: "0",
            pending: "0",
            createdByDisplayName: "Sara",
          },
          {
            id: "e1",
            kind: "INITIAL",
            createdAt: "2026-12-01T00:00:00.000Z",
            entitlement: "980.1234",
            reserved: "0",
            acknowledged: "0",
            pending: "0",
          },
        ]);
      if (path === `${BASE}/expenses`)
        return page([
          expense("x1"),
          expense("x2", { state: "PENDING" }),
          expense("x3", {}, { payer: person("m9", "Other") }),
          expense("x4", { effectiveVersionId: "other" }),
        ]);
      if (path === `${BASE}/expenses/x1/reimbursement-balances`)
        return page([
          {
            id: "b1",
            beneficiaryActorId: "a1",
            beneficiaryDisplayName: "Mehran",
            currency: "IRR",
            scale: 4,
            entitlement: "980.1234",
            reserved: "120.50",
            acknowledged: "0",
            pending: "0",
            available: "859.6234",
            excess: "0",
            reconciliationRequired: false,
          },
        ]);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);

    const list = await repo.reimbursementRequests!(C, null);
    expect(list).toMatchObject([
      {
        id: "r1",
        departmentId: null,
        state: "draft",
        settlement: "partial",
        mine: true,
        amount: "120.50",
        reserved: "5.50",
        beneficiary: { name: "Mehran" },
      },
    ]);
    expect(await repo.reimbursementRequest!(C, null, "r1")).toMatchObject({
      id: "r1",
      revision: 1,
    });

    expect(
      (await repo.reimbursableExpenses!(C, null)).map((row) => [
        row.id,
        row.amount,
        row.title,
      ]),
    ).toEqual([["x1", "980.1234", "Taxi"]]);
    const balances = await repo.reimbursementBalances!(C, null, "x1");
    expect(balances).toMatchObject([
      { available: "859.6234", excess: "0", reconciliationRequired: false },
    ]);

    const created = await repo.createReimbursement!(C, null, {
      expenseId: "x1",
      amount: "120.5",
      actionKey: KEY,
    });
    expect(created).toMatchObject({ id: KEY, amount: "120.5" });
    expect(only(fake.calls, "POST", `${BASE}/reimbursements`)).toMatchObject([
      { key: KEY, body: { id: KEY, expenseId: "x1", amount: "120.5" } },
    ]);

    await repo.updateReimbursementAmount!(C, null, "r1", "100.25");
    expect(
      only(fake.calls, "PATCH", `${BASE}/reimbursements/r1`),
    ).toMatchObject([{ ifMatch: '"1"', body: { amount: "100.25" } }]);

    state = "DRAFT";
    revision = 2;
    expect(
      await repo.submitReimbursement!(C, null, "r1", { kind: "policy" }),
    ).toMatchObject({ state: "submitted" });
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/finance/reimbursements/r1/submit-by-policy`,
      ),
    ).toMatchObject([{ ifMatch: '"2"' }]);

    state = "DRAFT";
    await repo.submitReimbursement!(C, null, "r1", {
      kind: "chain",
      workflowVersionId: "wv1",
    });
    expect(
      only(fake.calls, "POST", `${BASE}/reimbursements/r1/submit`),
    ).toMatchObject([{ body: { workflowVersionId: "wv1" } }]);

    await repo.cancelReimbursement!(C, null, "r1");
    expect(
      only(fake.calls, "POST", `${BASE}/reimbursements/r1/cancel`),
    ).toHaveLength(1);
    state = "APPROVED";
    await repo.closeReimbursement!(C, null, "r1");
    expect(
      only(fake.calls, "POST", `${BASE}/reimbursements/r1/close`),
    ).toMatchObject([
      { ifMatch: revision > 0 ? expect.stringMatching(/^"\d+"$/) : null },
    ]);

    const history = await repo.reimbursementHistory!(C, null, "r1");
    expect(history.map((row) => [row.kind, row.by])).toEqual([
      ["initial", null],
      ["approval", "Sara"],
    ]);
    // A single list read for the whole screen: the expense list was read once.
    expect(only(fake.calls, "GET", `${BASE}/expenses`)).toHaveLength(1);
  });

  it("a balance read the caller may not make (403) is `null`, not an error and not zero", async () => {
    const fake = api((_call, path) =>
      path.endsWith("/reimbursement-balances") ? err(403) : null,
    );
    expect(
      await createApiCompanyRepository(fake.client).reimbursementBalances!(
        C,
        null,
        "x1",
      ),
    ).toBeNull();
  });

  it("keeps exact decimals: no Number maths, Persian digits normalised, too many places refused before any request", async () => {
    const big = "123456789012345678.1234";
    const fake = api((call, path) => {
      if (path === `${BASE}/reimbursements/r1` && call.method === "GET")
        return json(request("DRAFT", 1, { amount: big }), 200, '"1"');
      if (path === `${BASE}/reimbursements/r1` && call.method === "PATCH")
        return json(request("DRAFT", 2, { amount: call.body.amount }));
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect((await repo.reimbursementRequest!(C, null, "r1")).amount).toBe(big);
    await repo.updateReimbursementAmount!(C, null, "r1", "۱٬۲۳۴٫۵");
    expect(
      only(fake.calls, "PATCH", `${BASE}/reimbursements/r1`)[0]!.body,
    ).toEqual({ amount: "1234.5" });
    await repo.updateReimbursementAmount!(C, null, "r1", "0.1");
    expect(
      only(fake.calls, "PATCH", `${BASE}/reimbursements/r1`)[1]!.body,
    ).toEqual({ amount: "0.1" });
    const before = fake.calls.length;
    await expect(
      repo.updateReimbursementAmount!(C, null, "r1", "1.23456"),
    ).rejects.toMatchObject({ code: "invalid", message: "invalid-money" });
    await expect(
      repo.updateReimbursementAmount!(C, null, "r1", "0"),
    ).rejects.toMatchObject({ code: "invalid", message: "invalid-money" });
    await expect(
      repo.createReimbursement!(C, null, {
        expenseId: "x1",
        amount: "abc",
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ message: "invalid-money" });
    expect(fake.calls.length).toBe(before);
  });
});

describe("P06-B · CO-3 submission routing and refusals", () => {
  const refusal =
    (status: number, reason?: string) => (call: FakeCall, path: string) => {
      if (path === `${BASE}/reimbursements/r1` && call.method === "GET")
        return json(request("DRAFT", 1), 200, '"1"');
      if (call.method === "POST")
        return reason
          ? conflict(reason)
          : status === 409
            ? conflict()
            : err(status);
      return null;
    };

  it("by policy: 'no policy applies' is told apart from other refusals so the screen can offer the chain picker", async () => {
    const repo = createApiCompanyRepository(
      api(refusal(409, "APPROVAL_POLICY_REQUIRED")).client,
    );
    await expect(
      repo.submitReimbursement!(C, null, "r1", { kind: "policy" }),
    ).rejects.toMatchObject({ code: "conflict", message: "no-policy" });
  });

  it("a chosen chain refused because a policy applies, or because it is not the policy's chain", async () => {
    const policy = createApiCompanyRepository(
      api(refusal(409, "APPROVAL_POLICY_REQUIRED")).client,
    );
    await expect(
      policy.submitReimbursement!(C, null, "r1", {
        kind: "chain",
        workflowVersionId: "wv1",
      }),
    ).rejects.toMatchObject({ message: "policy-applies" });
    const mismatch = createApiCompanyRepository(
      api(refusal(409, "APPROVAL_POLICY_WORKFLOW_MISMATCH")).client,
    );
    await expect(
      mismatch.submitReimbursement!(C, null, "r1", {
        kind: "chain",
        workflowVersionId: "wv1",
      }),
    ).rejects.toMatchObject({ message: "policy-chain-mismatch" });
  });

  it("a server refusal of the requester's own chain (403) is reported as self-approval; a reviewer route is refused with no request", async () => {
    const fake = api(refusal(403));
    const repo = createApiCompanyRepository(fake.client);
    await expect(
      repo.submitReimbursement!(C, null, "r1", {
        kind: "chain",
        workflowVersionId: "wv1",
      }),
    ).rejects.toMatchObject({ code: "forbidden", message: "self-approval" });
    const before = fake.calls.length;
    await expect(
      repo.submitReimbursement!(C, null, "r1", {
        kind: "reviewer",
        accessId: "m2",
        generation: 2,
      }),
    ).rejects.toMatchObject({ message: "route-unsupported" });
    expect(fake.calls.length).toBe(before);
  });

  it("a 409 is replayed once only when the fresh read shows a newer revision; a business refusal is never replayed", async () => {
    let reads = 0;
    const stale = api((call, path) => {
      if (path === `${BASE}/reimbursements/r1` && call.method === "GET")
        return json(request("DRAFT", ++reads > 1 ? 2 : 1), 200);
      if (path === `${BASE}/reimbursements/r1/cancel`)
        return writes(stale.calls).length === 1 ? conflict() : json({});
      return null;
    });
    await createApiCompanyRepository(stale.client).cancelReimbursement!(
      C,
      null,
      "r1",
    );
    expect(
      only(stale.calls, "POST", `${BASE}/reimbursements/r1/cancel`).map(
        (call) => call.ifMatch,
      ),
    ).toEqual(['"1"', '"2"']);

    const business = api((call, path) => {
      if (path === `${BASE}/reimbursements/r1` && call.method === "GET")
        return json(request("APPROVED", 4), 200);
      if (path === `${BASE}/reimbursements/r1/cancel`) return conflict();
      return null;
    });
    await expect(
      createApiCompanyRepository(business.client).cancelReimbursement!(
        C,
        null,
        "r1",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(
      only(business.calls, "POST", `${BASE}/reimbursements/r1/cancel`),
    ).toHaveLength(1);
  });

  it("a create refused by the server (not the payer) is forbidden; an INVALID_EXACT_MONEY conflict is an invalid amount", async () => {
    const forbidden = createApiCompanyRepository(
      api((call) => (call.method === "POST" ? err(403) : null)).client,
    );
    await expect(
      forbidden.createReimbursement!(C, null, {
        expenseId: "x1",
        amount: "1",
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const money = createApiCompanyRepository(
      api((call) =>
        call.method === "POST" ? conflict("INVALID_EXACT_MONEY") : null,
      ).client,
    );
    await expect(
      money.createReimbursement!(C, null, {
        expenseId: "x1",
        amount: "1",
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ code: "invalid", message: "invalid-money" });
  });
});

describe("P06-B · CO-3 payment acknowledgements and corrections", () => {
  it("lists, proposes (idempotent), reads, decides (Acknowledge / Dispute, no note) and cancels with fresh revisions", async () => {
    let paymentState = "PROPOSED";
    let revision = 3;
    const fake = api((call, path) => {
      if (
        path === `${BASE}/reimbursements/r1/payment-acknowledgements` &&
        call.method === "GET"
      )
        return page([payment("PROPOSED")]);
      if (
        path === `${BASE}/reimbursements/r1/payment-acknowledgements` &&
        call.method === "POST"
      )
        return json(payment("PROPOSED", 1, person("m1", "Mehran")), 201);
      if (
        path === `${BASE}/payment-acknowledgements/p1` &&
        call.method === "GET"
      )
        return json(payment(paymentState, revision));
      if (
        path.startsWith(`${BASE}/payment-acknowledgements/p1/`) &&
        call.method === "POST"
      )
        return (
          (paymentState =
            call.body.decision === "DISPUTE"
              ? "DISPUTED"
              : path.endsWith("/cancel")
                ? "CANCELED"
                : "ACKNOWLEDGED"),
          revision++,
          json(payment(paymentState, revision))
        );
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.paymentAcknowledgements!(C, null, "r1")).toMatchObject([
      {
        id: "p1",
        state: "proposed",
        amount: "50.25",
        reference: "TRX-1",
        authorIsMe: false,
        author: { name: "Sara" },
      },
    ]);
    const proposed = await repo.proposePaymentAcknowledgement!(C, null, "r1", {
      amount: "50.25",
      reference: "  TRX-1  ",
      actionKey: KEY,
    });
    expect(proposed.authorIsMe).toBe(true);
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/reimbursements/r1/payment-acknowledgements`,
      ),
    ).toMatchObject([
      { key: KEY, body: { id: KEY, amount: "50.25", reference: "TRX-1" } },
    ]);

    expect(
      await repo.decidePaymentAcknowledgement!(C, null, "p1", "acknowledge"),
    ).toMatchObject({ state: "acknowledged" });
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/payment-acknowledgements/p1/decision`,
      )[0],
    ).toMatchObject({ ifMatch: '"3"', body: { decision: "ACKNOWLEDGE" } });
    paymentState = "PROPOSED";
    expect(
      await repo.decidePaymentAcknowledgement!(C, null, "p1", "dispute"),
    ).toMatchObject({ state: "disputed" });
    // The dispute carries no free-text note: the body is only the decision.
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/payment-acknowledgements/p1/decision`,
      )[1]!.body,
    ).toEqual({ decision: "DISPUTE" });
    paymentState = "PROPOSED";
    await repo.cancelPaymentAcknowledgement!(C, null, "p1");
    expect(
      only(fake.calls, "POST", `${BASE}/payment-acknowledgements/p1/cancel`),
    ).toMatchObject([{ ifMatch: expect.stringMatching(/^"\d+"$/), body: {} }]);
  });

  it("a payment proposed against the beneficiary themself (403) or beyond the outstanding amount (409) is refused as such", async () => {
    const self = createApiCompanyRepository(
      api((call) => (call.method === "POST" ? err(403) : null)).client,
    );
    await expect(
      self.proposePaymentAcknowledgement!(C, null, "r1", {
        amount: "1",
        reference: "",
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const over = createApiCompanyRepository(
      api((call) => (call.method === "POST" ? conflict() : null)).client,
    );
    await expect(
      over.proposePaymentAcknowledgement!(C, null, "r1", {
        amount: "1",
        reference: "",
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("tells the reviewed refusal reasons apart (409 and 403) and keeps every other refusal generic", async () => {
    const forbiddenWith = (reason: string) =>
      json(
        {
          error: {
            code: "FORBIDDEN",
            message: "x",
            requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4",
            details: [{ path: "", code: reason }],
          },
        },
        403,
      );
    const run = (response: Response) =>
      createApiCompanyRepository(
        api((call) => (call.method === "POST" ? response : null)).client,
      ).createPaymentRun!(C, null, {
        label: "L",
        reimbursementIds: ["r1"],
        actionKey: KEY,
      });
    const cases: [Response, string][] = [
      [conflict("NOT_ELIGIBLE"), "not-eligible"],
      [conflict("RUN_CLOSED"), "run-closed"],
      [conflict("RUN_ITEM_CHANGED"), "run-item-changed"],
      [conflict("REIMBURSEMENT_BALANCE_CONFLICT"), "balance-conflict"],
      [conflict("REIMBURSEMENT_SOURCE_SUPERSEDED"), "source-superseded"],
      [
        conflict("EFFECTIVE_APPROVED_EXPENSE_REQUIRED"),
        "approved-expense-required",
      ],
      [conflict("DUPLICATE_ITEM"), "duplicate-item"],
      [conflict("COMPANY_CURRENCY_MISMATCH"), "currency-mismatch"],
      [forbiddenWith("SELF_PAYMENT_FORBIDDEN"), "self-payment"],
    ];
    for (const [response, key] of cases)
      await expect(run(response)).rejects.toMatchObject({ message: key });
    await expect(run(conflict("SOMETHING_INTERNAL"))).rejects.toMatchObject({
      code: "conflict",
      message: "conflict",
    });
    await expect(
      run(forbiddenWith("SOMETHING_INTERNAL")),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("a non-manager's balance read returns only what the server sends (their own), and an empty list stays empty", async () => {
    const fake = api((_call, path) =>
      path.endsWith("/reimbursement-balances") ? page([]) : null,
    );
    expect(
      await createApiCompanyRepository(fake.client).reimbursementBalances!(
        C,
        null,
        "x1",
      ),
    ).toEqual([]);
  });

  it("lists, proposes, decides (Acknowledge / Decline) and cancels a correction; the revision comes from the corrections list", async () => {
    let revision = 5;
    const fake = api((call, path) => {
      if (
        path === `${BASE}/payment-acknowledgements/p1/corrections` &&
        call.method === "GET"
      )
        return page([correction("PROPOSED", revision)]);
      if (
        path === `${BASE}/payment-acknowledgements/p1/corrections` &&
        call.method === "POST"
      )
        return json(correction("PROPOSED", 1), 201);
      if (path.startsWith(`${BASE}/acknowledgement-corrections/k1/`))
        return (revision++, json(correction("ACKNOWLEDGED", revision)));
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.acknowledgementCorrections!(C, null, "p1")).toMatchObject(
      [
        {
          id: "k1",
          state: "proposed",
          amount: "10.00",
          reason: "Overpaid",
          paymentId: "p1",
        },
      ],
    );
    await repo.proposeAcknowledgementCorrection!(C, null, "p1", {
      amount: "10",
      reason: " Overpaid ",
      actionKey: KEY,
    });
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/payment-acknowledgements/p1/corrections`,
      ),
    ).toMatchObject([
      { key: KEY, body: { id: KEY, amount: "10", reason: "Overpaid" } },
    ]);
    await repo.decideAcknowledgementCorrection!(C, null, "p1", "k1", "decline");
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/acknowledgement-corrections/k1/decision`,
      )[0],
    ).toMatchObject({ ifMatch: '"5"', body: { decision: "DECLINE" } });
    await repo.decideAcknowledgementCorrection!(
      C,
      null,
      "p1",
      "k1",
      "acknowledge",
    );
    expect(
      only(
        fake.calls,
        "POST",
        `${BASE}/acknowledgement-corrections/k1/decision`,
      )[1]!.body,
    ).toEqual({ decision: "ACKNOWLEDGE" });
    await repo.cancelAcknowledgementCorrection!(C, null, "p1", "k1");
    expect(
      only(fake.calls, "POST", `${BASE}/acknowledgement-corrections/k1/cancel`),
    ).toMatchObject([{ body: {} }]);
    await expect(
      repo.proposeAcknowledgementCorrection!(C, null, "p1", {
        amount: "10",
        reason: "   ",
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ message: "reason-required" });
    await expect(
      repo.decideAcknowledgementCorrection!(
        C,
        null,
        "p1",
        "missing",
        "decline",
      ),
    ).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("P06-B · CO-3 payment runs", () => {
  it("reads eligible items and runs, creates (idempotent), reads, confirms (reference) and cancels", async () => {
    let state = "OPEN";
    let revision = 1;
    const fake = api((call, path) => {
      if (path === `${BASE}/finance/payment-runs/eligible`)
        return json({
          items: [
            {
              reimbursementId: "r1",
              beneficiary: person("m3", "Omid"),
              amount: "50.25",
              currency: "IRR",
            },
          ],
        });
      if (path === `${BASE}/finance/payment-runs` && call.method === "GET")
        return page([run("OPEN")]);
      if (path === `${BASE}/finance/payment-runs` && call.method === "POST")
        return json(run("OPEN"), 201);
      if (path === `${BASE}/finance/payment-runs/run1` && call.method === "GET")
        return json(run(state, revision, { confirm: false, cancel: true }));
      if (path.startsWith(`${BASE}/finance/payment-runs/run1/`))
        return (
          (state = path.endsWith("confirm") ? "CONFIRMED" : "CANCELED"),
          revision++,
          json(run(state, revision))
        );
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.eligiblePaymentItems!(C, null)).toEqual([
      {
        reimbursementId: "r1",
        beneficiaryName: "Omid",
        amount: "50.25",
        currency: "IRR",
      },
    ]);
    expect(await repo.listPaymentRuns!(C, null)).toMatchObject([
      {
        id: "run1",
        state: "open",
        total: "50.25",
        can: { confirm: true, cancel: true },
      },
    ]);
    await repo.createPaymentRun!(C, null, {
      label: "  December ",
      reimbursementIds: ["r1", "r1"],
      actionKey: KEY,
    });
    expect(
      only(fake.calls, "POST", `${BASE}/finance/payment-runs`),
    ).toMatchObject([
      {
        key: KEY,
        body: { id: KEY, label: "December", reimbursementIds: ["r1"] },
      },
    ]);
    expect(await repo.paymentRunRecord!(C, null, "run1")).toMatchObject({
      label: "December",
      can: { confirm: false },
    });
    expect(
      await repo.confirmPaymentRun!(C, null, "run1", " BATCH-9 "),
    ).toMatchObject({ state: "confirmed", reference: "BATCH-9" });
    expect(
      only(fake.calls, "POST", `${BASE}/finance/payment-runs/run1/confirm`),
    ).toMatchObject([{ ifMatch: '"1"', body: { reference: "BATCH-9" } }]);
    state = "OPEN";
    await repo.cancelPaymentRun!(C, null, "run1");
    expect(
      only(fake.calls, "POST", `${BASE}/finance/payment-runs/run1/cancel`),
    ).toMatchObject([{ body: {} }]);
  });

  it("a run needs a label and an item; a confirm needs a reference — none of them is sent without; a read the caller may not make is empty", async () => {
    const fake = api((_call, path) =>
      path.includes("/finance/payment-runs") ? err(403) : null,
    );
    const repo = createApiCompanyRepository(fake.client);
    expect(await repo.listPaymentRuns!(C, null)).toEqual([]);
    expect(await repo.eligiblePaymentItems!(C, null)).toEqual([]);
    const before = writes(fake.calls).length;
    await expect(
      repo.createPaymentRun!(C, null, {
        label: " ",
        reimbursementIds: ["r1"],
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ message: "label-required" });
    await expect(
      repo.createPaymentRun!(C, null, {
        label: "Dec",
        reimbursementIds: [],
        actionKey: KEY,
      }),
    ).rejects.toMatchObject({ message: "items-required" });
    await expect(
      repo.confirmPaymentRun!(C, null, "run1", "  "),
    ).rejects.toMatchObject({ message: "reference-required" });
    expect(writes(fake.calls).length).toBe(before);
  });

  it("the creator confirming their own run is refused by the server (403); a closed run (409) is a conflict and is not replayed", async () => {
    const own = api((call, path) => {
      if (path === `${BASE}/finance/payment-runs/run1` && call.method === "GET")
        return json(run("OPEN", 1, { confirm: false, cancel: true }));
      if (path.endsWith("/confirm")) return err(403);
      return null;
    });
    await expect(
      createApiCompanyRepository(own.client).confirmPaymentRun!(
        C,
        null,
        "run1",
        "REF",
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    const closed = api((call, path) => {
      if (path === `${BASE}/finance/payment-runs/run1` && call.method === "GET")
        return json(run("CONFIRMED", 2));
      if (path.endsWith("/cancel")) return conflict();
      return null;
    });
    await expect(
      createApiCompanyRepository(closed.client).cancelPaymentRun!(
        C,
        null,
        "run1",
      ),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(
      only(closed.calls, "POST", `${BASE}/finance/payment-runs/run1/cancel`),
    ).toHaveLength(1);
  });
});
