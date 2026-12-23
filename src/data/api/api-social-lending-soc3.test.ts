import { describe, expect, it } from "vitest";
import { createApiSocial } from "./api-social-repository";
import { err, fakeApi, json } from "./test-support";

/* SOC-3 contract fakes: assets (audience, edit, archive), loan history, Lost & Found create / moderation / matches. Not live evidence. */

const ME = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const at = "2026-11-10T10:00:00.000Z";
const asset = (over: object = {}) => ({ id: "s1", ownerUserId: ME, isOwner: true, audience: "PRIVATE", groupId: null, title: "Tent", description: null, state: "ACTIVE", available: true, revision: 3, createdAt: at, updatedAt: at, ...over });
const post = (over: object = {}) => ({ id: "r1", kind: "LOST", audience: "GROUP", groupId: "g1", reporterUserId: ANA, isReporter: false, title: "Bottle", description: null, occurredOn: null, assetId: null, state: "OPEN", contested: false, openClaimCount: 0, myClaimId: null, revision: 5, createdAt: at, updatedAt: at, closedAt: null, ...over });

function setup() {
  let rev = 3;
  const fake = fakeApi((call, parts) => {
    const path = parts.join("/");
    if (path === "social-groups" && call.method === "GET") return json({ items: [], nextCursor: null });
    if (path === "social-assets" && call.method === "GET")
      return json({ items: [asset({ id: "c1", ownerUserId: ANA, isOwner: false, audience: "CONNECTIONS" }), asset({ id: "c2", state: "ARCHIVED" })], nextCursor: null });
    if (path === "social-assets" && call.method === "POST") return json(asset({ id: call.body.id, audience: call.body.audience, title: call.body.title }), 201);
    if (path === "social-assets/s1" && call.method === "GET") return json(asset({ revision: rev }));
    if (path === "social-assets/s1" && call.method === "PATCH") {
      if (call.ifMatch !== `"${rev}"`) return err(412);
      rev += 1;
      return json(asset({ revision: rev, ...call.body }));
    }
    if (path === "social-assets/s1/actions/archive") return call.ifMatch === `"${rev}"` ? json(asset({ state: "ARCHIVED", revision: rev + 1 }), 201) : err(412);
    if (path === "social-loans/l1/history") return json({ items: [{ id: "h1", claimId: null, actorUserId: ME, action: "loan.requested", fromState: null, toState: "REQUESTED", note: null, occurredAt: at }], truncated: false });
    if (path === "social-loans/l2/history") return err(404);
    if (path === "social-lost-found" && call.method === "POST") return json(post({ id: call.body.id, audience: call.body.audience, groupId: call.body.groupId }), 201);
    if (path === "social-lost-found/r1" && call.method === "GET") return json(post({ revision: 9 }));
    if (path === "social-lost-found/r1/actions/hide" || path === "social-lost-found/r1/actions/unhide") return call.ifMatch === '"9"' ? json(post({ state: "HIDDEN" }), 201) : err(412);
    if (path === "social-lost-found/r1/matches") return json({ items: [post({ id: "m1", kind: "FOUND", title: "Blue bottle" })], nextCursor: null });
    if (path === "social-lost-found/r2/matches") return err(403);
    return err(404);
  });
  return { ...fake, repo: createApiSocial(fake.client, { id: ME, name: "Mehran R." }) };
}

describe("SOC-3 assets", () => {
  it("lists connection things with their audience and drops archived ones", async () => {
    const { repo, calls } = setup();
    const rows = await repo.lendingServer.connectionThings();
    expect(calls.at(-1)).toMatchObject({ path: "/social-assets", query: expect.objectContaining({ view: "CONNECTIONS" }) });
    expect(rows.map((r) => [r.id, r.audience, r.mine])).toEqual([["c1", "connections", false]]);
  });

  it("creates with an explicit audience and a fresh idempotency key; a group audience needs a group", async () => {
    const { repo, calls } = setup();
    await repo.lendingServer.createThing({ name: " Tent ", description: " ", audience: "connections", groupId: null });
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/social-assets", key: expect.any(String), body: { audience: "CONNECTIONS", groupId: null, title: "Tent", description: null } });
    await expect(repo.lendingServer.createThing({ name: "Tent", description: "", audience: "group", groupId: null })).rejects.toMatchObject({ code: "invalid" });
  });

  it("edits and archives with If-Match read fresh from the server, not from a cache", async () => {
    const { repo, calls } = setup();
    await repo.lendingServer.editThing("s1", { name: "Tent 2", description: "Green" });
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", ifMatch: '"3"', body: { title: "Tent 2", description: "Green" } });
    await repo.lendingServer.setThingAudience("s1", "connections", null);
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", ifMatch: '"4"', body: { audience: "CONNECTIONS", groupId: null } });
    await repo.lendingServer.archiveThing("s1");
    expect(calls.at(-1)).toMatchObject({ path: "/social-assets/s1/actions/archive", ifMatch: '"5"', key: expect.any(String) });
    await expect(repo.lendingServer.editThing("s1", { name: " ", description: "" })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("SOC-3 loan history and Lost & Found", () => {
  it("reads loan history; a refusal is a 'not-found', never an empty list", async () => {
    const { repo } = setup();
    expect((await repo.lendingServer.loanHistory("l1")).map((h) => [h.action, h.by.name])).toEqual([["loan.requested", "Mehran R."]]);
    await expect(repo.lendingServer.loanHistory("l2")).rejects.toMatchObject({ code: "not-found" });
  });

  it("posts to my connections without a group; hide / unhide send the current revision", async () => {
    const { repo, calls } = setup();
    await repo.lendingServer.postConnections("missing", " Bottle ", "");
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/social-lost-found", key: expect.any(String), body: { kind: "LOST", audience: "CONNECTIONS", groupId: null, title: "Bottle", description: null } });
    await repo.lendingServer.postAct("r1", "hide");
    expect(calls.at(-1)).toMatchObject({ path: "/social-lost-found/r1/actions/hide", ifMatch: '"9"' });
    await repo.lendingServer.postAct("r1", "unhide");
    expect(calls.at(-1)).toMatchObject({ path: "/social-lost-found/r1/actions/unhide", ifMatch: '"9"' });
  });

  it("lists possible matches and surfaces a refusal", async () => {
    const { repo } = setup();
    expect((await repo.lendingServer.matches("r1")).map((m) => m.title)).toEqual(["Blue bottle"]);
    await expect(repo.lendingServer.matches("r2")).rejects.toMatchObject({ code: "forbidden" });
  });
});
