import { describe, expect, it } from "vitest";
import { typedAs } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-teams";
import { createApiGuestAccess, recipientReasonOf } from "./api-guest-access";
import { createApiProjectGoals } from "./api-project-goals";
import { createApiServerFigures } from "./api-server-figures";
import { createApiTeamGoals } from "./api-team-work-repositories";
import { err, fakeApi, json } from "./test-support";

/* P03 adapters (FND-3 guest access, FND-6 goals, FND-7 server figures) against in-memory contract fakes. */

const U = "11111111-1111-4111-8111-111111111111";
const offer = (over: Record<string, unknown> = {}) => ({ id: "o1", spaceId: "s1", target: { kind: "TASK", id: "t1" }, capabilities: ["read"], state: "PENDING", revision: 1, expiresAt: "2026-12-30T00:00:00.000Z", grantExpiresAt: "2027-01-30T00:00:00.000Z", grantId: null, ...over });

describe("guest access adapter (FND-3)", () => {
  it("invites by e-mail through the right operation, never sends a user id, and returns the one-time proof", async () => {
    const fake = fakeApi((call) => json({ offer: offer(), proof: "P".repeat(43) }, call.path.includes("content-grant") ? 200 : 201));
    const repo = createApiGuestAccess(fake.client);
    const base = { email: " Guest@Example.test ", target: { kind: "TASK" as const, id: "t1" }, grantExpiresAt: "2027-01-30T00:00:00.000Z" };
    const resource = await repo.invite("p1", { ...base, capabilities: ["read", "update"] });
    const content = await repo.invite("p1", { ...base, capabilities: ["read", "comment", "file.read"] });
    expect(fake.calls.map((call) => call.path)).toEqual(["/projects/p1/resource-invitations", "/projects/p1/content-grant-offers"]);
    for (const call of fake.calls) {
      expect(call.body.recipientEmail).toBe("Guest@Example.test");
      expect(call.body.recipientUserId).toBeUndefined();
      expect(call.key).toBeTruthy();
    }
    expect(resource.proof).toHaveLength(43);
    expect(content.offer.state).toBe("PENDING");
    await expect(repo.invite("p1", { ...base, email: "nope", capabilities: ["read"] })).rejects.toMatchObject({ code: "invalid" });
    await expect(repo.invite("p1", { ...base, capabilities: ["update"] })).rejects.toMatchObject({ code: "invalid" });
  });

  it("explains why an e-mail cannot receive an offer from the reviewed reason codes, and never invents a success", async () => {
    const refused = (code: string) => json({ error: { code: "CONFLICT", message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ path: "", code }] } }, 409);
    let reason = "RECIPIENT_NOT_REGISTERED";
    const fake = fakeApi(() => refused(reason));
    const repo = createApiGuestAccess(fake.client);
    const input = { email: "x@example.test", target: { kind: "PROJECT" as const, id: "p1" }, grantExpiresAt: "2027-01-30T00:00:00.000Z", capabilities: ["read" as const] };
    for (const code of ["RECIPIENT_NOT_REGISTERED", "RECIPIENT_NOT_VERIFIED", "RECIPIENT_NOT_ELIGIBLE"]) {
      reason = code;
      const caught = await repo.invite("p1", input).catch((error: unknown) => error);
      expect(recipientReasonOf(caught)).toBe(code);
    }
    // an unrelated 409 keeps its normal handling and is not read as an eligibility outcome
    const other = createApiGuestAccess(fakeApi(() => err(409, "CONFLICT")).client);
    expect(recipientReasonOf(await other.invite("p1", input).catch((error: unknown) => error))).toBeNull();
  });

  it("lists the persisted offers and grants from the server, by recipient name only", async () => {
    const fake = fakeApi(() => json({ offers: [{ ...offer(), recipientName: "Ava", createdAt: "2026-12-20T00:00:00.000Z" }], grants: [{ id: "g1", spaceId: "s1", scopeId: "s1", granteeAccessId: "a", granteeGeneration: 1, target: { kind: "TASK", id: "t1" }, capabilities: ["read", "comment"], expiresAt: "2027-01-30T00:00:00.000Z", revokedAt: null, revision: 2, recipientName: "Ava", status: "ACTIVE" }], truncated: false }));
    const list = await createApiGuestAccess(fake.client).list("p1");
    expect(fake.calls.map((call) => call.path)).toEqual(["/projects/p1/guest-access"]);
    expect(list.offers[0]).toMatchObject({ id: "o1", recipientName: "Ava", state: "PENDING" });
    expect(list.grants[0]).toMatchObject({ id: "g1", revision: 2, status: "ACTIVE", recipientName: "Ava" });
    expect(JSON.stringify(list)).not.toMatch(/proof|@/);
  });

  it("revokes an offer with its served revision and a grant with its listed revision; a guest leaves with their own admission revision", async () => {
    const fake = fakeApi((call, parts) => {
      if (call.method === "GET" && parts[3] === "o1") return json(offer({ revision: 4 }));
      if (parts[4] === "revoke" || parts[3] === "revoke") return json(offer({ state: "REVOKED", revision: 5 }), 201);
      if (parts[2] === "access" || parts[3] === "me") return json({ accessId: "a-me" });
      if (call.method === "GET" && parts[2] === "members") return json({ items: [{ id: "a-other", revision: 1 }, { id: "a-me", revision: 7 }], nextCursor: null });
      if (parts[2] === "leave-collaboration") return json({ id: "a-me", revision: 8 }, 201);
      return json({}, 201);
    });
    const repo = createApiGuestAccess(fake.client);
    expect((await repo.revokeOffer("p1", "o1")).state).toBe("REVOKED");
    await repo.revokeGrant("p1", "g1", 3);
    await repo.leave("p1");
    const writes = fake.calls.filter((call) => call.method === "POST").map((call) => [call.path, call.ifMatch]);
    expect(writes).toEqual([
      ["/projects/p1/resource-invitations/o1/revoke", '"4"'],
      ["/projects/p1/grants/g1/revoke", '"3"'],
      ["/projects/p1/leave-collaboration", '"7"'],
    ]);
  });

  it("recipient: the proof only travels in headers; accept resolves the project, decline sends the revision", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[1] === "preview") return json({ contextLabel: "Project", offerCategory: "RESOURCE_GRANT", expiresAt: "2026-12-30T00:00:00.000Z" });
      if (parts[2] === "accept") return json({ offer: offer({ state: "ACCEPTED" }), grant: { scopeId: "s1", target: { kind: "PROJECT", id: "p9" } }, admission: {} }, 201);
      if (parts[0] === "projects") return json({ items: [{ id: "p9", spaceId: "s1" }], nextCursor: null });
      return json(offer({ state: "DECLINED" }), 201);
    });
    const repo = createApiGuestAccess(fake.client);
    expect((await repo.preview("PROOF")).contextLabel).toBe("Project");
    expect(await repo.accept("o1", "PROOF", 1)).toEqual({ projectId: "p9", taskId: null });
    await repo.decline("o1", "PROOF", 1);
    expect(fake.calls.some((call) => call.path.includes("PROOF"))).toBe(false);
    expect(fake.calls.filter((call) => call.method === "POST").map((call) => call.ifMatch)).toEqual(['"1"', '"1"']);
  });
});

describe("project goals adapter (FND-6)", () => {
  const goal = (over: Record<string, unknown> = {}) => ({ id: "g1", spaceId: "s", scopeId: "s", createdByActorId: U, title: "Ship", horizon: "SHORT_TERM", description: null, status: "ACTIVE", revision: 3, manualProgress: "40", timezone: "UTC", ...over });
  it("creates, edits with If-Match, formats progress without noise, and sets the milestone link", async () => {
    let served = "40";
    const fake = fakeApi((call, parts) => {
      if (call.method === "POST") return json(goal({ id: call.body.id }), 201);
      if (parts[4] === "association") return call.method === "GET" ? json({ milestoneId: null, id: "a", projectId: "p", revision: 2 }) : json({ id: "a", projectId: "p", revision: 3 });
      if (call.method === "PATCH") return ((served = String(call.body.manualProgress)), json(goal({ manualProgress: served, revision: 4 })));
      return json(goal({ manualProgress: served }));
    });
    const repo = createApiProjectGoals(fake.client);
    await repo.create("p1", { title: "  Ship  ", horizon: "LONG_TERM", description: "", milestoneId: null });
    const create = fake.calls.find((call) => call.method === "POST")!;
    expect([create.body.title, create.body.horizon, create.body.description, Boolean(create.key)]).toEqual(["Ship", "LONG_TERM", null, true]);
    const updated = await repo.update("p1", "g1", { progress: 62.5, status: "PAUSED" });
    const patch = fake.calls.find((call) => call.method === "PATCH")!;
    expect([patch.ifMatch, patch.body]).toEqual(['"3"', { status: "PAUSED", manualProgress: "62.5" }]);
    expect(updated.progress).toBe(62.5);
    await repo.setMilestone("p1", "g1", "m1");
    const put = fake.calls.find((call) => call.method === "PUT")!;
    expect([put.ifMatch, put.body]).toEqual(['"2"', { milestoneId: "m1" }]);
    await expect(repo.update("p1", "g1", { progress: 101 })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("server figures adapter (FND-7)", () => {
  it("keeps unknown as null, hides views the server refuses, and sums only a member's own served rows", async () => {
    const fake = fakeApi((call, parts) => {
      if (parts[2] === "memberships") return json({ items: [{ id: "a1", displayName: "Sara", role: "MEMBER", state: "ACTIVE" }], nextCursor: null });
      if (parts[2] === "workload")
        return json({ rows: [
          { member: { accessId: "a1", generation: 2 }, date: "2026-12-22", capacityMinutes: 480, allocatedMinutes: 60, overbookedMinutes: 0, taskCount: 1, estimatedMinutes: 60, unknownEstimates: 0 },
          { member: { accessId: "a1", generation: 2 }, date: "2026-12-23", capacityMinutes: null, allocatedMinutes: 30, overbookedMinutes: null, taskCount: 1, estimatedMinutes: 30, unknownEstimates: 1 },
        ] });
      if (parts[2] === "capacity" && call.method === "GET") return json({ items: [], nextCursor: null });
      return err(403);
    });
    const figures = await createApiServerFigures(fake.client).team("t1", { from: "2026-12-22", to: "2027-01-18" });
    expect(figures.portfolio).toBeNull();
    expect(figures.availability).toBeNull();
    expect(figures.workload).toEqual([{ accessId: "a1", name: "Sara", capacityMinutes: 480, allocatedMinutes: 90, overbookedMinutes: 0, estimatedMinutes: 90, unknownEstimates: 1, unknownCapacityDays: 1 }]);
    expect(figures.members).toEqual([{ accessId: "a1", generation: 2, name: "Sara" }]);
  });

  it("daily capacity: updates an existing day with its revision, creates a missing one with an Idempotency-Key, and refuses out-of-range minutes", async () => {
    let rows: unknown[] = [{ id: "c1", teamId: "t1", member: { accessId: "a1", generation: 2 }, date: "2026-12-22", timezone: "Asia/Tehran", availableMinutes: 480, revision: 6 }];
    const fake = fakeApi((call) => (call.method === "GET" ? json({ items: rows, nextCursor: null }) : json({ id: "c1", teamId: "t1", member: { accessId: "a1", generation: 2 }, date: "2026-12-22", timezone: "Asia/Tehran", availableMinutes: call.body.availableMinutes, revision: 7 }, call.method === "POST" ? 201 : 200)));
    const repo = createApiServerFigures(fake.client);
    await repo.setCapacity("t1", { accessId: "a1", generation: 2, date: "2026-12-22", availableMinutes: 0 });
    rows = [];
    await repo.setCapacity("t1", { accessId: "a1", generation: 2, date: "2026-12-23", availableMinutes: null });
    const writes = fake.calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.method, call.path, call.ifMatch, Boolean(call.key), call.body.availableMinutes])).toEqual([
      ["PATCH", "/teams/t1/capacity/c1", '"6"', false, 0],
      ["POST", "/teams/t1/capacity", null, true, null],
    ]);
    await expect(repo.setCapacity("t1", { accessId: "a1", generation: 2, date: "2026-12-22", availableMinutes: 2000 })).rejects.toMatchObject({ code: "invalid" });
  });

  it("project figures: a refused report is absent, never zero", async () => {
    const fake = fakeApi((call, parts) => (parts[2] === "analytics" ? err(403) : json({ taskCount: 3, statusCounts: { OPEN: 1, IN_PROGRESS: 1, DONE: 1, CANCELED: 0 }, completedInWindow: 1, overdueTaskCount: 0, estimatedMinutes: 60, unknownEstimates: 2, recordedSeconds: 600, openRiskCount: 1, openIssueCount: 0 })));
    const result = await createApiServerFigures(fake.client).project("p1", { fromAt: "2026-11-01T00:00:00.000Z", toAt: "2026-12-01T00:00:00.000Z" });
    expect(result.analytics).toBeNull();
    expect(result.report).toMatchObject({ taskCount: 3, unknownEstimates: 2 });
  });
});

describe("team goal management adapter (FND-6)", () => {
  it("completes a goal, adds and archives a key result, reads check-in history and links a task, each with the served revision", async () => {
    const goal = { id: "g1", spaceId: "s", scopeId: "s", createdByActorId: "a1", title: "OKR", horizon: "SHORT_TERM", description: null, status: "ACTIVE", revision: 5, manualProgress: "0", timezone: "UTC" };
    const kr = { id: "k1", goalId: "g1", title: "Users", unit: null, source: "MANUAL", startValue: "0", targetValue: "10", currentValue: "2", progress: 2000, archived: false, revision: 9, updatedAt: "2026-12-20T00:00:00.000Z" };
    const fake = fakeApi((call, parts) => {
      if (parts[2] === "memberships") return json({ items: [{ id: "a1", displayName: "Sara", role: "LEAD", state: "ACTIVE" }], nextCursor: null });
      if (parts[2] === "access") return json({ accessId: "a1", capabilities: ["work.manage"], generation: 1 });
      if (parts[2] === "goals" && parts.length === 3) return json({ items: [goal], nextCursor: null });
      if (parts[4] === "key-results" && parts.length === 5) return call.method === "POST" ? json(kr, 201) : json({ items: [kr], startDate: "2026-12-01", targetDate: "2027-03-01", progress: 20, expectedProgress: 10, pace: "ON_PACE" });
      if (parts[6] === "checkins") return json({ items: [{ id: "c1", keyResultId: "k1", value: "2", note: null, by: { accessId: "a1", generation: 1 }, createdAt: "2026-12-20T00:00:00.000Z" }], nextCursor: null });
      if (parts[4] === "key-results") return json({ ...kr, archived: true, revision: 10 });
      if (parts[4] === "tasks") return json(goal);
      if (call.method === "PATCH") return json({ ...goal, status: call.body.status, revision: 6 });
      return json(goal);
    });
    const repo = createApiTeamGoals(typedAs<paths>(fake.client));
    await repo.list("t1");
    await repo.setStatus!("g1", "COMPLETED");
    await repo.addKeyResult!("g1", { title: "Users", source: "MANUAL", start: 0, target: 10, unit: "" });
    await repo.editKeyResult!("g1", "k1", { archived: true });
    const history = await repo.keyResultHistory!("g1", "k1");
    await repo.linkTask!("g1", "task1");
    expect(history.map((row) => [row.value, row.by])).toEqual([["2", "Sara"]]);
    const writes = fake.calls.filter((call) => call.method !== "GET").map((call) => [call.method, call.path, call.ifMatch, call.body.status ?? call.body.archived ?? call.body.title ?? null]);
    expect(writes).toEqual([
      ["PATCH", "/teams/t1/goals/g1", '"5"', "COMPLETED"],
      ["POST", "/teams/t1/goals/g1/key-results", null, "Users"],
      ["PATCH", "/teams/t1/goals/g1/key-results/k1", '"9"', true],
      ["PUT", "/teams/t1/goals/g1/tasks/task1", '"5"', null],
    ]);
  });
});
