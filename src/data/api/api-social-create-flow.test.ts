import { describe, expect, it } from "vitest";
import { createApiSocial } from "./api-social-repository";
import { err, fakeApi, json } from "./test-support";

/*
 * P07 SEC-1 / SOC-4 / SOC-5: Social group and activity creation (summary vs
 * description, optional ledger currency, BE-18 lock), group settings PATCH,
 * and the five ownership-handover operations.
 */

const ME = "11111111-1111-4111-8111-111111111111";
const at = "2026-11-10T10:00:00.000Z";
const user = { id: ME, name: "Mehran R." };
const group = { id: "g1", name: "Hikers", description: "Private text", publicSummary: null, discoverable: false, ledgerCurrency: null as string | null, ledgerLocked: false, spaceId: "s1", scopeId: "sc1", revision: 4, state: "ACTIVE", createdAt: at, updatedAt: at };
const access = { accessId: "m1", actorId: "a-me", role: "OWNER", state: "ACTIVE", generation: 1, revision: 2, groupState: "ACTIVE", capabilities: ["task.read", "settings.manage", "membership.member", "membership.admin", "membership.leave", "custody.handover"] };
const membership = (id: string, actorId: string, role: string) => ({ id, spaceId: "s1", scopeId: "sc1", actorId, memberRole: role === "OWNER" ? null : role, role, state: "ACTIVE", generation: 1, revision: 2, displayName: actorId });
const handover = { id: "ho1", spaceId: "s1", scopeId: "sc1", fromAccessId: "m1", toAccessId: "m2", state: "PENDING", revision: 3, expiresAt: at, expectedCustodyRevision: 1, acceptedAt: null };

function setup(state: { group: typeof group; patchError?: Response } = { group }) {
  const fake = fakeApi((call, parts) => {
    const path = parts.join("/");
    if (path === "retention-policies") return json({ items: [{ version: "rp-7", applicableContexts: ["SOCIAL_GROUP"] }] });
    if (path === "social-groups" && call.method === "POST") return json({ ...state.group, id: call.body.id, name: call.body.name, ledgerCurrency: call.body.ledgerCurrency ?? null }, 201);
    if (path === "social-groups/g1" && call.method === "GET") return json(state.group);
    if (path === "social-groups/g1" && call.method === "PATCH") return state.patchError ?? json({ ...state.group, ...call.body, revision: 5 });
    if (path === "social-groups/g1/access/me") return json(access);
    if (path === "social-groups/g1/memberships" && call.method === "GET") return json({ items: [membership("m1", "a-me", "OWNER"), membership("m2", "a-ben", "MEMBER")], nextCursor: null });
    if (path === "social-groups/g1/join-requests") return json({ items: [], nextCursor: null });
    if (path === "social-groups/g1/handovers") return json(handover, 201);
    if (path === "social-groups/g1/handovers/ho1") return json(handover);
    if (path === "social-groups/g1/handovers/ho1/accept" || path === "social-groups/g1/handovers/ho1/decline" || path === "social-groups/g1/handovers/ho1/revoke") return json({ ...handover, state: "DONE", revision: 4 }, 201);
    if (path === "social-activities" && call.method === "POST")
      return json({ id: call.body.id, groupId: call.body.groupId ?? null, template: call.body.template, title: call.body.title, timezone: call.body.timezone, startsAt: call.body.startsAt, endsAt: call.body.endsAt, state: "PLANNED", revision: 1, ledgerCurrency: call.body.ledgerCurrency ?? null, ledgerLocked: false, me: null, manage: true, createdAt: at, updatedAt: at }, 201);
    return err(404);
  });
  return { ...fake, repo: createApiSocial(fake.client, user) };
}

const base = { name: "  Climbers ", description: " Rocks ", publicSummary: "", topic: "other" as const, currency: "irr" as const, visibility: "private" as const, inviteIds: [], clientOpId: "op" };
const groupPost = (t: ReturnType<typeof setup>) => t.calls.find((c) => c.method === "POST" && c.path === "/social-groups")!.body;

describe("SEC-1 group create", () => {
  it("never copies the private description into publicSummary; sends it only when typed and discoverable", async () => {
    const a = setup();
    await a.repo.groups.create({ ...base, visibility: "discoverable" });
    expect(groupPost(a)).toMatchObject({ discoverable: true, description: "Rocks" });
    expect(groupPost(a)).not.toHaveProperty("publicSummary");
    expect(groupPost(a)).not.toHaveProperty("ledgerCurrency");

    const b = setup();
    await b.repo.groups.create({ ...base, visibility: "discoverable", publicSummary: " Weekend hikes " });
    expect(groupPost(b)).toMatchObject({ publicSummary: "Weekend hikes", description: "Rocks" });

    const c = setup();
    await c.repo.groups.create({ ...base, visibility: "private", publicSummary: "ignored" });
    expect(groupPost(c)).not.toHaveProperty("publicSummary");
  });

  it("sends the optional ledger currency only when chosen", async () => {
    const t = setup();
    await t.repo.groups.create({ ...base, ledgerCurrency: "EUR" });
    expect(groupPost(t)).toMatchObject({ ledgerCurrency: "EUR" });
    const u = setup();
    await u.repo.groups.create({ ...base, ledgerCurrency: "" });
    expect(groupPost(u)).not.toHaveProperty("ledgerCurrency");
  });

  it("an unset ledger maps to the unset marker (null), never Rial; a chosen one maps exactly", async () => {
    const unset = await setup().repo.groups.access("g1");
    expect(unset.kind === "member" && unset.group.currency).toBeNull();
    const irr = await setup({ group: { ...group, ledgerCurrency: "IRR" } }).repo.groups.access("g1");
    expect(irr.kind === "member" && irr.group.currency).toBe("irr");
    const eur = await setup({ group: { ...group, ledgerCurrency: "EUR" } }).repo.groups.access("g1");
    expect(eur.kind === "member" && eur.group.currency).toBe("eur");
  });

  it("settings: patches the summary and ledger currency; reads ledgerCurrency / locked; keeps the 409 reason", async () => {
    const t = setup({ group: { ...group, ledgerCurrency: "IRR", ledgerLocked: false } });
    const open = await t.repo.groups.access("g1");
    expect(open.kind === "member" && open.group).toMatchObject({ ledgerCurrency: "IRR", currencyLocked: false });
    await t.repo.groups.updateSettings("g1", { publicSummary: " Only this ", ledgerCurrency: "EUR" });
    expect(t.calls.at(-1)).toMatchObject({ method: "PATCH", path: "/social-groups/g1", ifMatch: '"4"', body: { publicSummary: "Only this", ledgerCurrency: "EUR" } });

    const locked = setup({ group: { ...group, ledgerCurrency: "IRR", ledgerLocked: true }, patchError: err(409, "LEDGER_CURRENCY_LOCKED") });
    const l = await locked.repo.groups.access("g1");
    expect(l.kind === "member" && l.group.currencyLocked).toBe(true);
    await expect(locked.repo.groups.updateSettings("g1", { ledgerCurrency: "EUR" })).rejects.toMatchObject({ code: "conflict", reason: "LEDGER_CURRENCY_LOCKED" });
  });
});

describe("SOC-4 activity create", () => {
  const input = { title: "Hike", template: "gathering" as const, groupId: null, startDay: "2999-11-20", endDay: "2999-11-20", startTime: null, place: "", capacity: null, recurringWeekly: false, currency: "irr" as const, guestIds: [], withPoll: false, clientOpId: "op" };
  const activityPost = (t: ReturnType<typeof setup>) => t.calls.find((c) => c.method === "POST" && c.path === "/social-activities")!.body;

  it("sends ledgerCurrency and description only when chosen / typed (independent activity)", async () => {
    const t = setup();
    await t.repo.activities.create({ ...input, ledgerCurrency: "TRY", description: " Notes " });
    expect(activityPost(t)).toMatchObject({ ledgerCurrency: "TRY", description: "Notes" });
    const u = setup();
    await u.repo.activities.create(input);
    expect(activityPost(u)).not.toHaveProperty("ledgerCurrency");
    expect(activityPost(u)).not.toHaveProperty("description");
  });

  it("a group activity never sends its own ledger currency", async () => {
    const t = setup();
    await t.repo.activities.create({ ...input, groupId: "g1", ledgerCurrency: "TRY" });
    expect(activityPost(t)).not.toHaveProperty("ledgerCurrency");
  });

  it("weekly recurrence is refused, never silently dropped", async () => {
    const t = setup();
    await expect(t.repo.activities.create({ ...input, recurringWeekly: true })).rejects.toMatchObject({ code: "unsupported" });
    expect(t.writes()).toEqual([]);
  });
});

describe("SOC-5 group handover (five operations)", () => {
  it("start / get / accept(with password) / decline / revoke hit the contract routes with the handover revision", async () => {
    const t = setup();
    expect(await t.repo.handovers.start("g1", "a-ben")).toEqual({ handoverId: "ho1", href: "/social/groups/g1?handover=ho1" });
    expect(t.calls.at(-1)).toMatchObject({ method: "POST", path: "/social-groups/g1/handovers", body: { successorAccessId: "m2" }, key: expect.any(String) });
    expect(await t.repo.handovers.get("g1", "ho1")).toMatchObject({ id: "ho1", state: "pending", fromMe: true, toMe: false });
    await t.repo.handovers.respond("g1", "ho1", "accept", "pw-1");
    expect(t.calls.at(-1)).toMatchObject({ method: "POST", path: "/social-groups/g1/handovers/ho1/accept", ifMatch: '"3"', body: { password: "pw-1" } });
    await t.repo.handovers.respond("g1", "ho1", "decline");
    expect(t.calls.at(-1)).toMatchObject({ path: "/social-groups/g1/handovers/ho1/decline", ifMatch: '"3"' });
    await t.repo.handovers.respond("g1", "ho1", "revoke");
    expect(t.calls.at(-1)).toMatchObject({ path: "/social-groups/g1/handovers/ho1/revoke", ifMatch: '"3"' });
  });
});
