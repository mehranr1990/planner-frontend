import { describe, expect, it } from "vitest";
import { RepositoryError } from "../repositories";
import { createApiCompanyRepository } from "./api-company-repository";
import { fakeApi, json } from "./test-support";

/* P06-C (CO-5): paths, headers, bodies, refusals and the revision rules of the resource adapter against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const company = { id: C, spaceId: "sp1", scopeId: ROOT, title: "Acme", description: null, revision: 3, state: "ACTIVE" };
const ME = { accessId: "m1", actorId: "a1", role: "OWNER", generation: 4, capabilities: ["directory.read"] };
const BASE = "/companies/c1/contexts/root-scope";
type Call = Parameters<Parameters<typeof fakeApi>[0]>[0];

const fail = (status: number) => json({ error: { code: "X", message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4" } }, status);

function api(handle: (call: Call, parts: string[]) => Response | null, role = "OWNER") {
  return fakeApi((call, parts) => {
    const hit = handle(call, parts);
    if (hit) return hit;
    if (parts.length === 2) return json(company, 200, '"3"');
    if (parts[2] === "settings") return json({ currency: "IRR", currencyLocked: false, legalName: null, fiscalStartMonth: null });
    if (parts[2] === "departments") return json({ items: [], nextCursor: null });
    if (parts[4] === "access") return json({ ...ME, role });
    return json({ items: [], nextCursor: null });
  });
}

const stamp = { spaceId: "sp1", scopeId: ROOT, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
const type = (over: Record<string, unknown> = {}) => ({ id: "t1", title: "Laptop", revision: 2, ...stamp, ...over });
const workflow = (over: Record<string, unknown> = {}) => ({ id: "w1", typeId: "t1", state: "DRAFT", steps: [{ roles: ["OWNER"] }], publishedAt: null, revision: 4, ...stamp, ...over });
const resource = (over: Record<string, unknown> = {}) => ({ id: "r1", title: "MacBook", description: null, typeId: "t1", state: "ACTIVE", revision: 3, ...stamp, ...over });
const request = (over: Record<string, unknown> = {}) => ({
  id: "q1", ...stamp, resourceId: "r1", workflowVersionId: "w1", requester: { accessId: "m2", generation: 1 }, startAt: "2026-12-24T09:00:00.000Z", endAt: "2026-12-24T17:00:00.000Z",
  reason: null, state: "PENDING", step: 0, stepCount: 1, pendingRoles: ["ORG_ADMIN"], allocationId: null, decidedAt: null, revision: 6, ...over,
});
const allocation = (over: Record<string, unknown> = {}) => ({
  id: "a1", ...stamp, resourceId: "r1", member: { accessId: "m1", generation: 4, displayName: "Mehran" }, startAt: "2026-12-24T09:00:00.000Z", endAt: "2026-12-24T17:00:00.000Z", state: "ALLOCATED", endedAt: null, revision: 5, ...over,
});
const writes = (fake: { calls: Call[] }) => fake.calls.filter((call) => call.method !== "GET");

describe("P06-C · CO-5 resources", () => {
  it("rename: reads the fresh type revision and sends If-Match", async () => {
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resource-types") return json({ items: [type()], nextCursor: null });
      if (call.method === "PATCH") return json(type({ title: "Notebook", revision: 3 }), 200, '"3"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const row = await repo.renameResourceType!(C, null, "t1", " Notebook ");
    expect(row).toMatchObject({ title: "Notebook", revision: 3 });
    const patch = writes(fake)[0]!;
    expect(patch).toMatchObject({ method: "PATCH", path: `${BASE}/resource-types/t1`, ifMatch: '"2"', body: { title: "Notebook" } });
  });

  it("rename: re-sent once only when the revision really changed; a same-revision 409 is reported", async () => {
    let list = 0;
    let patches = 0;
    const changing = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resource-types") return json({ items: [type({ revision: list++ === 0 ? 2 : 5 })], nextCursor: null });
      if (call.method === "PATCH") return ++patches === 1 ? fail(409) : json(type({ revision: 6 }), 200, '"6"');
      return null;
    });
    await createApiCompanyRepository(changing.client).renameResourceType!(C, null, "t1", "X");
    expect(writes(changing).map((call) => call.ifMatch)).toEqual(['"2"', '"5"']);

    const same = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resource-types") return json({ items: [type()], nextCursor: null });
      if (call.method === "PATCH") return fail(409);
      return null;
    });
    await expect(createApiCompanyRepository(same.client).renameResourceType!(C, null, "t1", "X")).rejects.toMatchObject({ code: "conflict", message: "changed" });
    expect(writes(same)).toHaveLength(1);
  });

  it("workflow: create sends the action id as id and Idempotency-Key; invalid steps never reach the server", async () => {
    const fake = api((call) => (call.method === "POST" ? json(workflow(), 201) : null));
    const repo = createApiCompanyRepository(fake.client);
    await repo.createResourceWorkflow!(C, null, { actionId: "11111111-1111-4111-8111-111111111111", typeId: "t1", steps: [{ roles: ["OWNER", "ORG_ADMIN"] }] });
    expect(writes(fake)[0]).toMatchObject({ path: `${BASE}/resource-workflows`, key: "11111111-1111-4111-8111-111111111111", body: { id: "11111111-1111-4111-8111-111111111111", typeId: "t1", steps: [{ roles: ["OWNER", "ORG_ADMIN"] }] } });
    await expect(repo.createResourceWorkflow!(C, null, { actionId: "x", typeId: "t1", steps: [] })).rejects.toMatchObject({ code: "invalid", message: "steps" });
    await expect(repo.createResourceWorkflow!(C, null, { actionId: "x", typeId: "t1", steps: [{ roles: ["OWNER", "OWNER"] }] })).rejects.toMatchObject({ message: "steps" });
    await expect(repo.createResourceWorkflow!(C, null, { actionId: "x", typeId: "t1", steps: Array.from({ length: 11 }, () => ({ roles: ["OWNER" as const] })) })).rejects.toMatchObject({ message: "steps" });
    expect(writes(fake)).toHaveLength(1);
  });

  it("workflow: publish reads fresh, sends once with If-Match and is never replayed on a 409", async () => {
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resource-workflows") return json(workflow({ revision: 7 }));
      if (call.method === "POST") return fail(409);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await expect(repo.publishResourceWorkflow!(C, null, "w1")).rejects.toMatchObject({ code: "conflict", message: "workflow-immutable" });
    expect(writes(fake)).toEqual([expect.objectContaining({ path: `${BASE}/resource-workflows/w1/publish`, ifMatch: '"7"' })]);
  });

  it("workflow: only a draft can be saved or published (no call is made for a published version)", async () => {
    const fake = api((call, parts) => (call.method === "GET" && parts[4] === "resource-workflows" ? json(workflow({ state: "PUBLISHED" })) : null));
    const repo = createApiCompanyRepository(fake.client);
    await expect(repo.saveResourceWorkflow!(C, null, "w1", [{ roles: ["OWNER"] }])).rejects.toMatchObject({ message: "workflow-immutable" });
    await expect(repo.publishResourceWorkflow!(C, null, "w1")).rejects.toMatchObject({ message: "workflow-immutable" });
    expect(writes(fake)).toHaveLength(0);
  });

  it("request: id and Idempotency-Key are the action id; a bare 409 reads as the server's refusal", async () => {
    const fake = api((call) => (call.method === "POST" ? fail(409) : null));
    const repo = createApiCompanyRepository(fake.client);
    await expect(
      repo.submitResourceRequest!(C, null, "r1", { actionId: "22222222-2222-4222-8222-222222222222", startAt: "2026-12-24T09:00:00.000Z", endAt: "2026-12-24T17:00:00.000Z", reason: " Demo " }),
    ).rejects.toMatchObject({ code: "conflict", message: "request-refused" });
    expect(writes(fake)[0]).toMatchObject({
      path: `${BASE}/resources/r1/requests`,
      key: "22222222-2222-4222-8222-222222222222",
      body: { id: "22222222-2222-4222-8222-222222222222", reason: "Demo" },
    });
    await expect(repo.submitResourceRequest!(C, null, "r1", { actionId: "x", startAt: "2026-12-24T17:00:00.000Z", endAt: "2026-12-24T09:00:00.000Z", reason: "" })).rejects.toMatchObject({ message: "dates" });
  });

  it("requests: the caller may decide only a pending step of their roles that is not their own", async () => {
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resource-requests")
        return json({ items: [request(), request({ id: "q2", pendingRoles: ["DEPT_MANAGER"] }), request({ id: "q3", requester: { accessId: "m1", generation: 4 } }), request({ id: "q4", state: "APPROVED", allocationId: "a1" })], nextCursor: null });
      if (call.method === "GET" && parts[4] === "resources") return json({ items: [resource()], nextCursor: null });
      if (call.method === "GET" && parts[4] === "members") return json({ items: [{ id: "m2", displayName: "Sara", generation: 1, state: "ACTIVE" }], nextCursor: null });
      return null;
    }, "ORG_ADMIN");
    const rows = await createApiCompanyRepository(fake.client).resourceRequestRows!(C);
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId.q1).toMatchObject({ canDecide: true, mine: false, requesterName: "Sara", resourceName: "MacBook" });
    expect(byId.q2!.canDecide).toBe(false);
    expect(byId.q3).toMatchObject({ canDecide: false, mine: true });
    expect(byId.q4).toMatchObject({ canDecide: false, allocationId: "a1", state: "approved" });
  });

  it("requests: the state filter is the server's", async () => {
    const fake = api((call, parts) => (call.method === "GET" && parts[4] === "resource-requests" ? json({ items: [], nextCursor: null }) : null));
    await createApiCompanyRepository(fake.client).resourceRequestRows!(C, "pending");
    expect(fake.calls.find((call) => call.path.endsWith("/resource-requests"))?.query.state).toBe("PENDING");
  });

  it("allocation cancel: read fresh, send once with If-Match; an ended booking is refused without a call", async () => {
    let state = "ALLOCATED";
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "allocations") return json(allocation({ state }));
      if (call.method === "POST") return json(allocation({ state: "CANCELED" }), 200);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await repo.cancelAllocation!(C, null, "a1");
    expect(writes(fake)[0]).toMatchObject({ path: `${BASE}/allocations/a1/cancel`, ifMatch: '"5"' });
    state = "CANCELED";
    await expect(repo.cancelAllocation!(C, null, "a1")).rejects.toMatchObject({ code: "conflict", message: "allocation-changed" });
    expect(writes(fake)).toHaveLength(1);
  });

  it("allocation title: first write is revision 1, a stale guess is probed within a bound and the returned revision is kept", async () => {
    const tried: (string | null)[] = [];
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "allocations") return json(allocation());
      if (call.method === "PUT") {
        tried.push(call.ifMatch);
        return call.ifMatch === '"3"' ? json({ allocationId: "a1", title: "Standup", shared: false, revision: 4 }, 200, '"4"') : fail(409);
      }
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await repo.setAllocationTitle!(C, null, "a1", { title: " Standup ", shared: false });
    expect(tried).toEqual(['"1"', '"2"', '"3"']);
    await repo.setAllocationTitle!(C, null, "a1", { title: "Standup", shared: true }).catch(() => undefined);
    expect(tried[3]).toBe('"4"');
  });

  it("room profile: a first save is If-Match 1 and keeps empty seats / floor as null", async () => {
    const fake = api((call) => (call.method === "PUT" ? json({ id: "r1", name: "Hall", seats: null, floor: null, revision: 2, bookings: [] }) : null));
    await createApiCompanyRepository(fake.client).setRoomProfile!(C, null, "r1", { seats: null, floor: " " });
    expect(writes(fake)[0]).toMatchObject({ path: `${BASE}/resources/r1/room`, ifMatch: '"1"', body: { seats: null, floor: null } });
    await expect(createApiCompanyRepository(fake.client).setRoomProfile!(C, null, "r1", { seats: 0, floor: null })).rejects.toMatchObject({ message: "seats" });
  });

  it("rooms: seats and floor stay null (never 0 or empty); a 5xx is an error, a 403 reads as nothing", async () => {
    const fake = api((call, parts) => (call.method === "GET" && parts[4] === "rooms" ? json({ day: "2026-12-24", timezone: "Asia/Tehran", items: [{ id: "r1", name: "Hall", seats: null, floor: null, revision: 1, bookings: [] }] }) : null));
    const rows = await createApiCompanyRepository(fake.client).roomRows!(C, "2026-12-24");
    expect(rows[0]).toMatchObject({ seats: null, floor: null, canManage: true });
    const broken = api((call, parts) => (call.method === "GET" && parts[4] === "rooms" ? fail(500) : null));
    await expect(createApiCompanyRepository(broken.client).roomRows!(C, "2026-12-24")).rejects.toBeDefined();
    const hidden = api((call, parts) => (call.method === "GET" && parts[4] === "rooms" ? fail(403) : null));
    expect(await createApiCompanyRepository(hidden.client).roomRows!(C, "2026-12-24")).toEqual([]);
  });

  it("resource edit: sequential revisions; a later refusal reports what was saved (partial) and nothing is replayed", async () => {
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resources" && parts.length === 6) return json(resource({ revision: 3 }));
      if (call.method === "GET" && parts[6] === "asset-tag") return json({ id: "r1", revision: 4, assetTag: "OLD" });
      if (call.method === "PATCH") return json(resource({ title: "New", revision: 4 }), 200, '"4"');
      if (call.method === "POST" && parts[6] === "asset-tag") return fail(409);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const error = await repo.updateResourceRow!(C, null, "r1", { title: "New", assetTag: "EU-1" }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RepositoryError);
    expect(error).toMatchObject({ code: "partial", message: "tag-taken" });
    expect(writes(fake).map((call) => `${call.method} ${call.ifMatch}`)).toEqual(['PATCH "3"', 'POST "4"']);
  });

  it("retire: fresh read, one send; an already retired resource makes no call", async () => {
    let state = "ACTIVE";
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "resources") return json(resource({ state }));
      if (call.method === "POST") return json(resource({ state: "RETIRED" }));
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await repo.retireResourceRow!(C, null, "r1");
    expect(writes(fake)[0]).toMatchObject({ path: `${BASE}/resources/r1/retire`, ifMatch: '"3"' });
    state = "RETIRED";
    await expect(repo.retireResourceRow!(C, null, "r1")).rejects.toMatchObject({ message: "resource-retired" });
    expect(writes(fake)).toHaveLength(1);
  });

  it("custody and maintenance: ids as keys, If-Match from the fresh list, a 409 is mapped and never replayed", async () => {
    const custody = { id: "k1", ...stamp, resourceId: "r1", member: { accessId: "m1", generation: 4 }, issuedByActorId: "a1", assignedAt: "2026-12-01T00:00:00.000Z", expectedReturnAt: null, returnedAt: null, returnedByActorId: null, revision: 2 };
    const maintenance = { id: "mt1", ...stamp, resourceId: "r1", kind: "Battery", reason: null, scheduledAt: "2026-12-30T09:00:00.000Z", completedAt: null, responsible: { accessId: "m1", generation: 4 }, state: "SCHEDULED", revision: 7 };
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[6] === "custody") return json({ items: [custody], nextCursor: null });
      if (call.method === "GET" && parts[6] === "maintenance") return json({ items: [maintenance], nextCursor: null });
      if (call.method === "POST" && parts[6] === "custody" && parts.length === 7) return fail(409);
      if (call.method === "POST") return json(maintenance, 200);
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    await expect(repo.issueCustody!(C, null, "r1", { actionId: "k-new", member: { accessId: "m1", generation: 4 }, expectedReturnAt: null })).rejects.toMatchObject({ message: "asset-unavailable" });
    await repo.returnCustody!(C, null, "r1", "k1");
    await repo.changeMaintenanceState!(C, null, "r1", "mt1", "in-progress");
    const sent = writes(fake);
    expect(sent[0]).toMatchObject({ key: "k-new", body: { id: "k-new", member: { accessId: "m1", generation: 4 } } });
    expect(sent[1]).toMatchObject({ path: `${BASE}/resources/r1/custody/k1/return`, ifMatch: '"2"' });
    expect(sent[2]).toMatchObject({ path: `${BASE}/resources/r1/maintenance/mt1/state`, ifMatch: '"7"', body: { state: "IN_PROGRESS" } });
  });

  it("usage: unobserved evidence is flagged unknown (not 0%)", async () => {
    const fake = api((call, parts) =>
      call.method === "GET" && parts[5] === "resource-usage"
        ? json({ from: "x", to: "y", items: [{ resourceId: "r1", bookedMilliseconds: 0, custodyMilliseconds: 0, occupancyBasisPoints: null, occupancyEvidence: "UNKNOWN", custodyEvidence: "UNKNOWN" }] })
        : null,
    );
    const lines = await createApiCompanyRepository(fake.client).resourceUsage!(C, null, { from: "2026-12-01T00:00:00.000Z", to: "2026-12-10T00:00:00.000Z" });
    expect(lines[0]).toMatchObject({ occupancyBasisPoints: null, occupancyObserved: false, custodyObserved: false });
    expect(fake.calls.find((call) => call.path.endsWith("/resource-usage"))?.query).toMatchObject({ from: "2026-12-01T00:00:00.000Z" });
    await expect(createApiCompanyRepository(fake.client).resourceUsage!(C, null, { from: "2025-01-01T00:00:00.000Z", to: "2026-12-10T00:00:00.000Z" })).rejects.toMatchObject({ message: "range" });
  });

  it("availability: update sends the fresh revision; minutes are bounded", async () => {
    const row = { id: "v1", ...stamp, member: { accessId: "m1", generation: 4 }, date: "2026-12-24", timezone: "Asia/Tehran", availableMinutes: 240, revision: 3 };
    const fake = api((call, parts) => {
      if (call.method === "GET" && parts[4] === "availability") return json({ items: [row], nextCursor: null });
      if (call.method === "PATCH") return json({ ...row, availableMinutes: 300, revision: 4 }, 200, '"4"');
      return null;
    });
    const repo = createApiCompanyRepository(fake.client);
    const rows = await repo.memberAvailability!(C, null);
    expect(rows[0]).toMatchObject({ mine: true, availableMinutes: 240 });
    const updated = await repo.updateMemberAvailability!(C, null, rows[0]!, 300);
    expect(updated.availableMinutes).toBe(300);
    expect(writes(fake)[0]).toMatchObject({ path: `${BASE}/availability/v1`, ifMatch: '"3"', body: { availableMinutes: 300 } });
    await expect(repo.updateMemberAvailability!(C, null, rows[0]!, 2000)).rejects.toMatchObject({ message: "minutes" });
  });

  it("a context the caller cannot read is hidden; a server error propagates", async () => {
    const forbidden = api((call, parts) => (call.method === "GET" && parts[4] === "resource-types" ? fail(403) : null));
    expect(await createApiCompanyRepository(forbidden.client).resourceTypeRows!(C)).toEqual([]);
    const broken = api((call, parts) => (call.method === "GET" && parts[4] === "resource-types" ? fail(500) : null));
    await expect(createApiCompanyRepository(broken.client).resourceTypeRows!(C)).rejects.toBeDefined();
  });
});
