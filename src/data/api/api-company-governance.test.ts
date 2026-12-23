import { describe, expect, it } from "vitest";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { createCompanyGovernance } from "./api-company-governance";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P06-D: paths, headers, bodies, error mapping and honesty of the governance adapter against contract fakes. */

const C = "c1";
const D1 = "d1";
const T0 = "2026-12-01T00:00:00.000Z";
const A1 = "a1";
const scopes: FinanceScope[] = [{ scopeId: C, departmentId: null, name: "Acme", meAccessId: A1, meGeneration: 1, meRoles: ["OWNER"] }];
const code = (status: number, reason: string) =>
  json({ error: { code: reason, message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ path: "", code: reason }] } }, status);
const stamp = { revision: 1, createdAt: T0, updatedAt: T0 };
const rule = (over: Record<string, unknown> = {}) => ({ key: "directory.read", mode: "DEFAULT", roles: ["MEMBER"], ...over });
const policy = (version: number, own: unknown[] = [], root: unknown[] = []) => ({
  scopeId: D1,
  version,
  chain: [
    { spaceId: C, scopeId: C, version: 3, rules: root },
    { spaceId: C, scopeId: D1, version, rules: own },
  ],
});
const members = { items: [{ id: "m1", displayName: "Sara", generation: 2, role: "MEMBER", state: "ACTIVE" }], nextCursor: null };

function setup(handle: (call: FakeCall, parts: string[]) => Response | null) {
  const fake = fakeApi((call, parts) => handle(call, parts) ?? json({ items: [], nextCursor: null }));
  const repo = createCompanyGovernance(fake.client as unknown as Parameters<typeof createCompanyGovernance>[0], async () => scopes);
  return { fake, repo: repo as Required<typeof repo> };
}

describe("P06-D · governance adapter", () => {
  it("organizationChart: maps nodes, keeps RESTRICTED nodes restricted, marks my seat", async () => {
    const { repo, fake } = setup((call) =>
      call.path === `/companies/${C}/organization-chart`
        ? json({
            companyId: C,
            nodes: [
              { id: C, kind: "COMPANY", parentId: null, title: "Acme", revision: 1, memberCount: 5, managers: [{ accessId: A1, generation: 1 }], evidence: "OBSERVED" },
              { id: D1, kind: "DEPARTMENT", parentId: C, title: "Ops", revision: 1, memberCount: null, managers: [], evidence: "RESTRICTED" },
            ],
          })
        : null,
    );
    const nodes = await repo.organizationChart(C);
    expect(fake.calls[0]).toMatchObject({ method: "GET", path: `/companies/${C}/organization-chart` });
    expect(nodes[0]).toMatchObject({ scopeId: C, kind: "company", memberCount: 5, restricted: false, seated: true, managers: [{ accessId: A1, name: "" }] });
    expect(nodes[1]).toMatchObject({ scopeId: D1, kind: "department", parentScopeId: C, memberCount: null, restricted: true, seated: false });
  });

  it("organizationChart: a 413 is 'too-many', a 403 is forbidden", async () => {
    await expect(setup(() => err(413)).repo.organizationChart(C)).rejects.toMatchObject({ code: "invalid", message: "too-many" });
    await expect(setup(() => err(403)).repo.organizationChart(C)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("departmentTransferHistory: pages through every page and names scopes and the employee", async () => {
    const row = (id: string) => ({
      id, employeeActorId: "e1", actorId: "x", fromScopeId: C, toScopeId: D1, fromDepartmentId: null, toDepartmentId: D1, fromUnitId: null, toUnitId: null,
      fromAccessId: "m0", toAccessId: "m1", fromGeneration: 1, toGeneration: 2, role: "MEMBER", state: "CONFIRMED", effectiveAt: T0, createdAt: T0,
    });
    const { repo, fake } = setup((call) => {
      if (call.path.endsWith("/department-transfers/history")) return call.query.after ? json({ items: [row("t2")], nextCursor: null }) : json({ items: [row("t1")], nextCursor: "c2" });
      if (call.path.endsWith("/organization-chart"))
        return json({ companyId: C, nodes: [{ id: C, kind: "COMPANY", parentId: null, title: "Acme", revision: 1, memberCount: 1, managers: [], evidence: "OBSERVED" }, { id: D1, kind: "DEPARTMENT", parentId: C, title: "Ops", revision: 1, memberCount: 1, managers: [], evidence: "OBSERVED" }] });
      if (call.path.endsWith("/members")) return json(members);
      return null;
    });
    const rows = await repo.departmentTransferHistory(C);
    expect(rows.map((entry) => entry.id)).toEqual(["t1", "t2"]);
    expect(rows[0]).toMatchObject({ employeeName: "Sara", fromName: "Acme", toName: "Ops", role: "MEMBER", state: "CONFIRMED" });
    expect(fake.calls.filter((call) => call.path.endsWith("/history")).map((call) => call.query.after)).toEqual([undefined, "c2"]);
  });

  it("contextPolicy: GET keeps the chain, root first, own rules last", async () => {
    const { repo, fake } = setup(() => json(policy(4, [rule()], [rule({ mode: "MANDATORY", key: "structure.read", roles: ["OWNER"] })])));
    const result = await repo.contextPolicy(C, D1);
    expect(fake.calls[0]).toMatchObject({ method: "GET", path: `/companies/${C}/contexts/${D1}/policy` });
    expect(result.version).toBe(4);
    expect(result.layers.map((layer) => layer.scopeId)).toEqual([C, D1]);
    expect(result.layers[1]!.rules[0]).toMatchObject({ key: "directory.read", mode: "DEFAULT", overrideDefault: false });
  });

  it("setContextPolicy: PUT with If-Match = the loaded version, the whole rule set, overrideDefault only on DEFAULT", async () => {
    const { repo, fake } = setup((call) => (call.method === "PUT" ? json(policy(5, [rule({ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"] })])) : json(policy(4))));
    const saved = await repo.setContextPolicy(C, D1, 4, [{ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"], overrideDefault: false }]);
    const put = fake.calls.find((call) => call.method === "PUT")!;
    expect(put).toMatchObject({ path: `/companies/${C}/contexts/${D1}/policy`, ifMatch: '"4"', body: { rules: [{ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"] }] } });
    expect((put.body.rules as Record<string, unknown>[])[0]).not.toHaveProperty("overrideDefault");
    expect(saved.version).toBe(5);
  });

  it("setContextPolicy: an editor on an older version is refused without a write", async () => {
    const { repo, fake } = setup(() => json(policy(6)));
    await expect(repo.setContextPolicy(C, D1, 4, [])).rejects.toMatchObject({ code: "conflict", message: "stale" });
    expect(fake.writes()).toEqual([]);
  });

  it("setContextPolicy: replacing an inherited default needs the explicit override (no write otherwise)", async () => {
    const { repo, fake } = setup(() => json(policy(4, [], [rule()])));
    await expect(repo.setContextPolicy(C, D1, 4, [{ key: "directory.read", mode: "DEFAULT", roles: ["MEMBER"], overrideDefault: false }])).rejects.toMatchObject({ code: "invalid", message: "override-required" });
    expect(fake.writes()).toEqual([]);
    const ok = setup((call) => (call.method === "PUT" ? json(policy(5)) : json(policy(4, [], [rule()]))));
    await ok.repo.setContextPolicy(C, D1, 4, [{ key: "directory.read", mode: "DEFAULT", roles: ["MEMBER"], overrideDefault: true }]);
    expect(ok.fake.calls.find((call) => call.method === "PUT")!.body).toEqual({ rules: [{ key: "directory.read", mode: "DEFAULT", roles: ["MEMBER"], overrideDefault: true }] });
  });

  it("setContextPolicy: shape problems are refused before any call", async () => {
    const { repo, fake } = setup(() => json(policy(4)));
    const one = { key: "directory.read" as const, mode: "MANDATORY" as const, roles: ["MEMBER" as const], overrideDefault: false };
    await expect(repo.setContextPolicy(C, D1, 4, [one, one])).rejects.toMatchObject({ message: "duplicate-key" });
    await expect(repo.setContextPolicy(C, D1, 4, [{ ...one, overrideDefault: true }])).rejects.toMatchObject({ message: "override-mode" });
    expect(fake.calls).toEqual([]);
  });

  it("setContextPolicy: a 409 is never re-sent; a changed version is 'stale', an unchanged one 'rejected'", async () => {
    let reads = 0;
    const changed = setup((call) => (call.method === "PUT" ? err(409) : json(policy(++reads === 1 ? 4 : 5))));
    await expect(changed.repo.setContextPolicy(C, D1, 4, [])).rejects.toMatchObject({ code: "conflict", message: "stale" });
    expect(changed.fake.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    const same = setup((call) => (call.method === "PUT" ? err(409) : json(policy(4))));
    await expect(same.repo.setContextPolicy(C, D1, 4, [])).rejects.toMatchObject({ code: "conflict", message: "rejected" });
    expect(same.fake.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    const forbidden = setup((call) => (call.method === "PUT" ? err(403) : json(policy(4))));
    await expect(forbidden.repo.setContextPolicy(C, D1, 4, [])).rejects.toMatchObject({ code: "forbidden" });
  });

  it("accessInventory: one GET, names resolved from the members, role titles joined, revoked flags", async () => {
    const ref = { accessId: "m1", generation: 2 };
    const { repo, fake } = setup((call) => {
      if (call.path.endsWith("/access-inventory"))
        return json({
          scopeId: D1,
          members: [{ member: ref, role: "MEMBER", source: "MEMBERSHIP" }],
          roles: [{ id: "r1", title: "Auditor", capabilities: ["directory.read"], ...stamp, archivedAt: null }],
          assignments: [{ id: "as1", ...stamp, roleId: "r1", member: ref, revokedAt: T0 }],
          temporary: [{ id: "t1", ...stamp, member: ref, capabilities: ["structure.read"], validFrom: T0, expiresAt: T0, revokedAt: null, active: true }],
          delegations: [{ id: "g1", ...stamp, delegator: ref, delegate: { accessId: "m9", generation: 1 }, workflowVersionId: "w", validFrom: T0, expiresAt: T0, revokedAt: null }],
        });
      if (call.path.endsWith("/members")) return json(members);
      return null;
    });
    const inventory = await repo.accessInventory(C, D1);
    expect(fake.calls.filter((call) => call.path.endsWith("/access-inventory"))).toHaveLength(1);
    expect(inventory.members[0]).toMatchObject({ name: "Sara", generation: 2, role: "MEMBER" });
    expect(inventory.assignments[0]).toMatchObject({ roleTitle: "Auditor", revoked: true });
    expect(inventory.delegations[0]!.delegate.name).toBe("");
    expect(inventory.temporary[0]).toMatchObject({ active: true, revoked: false });
  });

  it("accessInventory: a 429 is not retried (the read is audited); a 403 is forbidden", async () => {
    const busy = setup((call) => (call.path.endsWith("/access-inventory") ? err(429) : null));
    await expect(busy.repo.accessInventory(C, D1)).rejects.toThrow();
    expect(busy.fake.calls.filter((call) => call.path.endsWith("/access-inventory"))).toHaveLength(1);
    await expect(setup(() => err(403)).repo.accessInventory(C, D1)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("accessReviews: a cursor page; the cursor travels", async () => {
    const { repo, fake } = setup((call) => {
      if (call.path.endsWith("/access-reviews")) return json({ items: [{ id: "v1", member: { accessId: "m1", generation: 2 }, decision: "REVOKE", ...stamp, actorId: "x" }], nextCursor: "n2" });
      if (call.path.endsWith("/members")) return json(members);
      return null;
    });
    const page = await repo.accessReviews(C, D1, "n1");
    expect(fake.calls.find((call) => call.path.endsWith("/access-reviews"))!.query).toMatchObject({ limit: "100", after: "n1" });
    expect(page.nextCursor).toBe("n2");
    expect(page.items[0]).toMatchObject({ decision: "REVOKE", member: { name: "Sara" } });
  });

  it("createAccessReview: id = Idempotency-Key = actionId, generation travels, reason is trimmed and required", async () => {
    const { repo, fake } = setup((call) => (call.method === "POST" ? json({ id: "11111111-1111-4111-8111-111111111111", member: { accessId: "m1", generation: 2 }, decision: "RETAIN", ...stamp, actorId: "x" }) : json(members)));
    const row = await repo.createAccessReview(C, D1, { actionId: "11111111-1111-4111-8111-111111111111", member: { accessId: "m1", generation: 2 }, decision: "RETAIN", reason: "  Still needed  " });
    expect(fake.calls.find((call) => call.method === "POST")).toMatchObject({
      path: `/companies/${C}/contexts/${D1}/access-reviews`,
      key: "11111111-1111-4111-8111-111111111111",
      body: { id: "11111111-1111-4111-8111-111111111111", member: { accessId: "m1", generation: 2 }, decision: "RETAIN", reason: "Still needed" },
    });
    expect(row.decision).toBe("RETAIN");
    await expect(repo.createAccessReview(C, D1, { actionId: "x", member: { accessId: "m1", generation: 2 }, decision: "REVOKE", reason: "  " })).rejects.toMatchObject({ message: "reason-required" });
  });

  it("createAccessReview: refusals are mapped (404 member changed, 403, 409, 413)", async () => {
    const input = { actionId: "11111111-1111-4111-8111-111111111111", member: { accessId: "m1", generation: 2 }, decision: "REVOKE", reason: "Left the project" } as const;
    await expect(setup(() => err(404)).repo.createAccessReview(C, D1, input)).rejects.toMatchObject({ code: "not-found", message: "member-changed" });
    await expect(setup(() => err(403)).repo.createAccessReview(C, D1, input)).rejects.toMatchObject({ code: "forbidden" });
    await expect(setup(() => err(409)).repo.createAccessReview(C, D1, input)).rejects.toMatchObject({ code: "conflict", message: "review-conflict" });
    await expect(setup(() => err(413)).repo.createAccessReview(C, D1, input)).rejects.toMatchObject({ message: "too-many" });
    await expect(setup(() => code(409, "X")).repo.createAccessReview(C, D1, input)).rejects.toBeInstanceOf(RepositoryError);
  });

  it("securityAudit: a cursor page of rows, no invented fields", async () => {
    const row = { id: "e1", actorId: "a", action: "company.access.review", resourceId: "r", requestId: "q", occurredAt: T0 };
    const { repo, fake } = setup(() => json({ items: [row], nextCursor: "e2" }));
    const page = await repo.securityAudit(C, "e0");
    expect(fake.calls[0]).toMatchObject({ method: "GET", path: `/companies/${C}/security-audit`, query: { limit: "100", after: "e0" } });
    expect(page).toEqual({ items: [row], nextCursor: "e2" });
  });

  it("effectiveReadPermissions: the caller's two booleans", async () => {
    const { repo, fake } = setup(() => json({ scopeId: D1, capabilities: { "structure.read": true, "directory.read": false } }));
    expect(await repo.effectiveReadPermissions(C, D1)).toEqual({ scopeId: D1, structureRead: true, directoryRead: false });
    expect(fake.calls[0]!.path).toBe(`/companies/${C}/contexts/${D1}/effective-read-permissions`);
  });

  it("setContextPolicy: EXPLICIT_DEFAULT_OVERRIDE_REQUIRED from the server is 'override-required' with no re-read decision; a bare 409 keeps the re-read fallback", async () => {
    const named = setup((call) => (call.method === "PUT" ? code(409, "EXPLICIT_DEFAULT_OVERRIDE_REQUIRED") : json(policy(4))));
    await expect(named.repo.setContextPolicy(C, D1, 4, [{ key: "structure.read", mode: "MANDATORY", roles: ["OWNER"], overrideDefault: false }])).rejects.toMatchObject({ code: "invalid", message: "override-required" });
    expect(named.fake.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    const bare = setup((call) => (call.method === "PUT" ? err(409) : json(policy(4))));
    await expect(bare.repo.setContextPolicy(C, D1, 4, [{ key: "structure.read", mode: "MANDATORY", roles: ["OWNER"], overrideDefault: false }])).rejects.toMatchObject({ message: "rejected" });
  });

  it("createAccessReview: a refused review of the caller's own seat is 'self-review' (403 or 409); another member's refusal keeps its generic mapping", async () => {
    const own = { actionId: "x", member: { accessId: A1, generation: 1 }, decision: "RETAIN" as const, reason: "r" };
    await expect(setup(() => err(403)).repo.createAccessReview(C, C, own)).rejects.toMatchObject({ code: "forbidden", message: "self-review" });
    await expect(setup(() => err(409)).repo.createAccessReview(C, C, own)).rejects.toMatchObject({ code: "forbidden", message: "self-review" });
    await expect(setup(() => err(409)).repo.createAccessReview(C, C, { ...own, member: { accessId: "m1", generation: 2 } })).rejects.toMatchObject({ code: "conflict", message: "review-conflict" });
  });

  it("organizationChart: carries the caller's own seat id per node for the review screens", async () => {
    const { repo } = setup(() => json({ companyId: C, nodes: [{ id: C, kind: "COMPANY", parentId: null, title: "Acme", revision: 1, memberCount: 5, managers: [], evidence: "OBSERVED" }] }));
    expect((await repo.organizationChart(C))[0]).toMatchObject({ meAccessId: A1 });
  });
});
