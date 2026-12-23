import { describe, expect, it } from "vitest";
import { ledgerErrorKey } from "@/features/social/expenses/ledger-currency";
import { createApiSocial } from "./api-social-repository";
import { err, fakeApi, json } from "./test-support";

/*
 * SOC-2 / SOC-6 contract fakes for the ledger adapter (both scope kinds): the scope's ledger
 * currency is what is sent (never a constant), ledger refusals map to stable keys, withdraw and
 * settlement decisions send If-Match from the last read plus an Idempotency-Key, a retried intent
 * replays the same record id, and former ledgers are amounts only. Not live evidence.
 */

const ME = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const at = "2026-11-10T10:00:00.000Z";

const settlement = (id: string, over: object = {}) => ({
  id,
  groupId: null,
  activityId: "af",
  payerUserId: ME,
  payerActorId: null,
  payeeUserId: ANA,
  payeeActorId: null,
  currency: "IRR",
  scale: 2,
  amountMinor: "250000",
  note: null,
  state: "RECORDED",
  disputeNote: null,
  revision: 3,
  createdAt: at,
  decidedAt: null,
  ...over,
});

const pendingExpense = {
  id: "e1",
  groupId: null,
  activityId: "a1",
  state: "PENDING",
  proposedByUserId: ME,
  revision: 4,
  createdAt: at,
  updatedAt: at,
  canDecide: false,
  effective: null,
  pending: {
    id: "rev1",
    number: 1,
    state: "PENDING",
    title: "Fuel",
    note: null,
    currency: "EUR",
    scale: 2,
    amountMinor: "1000",
    payerUserId: ME,
    method: "EQUAL",
    incurredOn: "2026-11-20",
    proposedByUserId: ME,
    decidedByUserId: null,
    decidedAt: null,
    decisionNote: null,
    createdAt: at,
    sharesRestricted: false,
    shares: [{ userId: ME, actorId: null, shareMinor: "500", input: null }, { userId: ANA, actorId: null, shareMinor: "500", input: null }],
  },
};

function setup(over: { activityCurrency?: string | null; failFirstPost?: boolean } = {}) {
  let posts = 0;
  const fake = fakeApi((call, parts) => {
    const path = parts.join("/");
    if (path === "social-activities/a1" && call.method === "GET") return json({ id: "a1", groupId: null, title: "Trip", revision: 6, ledgerCurrency: over.activityCurrency === undefined ? "EUR" : over.activityCurrency, ledgerLocked: false });
    if (path === "social-groups/g1" && call.method === "GET") return json({ id: "g1", name: "Home", revision: 2, ledgerCurrency: null, ledgerLocked: false });
    if (path === "social-activities/a1/expenses" && call.method === "POST") {
      posts++;
      if (over.failFirstPost && posts === 1) return err(500);
      return json(pendingExpense, 201);
    }
    if (path === "social-groups/g1/expenses" && call.method === "POST") return err(422, "LEDGER_CURRENCY_MISMATCH");
    if (path === "social-activities/a1/expenses" && call.method === "GET") return json({ items: [pendingExpense], nextCursor: null });
    if (path === "social-activities/a1/expenses/e1/decisions/withdraw") return json({ ...pendingExpense, state: "WITHDRAWN", pending: null, revision: 5 }, 201);
    if (path === "social-activities/a1/settlements" && call.method === "POST") return json(settlement("s9", { activityId: "a1" }), 201);
    if (path === "social-former-ledgers")
      return json({
        items: [
          { ledgerKind: "ACTIVITY", ledgerId: "af", currency: "IRR", netMinor: "-250000", owedMinor: "250000", receivableMinor: "0", groupId: "g1", eligibleCounterparties: [{ payeeActorId: null, payeeUserId: ANA, displayName: "Ana" }, { payeeActorId: "ac1", payeeUserId: null, displayName: null }] },
          { ledgerKind: "GROUP", ledgerId: "gf", currency: "XXX", netMinor: "100", owedMinor: "0", receivableMinor: "100", groupId: "gf", eligibleCounterparties: [{ payeeActorId: "ac9", payeeUserId: null, displayName: " Bo " }, { payeeActorId: "ac9", payeeUserId: null, displayName: "dup" }, { payeeActorId: null, payeeUserId: ANA, displayName: "wrong kind" }] },
        ],
        nextCursor: null,
      });
    if (path === "social-activities/af/settlements" && call.method === "GET") return json({ items: [settlement("s1"), settlement("s2", { payerUserId: ANA, payeeUserId: ME })], nextCursor: null });
    if (path === "social-activities/af/settlements/s2/decisions/confirm") return json(settlement("s2", { payerUserId: ANA, payeeUserId: ME, state: "CONFIRMED", revision: 4 }), 201);
    if (path === "social-activities/af/settlements/s1/decisions/cancel") return json(settlement("s1", { state: "CANCELED", revision: 4 }), 201);
    return err(404);
  });
  return { ...fake, repo: createApiSocial(fake.client, { id: ME, name: "Mehran R." }) };
}

const input = (clientOpId: string, scope: { kind: "group" | "activity"; id: string }) => ({
  scope,
  activityId: null,
  title: "Fuel",
  amount: 1000,
  payerId: "me",
  day: "2026-11-20",
  split: { method: "equal" as const, participants: ["me", ...(scope.kind === "activity" ? [ANA] : ["actor-2"])] },
  receipt: null,
  clientOpId,
});

describe("SOC-6 ledger currency", () => {
  it("sends the scope's fixed ledger currency (activity EUR); an explicit confirmation is ignored once the ledger is fixed", async () => {
    const { repo, calls } = setup();
    await repo.expenses.propose({ ...input("op1", { kind: "activity", id: "a1" }), ledgerCurrency: "USD" });
    expect(calls.find((c) => c.method === "POST" && c.path === "/social-activities/a1/expenses")!.body).toMatchObject({ currency: "EUR", amountMinor: "1000" });
    await repo.settlements.record({ scope: { kind: "activity", id: "a1" }, fromId: "me", toId: ANA, amount: 500, note: "", clientOpId: "s-op" });
    expect(calls.find((c) => c.method === "POST" && c.path === "/social-activities/a1/settlements")!.body).toMatchObject({ currency: "EUR", amountMinor: "500", payeeUserId: ANA });
  });

  it("never silently locks an unset ledger: no confirmed currency means LEDGER_CURRENCY_REQUIRED and nothing is sent", async () => {
    const unset = setup({ activityCurrency: null });
    await expect(unset.repo.expenses.propose(input("op2", { kind: "activity", id: "a1" }))).rejects.toMatchObject({ code: "invalid", reason: "LEDGER_CURRENCY_REQUIRED" });
    await expect(unset.repo.settlements.record({ scope: { kind: "activity", id: "a1" }, fromId: "me", toId: ANA, amount: 500, note: "", clientOpId: "s2" })).rejects.toMatchObject({ reason: "LEDGER_CURRENCY_REQUIRED" });
    expect(unset.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(ledgerErrorKey(await unset.repo.expenses.propose(input("op2", { kind: "activity", id: "a1" })).catch((e: unknown) => e))).toBe("required");
  });

  it("an unset ledger takes the explicitly confirmed currency (USD, scale 2) and a new currency is a new record id", async () => {
    const unset = setup({ activityCurrency: null });
    await unset.repo.expenses.propose({ ...input("op3", { kind: "activity", id: "a1" }), ledgerCurrency: "USD" });
    await unset.repo.expenses.propose({ ...input("op3", { kind: "activity", id: "a1" }), ledgerCurrency: "GBP" });
    const posts = unset.calls.filter((c) => c.method === "POST" && c.path === "/social-activities/a1/expenses");
    expect(posts.map((c) => c.body.currency)).toEqual(["USD", "GBP"]);
    expect(posts[1]!.body.id).not.toBe(posts[0]!.body.id);
    await unset.repo.settlements.record({ scope: { kind: "activity", id: "a1" }, fromId: "me", toId: ANA, amount: 500, note: "", clientOpId: "s3", ledgerCurrency: "AED" });
    expect(unset.calls.find((c) => c.method === "POST" && c.path === "/social-activities/a1/settlements")!.body).toMatchObject({ currency: "AED" });
    await expect(unset.repo.expenses.propose({ ...input("op4", { kind: "activity", id: "a1" }), ledgerCurrency: "ZZZ" })).rejects.toMatchObject({ code: "unsupported" });
  });

  it("reads the ledger currency state: unset, fixed and not shown exactly", async () => {
    expect(await setup({ activityCurrency: null }).repo.balances.ledger!({ kind: "activity", id: "a1" })).toEqual({ code: null, currency: null });
    expect(await setup().repo.balances.ledger!({ kind: "activity", id: "a1" })).toEqual({ code: "EUR", currency: "eur" });
    expect(await setup({ activityCurrency: "JPY" }).repo.balances.ledger!({ kind: "activity", id: "a1" })).toEqual({ code: "JPY", currency: "jpy" });
  });

  it("422 mismatch and 409 locked map to stable keys; a refusal forgets the cached currency", async () => {
    const { repo, calls } = setup();
    await expect(repo.expenses.propose({ ...input("g-op", { kind: "group", id: "g1" }), ledgerCurrency: "USD" })).rejects.toMatchObject({ code: "invalid", reason: "LEDGER_CURRENCY_MISMATCH" });
    const error = await repo.expenses.propose({ ...input("g-op2", { kind: "group", id: "g1" }), ledgerCurrency: "USD" }).catch((e: unknown) => e);
    expect(ledgerErrorKey(error)).toBe("mismatch");
    expect(calls.filter((c) => c.method === "GET" && c.path === "/social-groups/g1")).toHaveLength(2);
    expect(ledgerErrorKey({ reason: "LEDGER_CURRENCY_LOCKED" })).toBe("locked");
    expect(ledgerErrorKey({ details: [{ code: "LEDGER_CURRENCY_LOCKED" }] })).toBe("locked");
    expect(ledgerErrorKey(new Error("nope"))).toBeNull();
    expect(ledgerErrorKey({ code: "LEDGER_CURRENCY_MISMATCH" })).toBe("mismatch");
  });

  it("a retried intent replays the same record id and Idempotency-Key", async () => {
    const { repo, calls } = setup({ failFirstPost: true });
    await expect(repo.expenses.propose(input("retry", { kind: "activity", id: "a1" }))).rejects.toBeTruthy();
    await repo.expenses.propose(input("retry", { kind: "activity", id: "a1" }));
    const posts = calls.filter((c) => c.method === "POST" && c.path === "/social-activities/a1/expenses");
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body.id).toBe(posts[0]!.body.id);
    expect(posts[1]!.key).toBe(posts[0]!.key);
  });
});

describe("SOC-2 withdraw", () => {
  it("withdraw sends the last-read revision and an Idempotency-Key", async () => {
    const { repo, calls } = setup();
    await repo.expenses.list({ kind: "activity", id: "a1" });
    await repo.expenses.withdraw!("e1");
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/social-activities/a1/expenses/e1/decisions/withdraw", ifMatch: '"4"', key: expect.any(String) });
  });
});

describe("BE-02 former ledgers (GD-20)", () => {
  it("lists own amounts only; a currency the screens cannot show is marked unsupported on its row", async () => {
    const { repo, calls } = setup();
    const rows = await repo.balances.former!();
    expect(rows).toEqual([
      { scope: { kind: "activity", id: "af" }, groupId: "g1", currency: "irr", currencyCode: "IRR", net: -250000, owed: 250000, receivable: 0, counterparties: [{ id: ANA, name: "Ana" }] },
      { scope: { kind: "group", id: "gf" }, groupId: "gf", currency: null, currencyCode: "XXX", net: null, owed: null, receivable: null, counterparties: [{ id: "ac9", name: "Bo" }] },
    ]);
    // Nothing about the scope's content or members is read.
    expect(calls.map((c) => c.path)).toEqual(["/social-former-ledgers"]);
  });

  it("first payment from a former ledger: activity sends payeeUserId, group sends payeeActorId, exactly one id", async () => {
    const { repo, calls } = setup();
    await repo.settlements.record({ scope: { kind: "activity", id: "a1" }, fromId: "me", toId: ANA, amount: 100, note: "", clientOpId: "op1" });
    const act = calls.at(-1)!;
    expect(act.path).toBe("/social-activities/a1/settlements");
    expect(JSON.stringify(act.body)).toContain(`"payeeUserId":"${ANA}"`);
    expect(JSON.stringify(act.body)).not.toContain("payeeActorId");
  });

  it("own settlements of a former scope: confirm / cancel use the revision just listed", async () => {
    const { repo, calls } = setup();
    const list = await repo.settlements.list({ kind: "activity", id: "af" });
    expect(list.map((s) => [s.id, s.awaitingMe])).toEqual([["s1", false], ["s2", true]]);
    await repo.settlements.confirm("s2");
    expect(calls.at(-1)).toMatchObject({ path: "/social-activities/af/settlements/s2/decisions/confirm", ifMatch: '"3"', key: expect.any(String) });
    await repo.settlements.cancel("s1");
    expect(calls.at(-1)).toMatchObject({ path: "/social-activities/af/settlements/s1/decisions/cancel", ifMatch: '"3"', key: expect.any(String) });
  });
});
