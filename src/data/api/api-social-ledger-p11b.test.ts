import { describe, expect, it } from "vitest";
import { isUnsupported } from "@/features/social/social-ui";
import { participantIneligible } from "@/features/social/expenses/ledger-currency";
import { SocialError } from "../social-repositories";
import { createApiSocial } from "./api-social-repository";
import { err, fakeApi, json } from "./test-support";

/*
 * P11B contract fakes: a plain member (no aggregate balance permission) learns only whom they owe from
 * the own-balance read (`payees`), can record exactly that amount, never sees another person's balance, and
 * a transient 503 on the settlement POST stays a plain (retryable) server error, never an "unsupported" refusal.
 */

const ME = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const CARL = "33333333-3333-4333-8333-333333333333";
const at = "2026-11-10T10:00:00.000Z";
const mineRow = { userId: ME, actorId: null, displayName: null, currency: "EUR", paidMinor: "0", shareMinor: "850", settledOutMinor: "0", settledInMinor: "0", netMinor: "-850", owedMinor: "850", receivableMinor: "0" };

function setup(opts: { fail503?: boolean; emptyPayees?: boolean; plain?: boolean } = {}) {
  const fake = fakeApi((call, parts) => {
    const p = parts.join("/");
    if (p === "social-activities/a1" && call.method === "GET") return json({ id: "a1", groupId: null, title: "Trip", revision: 1, manage: opts.plain === false, ledgerCurrency: "EUR", ledgerLocked: true });
    if (p === "social-groups/g1" && call.method === "GET") return json({ id: "g1", name: "Home", revision: 2, ledgerCurrency: "EUR", ledgerLocked: true });
    if (p === "social-groups/g1/access/me") return json({ state: "ACTIVE", capabilities: [] });
    if (p === "social-groups" && call.method === "GET") return json({ items: [{ id: "g1", name: "Home", revision: 2 }], nextCursor: null });
    if (p === "social-activities/a1/balances/me")
      return json({ items: [mineRow], payees: opts.emptyPayees ? [] : [{ payeeActorId: null, payeeUserId: ANA, displayName: "Ana", currency: "EUR", amountMinor: "400" }, { payeeActorId: null, payeeUserId: CARL, displayName: "Carl", currency: "EUR", amountMinor: "850" }] });
    if (p === "social-groups/g1/balances/me") return json({ items: [mineRow], payees: [{ payeeActorId: "ac-ana", payeeUserId: null, displayName: "Ana", currency: "EUR", amountMinor: "400" }] });
    if (p.endsWith("/balances")) return err(403, "BALANCE_PERMISSION_REQUIRED");
    if (p.endsWith("/expenses")) return json({ items: [], nextCursor: null });
    if (p === "social-activities/a1/settlements" && call.method === "POST") return opts.fail503 ? err(503, "SERVICE_UNAVAILABLE") : json({ id: "s1", groupId: null, activityId: "a1", payerUserId: ME, payerActorId: null, payeeUserId: ANA, payeeActorId: null, currency: "EUR", scale: 2, amountMinor: "400", note: null, state: "RECORDED", disputeNote: null, revision: 1, createdAt: at, decidedAt: null }, 201);
    if (p === "social-groups/g1/settlements" && call.method === "POST") return json({ id: "s2", groupId: "g1", activityId: null, payerUserId: ME, payerActorId: "ac-me", payeeUserId: null, payeeActorId: "ac-ana", currency: "EUR", scale: 2, amountMinor: "400", note: null, state: "RECORDED", disputeNote: null, revision: 1, createdAt: at, decidedAt: null }, 201);
    return err(404);
  });
  return { ...fake, repo: createApiSocial(fake.client, { id: ME, name: "Mehran R." }) };
}

describe("P11B member settlement discovery", () => {
  it("activity: a plain member gets the payees they owe, amounts exact, no everyone view", async () => {
    const { repo, calls } = setup();
    const b = await repo.balances.forScope({ kind: "activity", id: "a1" });
    expect(b.everyone).toBeNull();
    expect(b.payees!.map((p) => [p.person.name, p.person.id, p.amount])).toEqual([["Ana", ANA, 400], ["Carl", CARL, 850]]);
    expect(b.transfers).toEqual([{ fromId: "me", toId: ANA, amount: 400 }, { fromId: "me", toId: CARL, amount: 850 }]);
    expect(b.members.map((m) => m.id)).toEqual(["me", ANA, CARL]);
    expect(calls.some((c) => c.path.endsWith("/balances"))).toBe(false); // the aggregate read is never asked of a non-manager
    // exact amount to a listed payee is a valid settlement body
    await repo.settlements.record({ scope: { kind: "activity", id: "a1" }, fromId: "me", toId: ANA, amount: 400, note: "", clientOpId: "m1" });
    expect(calls.find((c) => c.method === "POST" && c.path === "/social-activities/a1/settlements")!.body).toMatchObject({ payeeUserId: ANA, amountMinor: "400", currency: "EUR" });
  });

  it("group: payees are Group actor ids and are sent as payeeActorId", async () => {
    const { repo, calls } = setup();
    const b = await repo.balances.forScope({ kind: "group", id: "g1" });
    expect(b.everyone).toBeNull();
    expect(b.payees!.map((p) => [p.person.name, p.person.id, p.amount])).toEqual([["Ana", "ac-ana", 400]]);
    await repo.settlements.record({ scope: { kind: "group", id: "g1" }, fromId: "me", toId: "ac-ana", amount: 400, note: "", clientOpId: "m2" });
    expect(calls.find((c) => c.method === "POST" && c.path === "/social-groups/g1/settlements")!.body).toMatchObject({ payeeActorId: "ac-ana", amountMinor: "400" });
  });

  it("an empty payee list (nothing owed) yields no transfers and no payees", async () => {
    const b = await setup({ emptyPayees: true }).repo.balances.forScope({ kind: "activity", id: "a1" });
    expect(b.payees).toEqual([]);
    expect(b.transfers).toEqual([]);
  });
});

describe("P11B settlement POST failures", () => {
  it("a 503 stays a retryable server error, not an unsupported refusal", async () => {
    const { repo } = setup({ fail503: true });
    const error = await repo.settlements.record({ scope: { kind: "activity", id: "a1" }, fromId: "me", toId: ANA, amount: 400, note: "", clientOpId: "m3" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "ApiHttpError", status: 503 });
    expect(isUnsupported(error)).toBe(false);
    expect(error instanceof SocialError).toBe(false);
  });
  it("recognises PARTICIPANT_INELIGIBLE", () => {
    expect(participantIneligible(new SocialError("invalid", "invalid", "PARTICIPANT_INELIGIBLE"))).toBe(true);
    expect(participantIneligible({ details: [{ code: "PARTICIPANT_INELIGIBLE" }] })).toBe(true);
    expect(participantIneligible(new SocialError("invalid"))).toBe(false);
  });
});
