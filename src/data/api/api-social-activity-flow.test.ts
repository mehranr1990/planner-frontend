import { describe, expect, it } from "vitest";
import { createApiSocial } from "./api-social-repository";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/*
 * P07 contract fakes: activity edit / lifecycle / leave / participants / items
 * (delete + restore) / free-busy consent, circle delete, and re-block with the
 * existing record's revision. Not live evidence.
 */

const ME = "11111111-1111-4111-8111-111111111111";
const ANA = "22222222-2222-4222-8222-222222222222";
const at = "2026-11-10T10:00:00.000Z";
const me = { participantId: "p-me", role: "ORGANIZER", state: "ACTIVE", rsvp: "GOING", seat: "HELD", guest: false, offerExpiresAt: null, reminderMinutes: null, generation: 1, revision: 2 };
const activity = {
  id: "a1",
  groupId: null,
  template: "TRAVEL",
  title: "Dizin trip",
  timezone: "Asia/Tehran",
  startsAt: "2999-11-20T05:30:00.000Z",
  endsAt: "2999-11-21T20:29:00.000Z",
  state: "PLANNED",
  capacity: 4,
  seatsTaken: 2,
  waitlistCount: 0,
  me,
  description: "Snow",
  location: "Dizin",
  conversationId: null,
  conversationManaged: false,
  successorParticipantId: null,
  orphanedAt: null,
  deletedAt: null,
  recoverUntil: null,
  manage: true,
  revision: 6,
  createdAt: at,
  updatedAt: at,
};
const participant = (id: string, userId: string) => ({ id, userId, displayName: userId === ANA ? "Ana" : "Mehran R.", role: "PARTICIPANT", state: "ACTIVE", rsvp: "GOING", seat: "HELD", guest: false, waitlistedAt: null, offerExpiresAt: null, revision: 3 });
const item = (extra: object = {}) => ({ id: "i1", activityId: "a1", kind: "ITINERARY", title: "Lift", notes: null, location: null, startsAt: "2999-11-20T06:30:00.000Z", endsAt: null, localDate: null, dayIndex: null, position: 0, done: false, assigneeParticipantId: null, createdByParticipantId: "p-me", revision: 5, createdAt: at, updatedAt: at, ...extra });

type Override = (path: string, method: string, call: FakeCall) => Response | null;

function setup(over: Override = () => null) {
  const fake = fakeApi((call, parts) => {
    const path = parts.join("/");
    const special = over(path, call.method, call);
    if (special) return special;
    if (path === "social-activities/a1" && call.method === "GET") return json(activity);
    if (path === "social-activities/a1" && call.method === "PATCH") return json({ ...activity, revision: 7 }, 200);
    if (path === "social-activities/a1/lifecycle/cancel") return json({ ...activity, state: "CANCELED", revision: 7 }, 201);
    if (path === "social-activities/a1/leave") return json({ ...activity, me: { ...me, state: "LEFT" } }, 201);
    if (path === "social-activities/a1/participants") return json({ items: [{ ...participant("p-me", ME), role: "ORGANIZER" }, participant("p-ana", ANA)], nextCursor: null });
    if (path === "social-activities/a1/participants/p-ana/remove") return json(participant("p-ana", ANA), 201);
    if (path === "social-activities/a1/participants/p-ana/role") return json(participant("p-ana", ANA), 200);
    if (path === "social-activities/a1/items" && call.method === "GET") return json({ items: [item()], nextCursor: null });
    if (path === "social-activities/a1/items/i1" && call.method === "PATCH") return json(item({ revision: 6 }), 200);
    if (path === "social-activities/a1/items/i1" && call.method === "DELETE") return json(item({ revision: 6 }), 200);
    if (path === "social-activities/a1/items/i1/restore") return json(item({ revision: 7 }), 201);
    if (path === "social-activities/a1/free-busy" && call.method === "GET") return json({ items: [{ participantId: "p-ana", intervals: [{ start: "2999-11-20T05:30:00.000Z", end: "2999-11-20T08:30:00.000Z" }] }] });
    if (path === "social-activities/a1/free-busy") return json({}, call.method === "PUT" ? 200 : 204);
    if (path === "social/circles" && call.method === "GET") return json({ items: [{ id: "k1", name: "Close", revision: 7, createdAt: at, updatedAt: at }], nextCursor: null });
    if (path === "social/circles/k1" && call.method === "DELETE") return json({}, 204);
    return err(404);
  });
  return { ...fake, repo: createApiSocial(fake.client, { id: ME, name: "Mehran R." }) };
}

describe("P07 — activity admin (SOC-1)", () => {
  it("edit PATCHes only the changed fields with the current revision", async () => {
    const { repo, calls } = setup();
    await repo.activityAdmin.edit("a1", { place: "Tehran", capacity: 6, endDay: "2999-11-22" });
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch).toMatchObject({ path: "/social-activities/a1", ifMatch: '"6"', key: expect.any(String) });
    expect(Object.keys(patch.body).sort()).toEqual(["capacity", "endsAt", "location"]);
    expect(patch.body).toMatchObject({ location: "Tehran", capacity: 6 });
  });

  it("a stale edit is a conflict and the next attempt reads the current revision", async () => {
    let conflict = true;
    let served = 6;
    const { repo, calls } = setup((path, method) => {
      if (path === "social-activities/a1" && method === "PATCH" && conflict) {
        conflict = false;
        served = 9;
        return err(409, "REVISION_CONFLICT");
      }
      if (path === "social-activities/a1" && method === "GET") return json({ ...activity, revision: served });
      return null;
    });
    await expect(repo.activityAdmin.edit("a1", { place: "X" })).rejects.toMatchObject({ code: "conflict" });
    await repo.activityAdmin.edit("a1", { place: "X" });
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.ifMatch)).toEqual(['"6"', '"9"']);
  });

  it("cancel sends an empty body: no reason field", async () => {
    const { repo, calls } = setup();
    await repo.activities.cancel("a1", "weather");
    expect(calls.at(-1)).toMatchObject({ path: "/social-activities/a1/lifecycle/cancel", ifMatch: '"6"', body: {} });
  });

  it("leave is a plain POST; the last-organiser refusal keeps the server reason", async () => {
    const { repo, calls } = setup();
    await repo.activityAdmin.leave("a1");
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/social-activities/a1/leave", key: expect.any(String), body: {} });
    const refused = setup((path) => (path === "social-activities/a1/leave" ? err(409, "LAST_ORGANIZER") : null));
    await expect(refused.repo.activityAdmin.leave("a1")).rejects.toMatchObject({ code: "conflict", reason: "LAST_ORGANIZER" });
  });

  it("remove participant and role change use the participant's revision", async () => {
    const { repo, calls } = setup();
    await repo.activityAdmin.removeParticipant("a1", ANA);
    expect(calls.at(-1)).toMatchObject({ path: "/social-activities/a1/participants/p-ana/remove", ifMatch: '"3"' });
    await repo.activityAdmin.setOrganiser("a1", ANA, true);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", path: "/social-activities/a1/participants/p-ana/role", ifMatch: '"3"', body: { role: "ORGANIZER" } });
  });

  it("items: edit, delete, then Undo restores with the deleted revision", async () => {
    const { repo, calls } = setup();
    await repo.activityAdmin.editItem!("a1", "i1", { title: " Lift 2 ", time: "10:00" });
    expect(calls.find((c) => c.method === "PATCH" && c.path.endsWith("/i1"))).toMatchObject({ ifMatch: '"5"', body: { title: "Lift 2", startsAt: "2999-11-20T06:30:00.000Z" } });
    await repo.activityAdmin.deleteItem("a1", "i1");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", ifMatch: '"5"' });
    await repo.activityAdmin.restoreItem!("a1", "i1");
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/social-activities/a1/items/i1/restore", ifMatch: '"6"', key: expect.any(String) });
    await expect(repo.activityAdmin.restoreItem!("a1", "i1")).rejects.toMatchObject({ code: "not-found" });
  });

  it("a retried delete after a server failure replays the same Idempotency-Key", async () => {
    let fail = true;
    const { repo, calls } = setup((path, method) => {
      if (path === "social-activities/a1/items/i1" && method === "DELETE" && fail) {
        fail = false;
        return err(503);
      }
      return null;
    });
    await expect(repo.activityAdmin.deleteItem("a1", "i1")).rejects.toBeDefined();
    await repo.activityAdmin.deleteItem("a1", "i1");
    const keys = calls.filter((c) => c.method === "DELETE").map((c) => c.key);
    expect(keys[0]).toBe(keys[1]);
  });
});

describe("P07 — free/busy consent", () => {
  it("share is PUT, stop is DELETE; ask-to-share is refused; others show busy/free only", async () => {
    const { repo, calls } = setup();
    await repo.freeBusy.share("a1", true);
    expect(calls.at(-1)).toMatchObject({ method: "PUT", path: "/social-activities/a1/free-busy", key: expect.any(String) });
    await repo.freeBusy.share("a1", false);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/social-activities/a1/free-busy", key: expect.any(String) });
    await expect(repo.freeBusy.request("a1", ANA)).rejects.toMatchObject({ code: "unsupported" });
    const view = await repo.freeBusy.range("a1");
    const ana = view.rows.find((r) => r.person.name === "Ana")!;
    expect(ana.consent).toBe("shared");
    expect(new Set(ana.days.flatMap((d) => d.slots))).toEqual(new Set(["busy", "free"]));
    expect(view.rows.find((r) => r.person.id === "me")!.consent).toBe("none");
  });
});

describe("P07 — circle delete (SOC-3)", () => {
  it("DELETE sends the circle's revision and Idempotency-Key", async () => {
    const { repo, calls } = setup();
    await repo.circles.list();
    await repo.circles.remove("k1");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/social/circles/k1", ifMatch: '"7"', key: expect.any(String) });
  });
});

describe("P07 — re-block uses the server's listed revision (SEC-4)", () => {
  type Row = { id: string | null; conversationId: null; targetUserId: string | null; active: boolean; revision: number };
  /** A tiny stateful block store: the row's revision is the next If-Match; no row = revision 1. */
  function blockServer(initial: Row[] = [], pageSize = 100) {
    const rows = [...initial];
    const handler: Override = (path, method, call) => {
      if (path === "social/blocks" && method === "GET") {
        const after = Number(call.query.after ?? 0) || 0;
        const items = rows.slice(after, after + pageSize);
        const more = after + pageSize < rows.length;
        return json({ items, nextCursor: more ? String(after + pageSize) : null, hasMore: more });
      }
      if (path === "social/blocks" && method === "POST") {
        const target = String((call.body as { targetUserId: string }).targetUserId);
        const row = rows.find((r) => r.targetUserId === target);
        if (call.ifMatch !== `"${row?.revision ?? 1}"`) return err(409, "REVISION_CONFLICT");
        if (row) {
          row.active = true;
          row.revision += 1;
          return json(row, 201);
        }
        const made: Row = { id: "b9", conversationId: null, targetUserId: target, active: true, revision: 2 };
        rows.push(made);
        return json(made, 201);
      }
      const un = path.match(/^social\/blocks\/([^/]+)\/unblock$/);
      if (un) {
        const row = rows.find((r) => r.id === un[1])!;
        row.active = false;
        row.revision += 1;
        return json(row, 201);
      }
      return null;
    };
    return { rows, handler };
  }
  const blockPosts = (calls: { method: string; path: string; ifMatch: string | null }[]) => calls.filter((c) => c.method === "POST" && c.path === "/social/blocks").map((c) => c.ifMatch);
  const blockTrace = (calls: { method: string; path: string; ifMatch: string | null }[]) => calls.filter((c) => c.path === "/social/blocks").map((c) => `${c.method} ${c.ifMatch ?? ""}`.trim());

  it("block, unblock, re-block for three cycles sends the revision the server holds", async () => {
    const server = blockServer();
    const { repo, calls } = setup(server.handler);
    for (let i = 0; i < 3; i += 1) {
      await repo.connections.block(ANA);
      await repo.blocks.unblock("b9");
    }
    await repo.connections.block(ANA);
    // First block reads the list (no row) and uses "1"; later cycles use the cached response revision.
    expect(blockPosts(calls)).toEqual(['"1"', '"3"', '"5"', '"7"']);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
  });

  it("a never-blocked person uses If-Match 1 even when other people are blocked", async () => {
    const server = blockServer([{ id: "b1", conversationId: null, targetUserId: ME, active: true, revision: 3 }]);
    const { repo, calls } = setup(server.handler);
    await repo.connections.block(ANA);
    expect(blockPosts(calls)).toEqual(['"1"']);
  });

  it("after a reload (fresh adapter) the listed unblocked row's revision is used", async () => {
    const server = blockServer([{ id: "b9", conversationId: null, targetUserId: ANA, active: false, revision: 4 }]);
    const { repo, calls } = setup(server.handler);
    await repo.connections.block(ANA);
    expect(blockTrace(calls)).toEqual(["GET", 'POST "4"']);
    expect(server.rows[0]).toMatchObject({ active: true, revision: 5 });
  });

  it("a stale cached revision (409) triggers exactly one fresh read and one retry with the listed revision", async () => {
    const server = blockServer();
    const { repo, calls } = setup(server.handler);
    await repo.connections.block(ANA);
    await repo.blocks.unblock("b9");
    server.rows[0].revision = 9; // another session changed the record
    await repo.connections.block(ANA);
    expect(blockTrace(calls)).toEqual(["GET", 'POST "1"', 'POST "3"', "GET", 'POST "9"']);
  });

  it("a conflict that survives the single retry is surfaced, not looped", async () => {
    const { repo, calls } = setup((path, method) => {
      if (path === "social/blocks" && method === "GET") return json({ items: [{ id: "b9", conversationId: null, targetUserId: ANA, active: false, revision: 4 }], nextCursor: null, hasMore: false });
      if (path === "social/blocks" && method === "POST") return err(409, "REVISION_CONFLICT");
      return null;
    });
    await expect(repo.connections.block(ANA)).rejects.toMatchObject({ code: "conflict" });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(2);
  });

  it("finds the person's row on a later page of the list", async () => {
    const filler: Row[] = Array.from({ length: 3 }, (_, i) => ({ id: `f${i}`, conversationId: null, targetUserId: `00000000-0000-4000-8000-00000000000${i}`, active: true, revision: 2 }));
    const server = blockServer([...filler, { id: "b9", conversationId: null, targetUserId: ANA, active: false, revision: 6 }], 2);
    const { repo, calls } = setup(server.handler);
    await repo.connections.block(ANA);
    expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThan(1);
    expect(blockPosts(calls)).toEqual(['"6"']);
  });

  it("a non-conflict refusal is surfaced as is (no retry)", async () => {
    const { repo, calls } = setup((path, method) => {
      if (path === "social/blocks" && method === "GET") return json({ items: [], nextCursor: null, hasMore: false });
      return path === "social/blocks" && method === "POST" ? err(403) : null;
    });
    await expect(repo.connections.block(ANA)).rejects.toMatchObject({ code: "forbidden" });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});

describe("checklist authors (Backend: manager, or the ACTIVE author of a checklist item, edits and removes it)", () => {
  const mineItem = item({ id: "c1", kind: "CHECKLIST", title: "Ropes", createdByParticipantId: "p-me" });
  const theirs = item({ id: "c2", kind: "CHECKLIST", title: "Snacks", createdByParticipantId: "p-ana" });
  const asParticipant = (state: string, manage = false) => (path: string, method: string) => {
    if (path === "social-activities/a1" && method === "GET") return json({ ...activity, manage, me: { ...me, role: "PARTICIPANT", state } });
    if (path === "social-activities/a1/items" && method === "GET") return json({ items: [mineItem, theirs, item({ id: "i9" })], nextCursor: null });
    return null;
  };

  it("a non-manager author gets edit and delete on their own checklist item only, and no author identity leaks", async () => {
    const { repo } = setup(asParticipant("ACTIVE"));
    const detail = await repo.activities.get("a1");
    const byId = Object.fromEntries(detail.checklist.map((c) => [c.id, c]));
    expect(byId.c1).toMatchObject({ canEdit: true, canDelete: true });
    expect(byId.c2).toMatchObject({ canEdit: false, canDelete: false });
    expect(JSON.stringify(detail.checklist)).not.toContain("p-me");
    expect(JSON.stringify(detail.checklist)).not.toContain("createdBy");
  });

  it("a manager may edit and remove every checklist item; a left or invited author may not", async () => {
    const manager = await setup(asParticipant("ACTIVE", true)).repo.activities.get("a1");
    expect(manager.checklist.every((c) => c.canEdit && c.canDelete)).toBe(true);
    for (const state of ["LEFT", "INVITED"]) {
      const detail = await setup(asParticipant(state)).repo.activities.get("a1");
      expect(detail.checklist.every((c) => !c.canEdit && !c.canDelete)).toBe(true);
    }
  });
});
