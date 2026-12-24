import { describe, expect, it } from "vitest";
import { companyCapabilitiesOf, createApiCompanyRepository } from "./api-company-repository";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* Contract fakes for the Companies subset of the 860-op contract: never mock data in live mode. */

const C = "c1";
const ROOT = "s-root";
const company = (state = "ACTIVE") => ({ id: C, spaceId: C, scopeId: ROOT, title: "Araxis", description: null, revision: 4, state, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-11-10T00:00:00Z" });
const dept = (id: string, kind: "DEPARTMENT" | "UNIT", parent: string | null = null) => ({ id, spaceId: C, scopeId: `s-${id}`, kind, departmentId: parent, title: id.toUpperCase(), description: null, revision: 2, createdAt: "x", updatedAt: "x" });
const member = (id: string, displayName: string | null, state = "ACTIVE") => ({ displayName, id, spaceId: C, scopeId: ROOT, actorId: `a-${id}`, memberRole: "MEMBER", state, generation: 1, revision: 1, role: "MEMBER" });
const ME = { accessId: "m1", actorId: "a-m1", role: "OWNER", generation: 1, capabilities: ["settings.manage", "custody.archive"] };

function companyApi(extra: (call: FakeCall, parts: string[]) => Response | null = () => null) {
  return fakeApi((call, parts) => {
    const answer = extra(call, parts);
    if (answer) return answer;
    if (call.method !== "GET") return err(500);
    if (parts.length === 1) return json({ items: [company()], nextCursor: null });
    if (parts[1] !== C) return err(404);
    if (parts.length === 2) return json(company(), 200, '"c-4"');
    if (parts[2] === "departments" && parts.length === 3) return json({ items: [dept("d1", "DEPARTMENT"), dept("d2", "DEPARTMENT")], nextCursor: null });
    if (parts[2] === "departments" && parts[4] === "units") return json({ items: parts[3] === "d1" ? [dept("u1", "UNIT", "d1")] : [], nextCursor: null });
    if (parts[2] === "contexts") {
      const scope = parts[3];
      if (parts[4] === "access") {
        if (scope === ROOT) return json(ME);
        if (scope === "s-d1") return json({ ...ME, accessId: "m1-d1", role: "DEPT_MANAGER" });
        return err(403);
      }
      if (parts[4] === "members") return scope === "s-d2" ? err(403) : json({ items: [member("m1", "Mehran Raeeszade"), member("m2", null), member("m3", "Gone", "LEFT")], nextCursor: null });
    }
    return err(404);
  });
}

describe("live Companies repository", () => {
  it("department manager = the person's Department Manager seat there (seat PATCH); no seat → not-found, nothing sent", async () => {
    const seats = { "s-d1": [{ ...member("d1-m2", "Sara"), scopeId: "s-d1", actorId: "a-m2" }] };
    const api = companyApi((call, parts) => {
      if (parts[2] === "contexts" && parts[4] === "members" && call.method === "GET" && parts[3] === "s-d1") return json({ items: seats["s-d1"], nextCursor: null });
      if (call.method === "PATCH" && parts[4] === "members") return json({ ...seats["s-d1"][0], memberRole: "DEPT_MANAGER", revision: 2 });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await repo.updateDepartment(C, "d1", { name: "D1", managerId: "m2" });
    const patch = api.calls.find((call) => call.method === "PATCH")!;
    expect(patch).toMatchObject({ path: `/companies/${C}/contexts/s-d1/members/d1-m2`, ifMatch: '"1"', body: { memberRole: "DEPT_MANAGER", state: "ACTIVE" } });
    const before = api.calls.filter((call) => call.method !== "GET").length;
    await expect(repo.updateDepartment(C, "d1", { name: "D1", managerId: "m1" })).rejects.toMatchObject({ code: "not-found" });
    expect(api.calls.filter((call) => call.method !== "GET")).toHaveLength(before);
  });

  it("directory and access gate from the API: role, my departments, people; no invented currency or legal name", async () => {
    const api = companyApi();
    const repo = createApiCompanyRepository(api.client);
    const { companies, recentIds } = await repo.list();
    expect(recentIds).toEqual([]);
    expect(companies[0]).toMatchObject({ id: C, name: "Araxis", role: "owner", people: 2, departments: 2, departmentId: "d1", departmentName: "D1", legalName: "", currency: null, fiscalStartMonth: null, approvalsForMe: 0 });
    const access = await repo.access(C);
    expect(access.status).toBe("ok");
    if (access.status !== "ok") return;
    expect(access.me).toEqual({ id: "m1", name: "Mehran Raeeszade", initials: "MR" });
    expect(access.myDepartmentIds).toEqual(["d1"]);
    expect(access.capabilities).toMatchObject({ allDepartments: true, managedDepartmentIds: ["d1"], manageDepartments: true, lifecycle: true, invite: false, approve: true, createExpense: true, companyBudgets: true, createCompanyGoal: true });
    expect(access.capabilities.modules).toMatchObject({ overview: true, departments: true, settings: true, expenses: true, people: false, approvals: true, budgets: true, goals: true });
    await expect(repo.access("other")).resolves.toEqual({ status: "not-available" });
    expect(api.writes()).toEqual([]);
  });

  it("departments and units: tree from the API, unreadable contexts count unknown (null, never 0); create / rename with Idempotency-Key and If-Match", async () => {
    const api = companyApi((call, parts) => {
      if (call.method === "POST" && parts[4] === "units") return json({ ...dept("u9", "UNIT", "d1"), title: call.body.title }, 201);
      if (call.method === "POST" && parts[2] === "departments") return json({ ...dept("d9", "DEPARTMENT"), title: call.body.title }, 201);
      if (call.method === "PATCH") return json({ ...dept(parts[3], parts[2] === "units" ? "UNIT" : "DEPARTMENT", parts[2] === "units" ? "d1" : null), title: call.body.title, revision: 3 });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const tree = await repo.departments(C);
    expect(tree.map((entry) => [entry.id, entry.kind, entry.parentId, entry.people, entry.managerName, entry.budget])).toEqual([
      ["d1", "department", null, 2, null, null],
      ["d2", "department", null, null, null, null],
      ["u1", "unit", "d1", 2, null, null],
    ]);
    await repo.createDepartment(C, { name: " Sales ", parentId: null, managerId: null });
    await repo.createDepartment(C, { name: "Field", parentId: "d1", managerId: null });
    await repo.updateDepartment(C, "u1", { name: "Field ops", managerId: null });
    await expect(repo.createDepartment(C, { name: "X", parentId: null, managerId: "m2" })).rejects.toMatchObject({ code: "unsupported" });
    const writes = api.calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.method, call.path, call.body.title, call.ifMatch])).toEqual([
      ["POST", `/companies/${C}/departments`, "Sales", null],
      ["POST", `/companies/${C}/departments/d1/units`, "Field", null],
      ["PATCH", `/companies/${C}/units/u1`, "Field ops", '"2"'],
    ]);
    expect(writes.slice(0, 2).every((call) => call.key)).toBe(true);
  });

  it("archive / restore with the company ETag; deletion checks the typed name first", async () => {
    const api = companyApi((call) => (call.method === "POST" ? json({ id: C, revision: 5 }) : null));
    const repo = createApiCompanyRepository(api.client);
    await repo.archive(C);
    await repo.restore(C);
    await expect(repo.remove(C, "Other", "pw")).rejects.toMatchObject({ code: "invalid" });
    await repo.remove(C, " Araxis ", "pw");
    expect(api.calls.filter((call) => call.method === "POST").map((call) => [call.path, call.ifMatch, call.body])).toEqual([
      [`/companies/${C}/archive`, '"c-4"', {}],
      [`/companies/${C}/restore`, '"c-4"', {}],
      [`/companies/${C}/delete`, '"c-4"', { password: "pw" }],
    ]);
  });

  it("modules: resources, knowledge, cases, audit, exports and reports from the context operations", async () => {
    const R = "/companies/c1/contexts/s-root";
    const api = companyApi((call) => {
      const p = call.path;
      if (p === R + "/resources") return json({ items: [{ id: "r1", title: "Laptop 7", description: "IT shelf", spaceId: C, scopeId: ROOT, state: "ACTIVE", revision: 1, createdAt: "x", updatedAt: "x" }], nextCursor: null });
      if (p.endsWith("/resources")) return json({ items: [], nextCursor: null });
      if (p === R + "/resources/r1/allocations") return json({ items: [{ id: "al1", resourceId: "r1", member: { accessId: "m1", generation: 1 }, startAt: "2020-01-01T00:00:00Z", endAt: "2999-01-01T00:00:00Z", state: "ALLOCATED", endedAt: null, revision: 1 }], nextCursor: null });
      if (p === R + "/knowledge/folders") return json({ items: [{ id: "f1", title: "HR", parentId: null, archived: false }], nextCursor: null });
      if (p === R + "/knowledge/documents") return json({ items: [{ id: "d9", folderId: "f1", title: "Leave policy", description: "How leave works", archived: false, publishedVersionId: "v2", updatedAt: "2026-11-01T00:00:00Z" }], nextCursor: null });
      if (p === R + "/knowledge/documents/d9") return json({ id: "d9", folderId: "f1", title: "Leave policy", description: null, archived: false, publishedVersionId: "v2", updatedAt: "2026-11-01T00:00:00Z" });
      if (p === R + "/knowledge/documents/d9/versions")
        return json({ items: [{ id: "v1", publishedAt: "2026-10-01T00:00:00Z", mimeType: "text/plain", filename: "a.txt", actualSize: 4, description: "first" }, { id: "v2", publishedAt: "2026-11-01T00:00:00Z", mimeType: "text/plain", filename: "a.txt", actualSize: 4, description: "second" }], nextCursor: null });
      if (p === R + "/knowledge/documents/d9/versions/v2/download") return new Response("Body", { status: 200, headers: { "Content-Type": "application/octet-stream" } });
      if (p === R + "/audit") return json({ items: [{ id: "au1", actorDisplayName: "Mehran", actorId: "a", action: "company.export.publish", resourceId: "e1", occurredAt: "x" }, { id: "au2", actorDisplayName: null, actorId: "b", action: "company.department.create", resourceId: null, occurredAt: "y" }], nextCursor: null });
      if (p === R + "/exports" && call.method === "GET") return json({ items: [{ id: "e1", scopeId: ROOT, state: "PUBLISHED", publishedAt: "z", downloadAvailable: false }], nextCursor: null });
      if (p === R + "/exports") return new Response("a,b", { status: 200, headers: { "Content-Type": "text/csv", "X-Export-Id": "e2" } });
      if (p.endsWith("/reports/operations")) return p.includes("s-d2") ? err(403) : json({ basis: "CURRENT", memberCount: 4, availableMinutes: 600 });
      if (p === R + "/employee-cases/k1") return json({ id: "k1", subject: { accessId: "m2", generation: 1, displayName: "S" }, revision: 2 });
      if (p === R + "/employee-cases/k1/entries" && call.method === "POST")
        return json({ entry: {}, case: { id: "k1", author: { displayName: "HR" }, subject: { accessId: "m2", displayName: "S" }, reviewer: { displayName: "Lead" }, reason: "Late", evidence: "Log", state: "OPEN", createdAt: "x", revision: 3 } }, 201);
      if (p === R + "/employee-cases/k1/entries") return json({ items: [{ kind: "RESPONSE", body: "Sorry", createdAt: "x" }], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    expect(await repo.resources(C)).toMatchObject([{ id: "r1", name: "Laptop 7", status: "assigned", assigneeName: "Mehran Raeeszade", note: "IT shelf", tag: "" }]);
    expect(await repo.kbFolders(C)).toEqual([{ id: "f1", name: "HR", parentId: null, restricted: false, pages: 1 }]);
    expect(await repo.kbPage(C, "d9")).toMatchObject({ title: "Leave policy", version: 2, body: "Body", files: [], versions: [{ version: 1, note: "first" }, { version: 2, note: "second" }] });
    expect(await repo.kbSearch(C, "leave")).toMatchObject([{ pageId: "d9", folderName: "HR", snippet: "How leave works" }]);
    expect((await repo.audit(C)).map((row) => [row.who, row.kind])).toEqual([["Mehran", "export"], ["", null]]);
    expect(await repo.exports(C)).toMatchObject([{ id: "e1", report: null, status: "expired" }]);
    const made = await repo.requestExport(C, "headcount", "csv");
    expect([made.id, made.file?.name, await made.file?.blob.text()]).toEqual(["e2", "Araxis-headcount-e2.csv", "a,b"]);
    await expect(repo.requestExport(C, "goals", "csv")).rejects.toMatchObject({ code: "unsupported" });
    expect((await repo.reports(C, null)).map((report) => [report.id, report.series])).toEqual([
      ["headcount", [{ label: "D1", value: 4 }]],
      ["capacity", [{ label: "D1", value: 10 }]],
    ]);
    expect(await repo.respondCorrective(C, "m2", "k1", "Sorry")).toMatchObject({ status: "responded", response: "Sorry", openedBy: "HR", visibleTo: "Lead" });
    const entry = api.calls.find((call) => call.method === "POST" && call.path.endsWith("/entries"))!;
    expect([entry.ifMatch, entry.body.kind]).toEqual(['"2"', "RESPONSE"]);
    expect(api.calls.find((call) => call.method === "POST" && call.path.endsWith("/exports"))!.body).toMatchObject({ dataset: "OPERATIONS", format: "CSV" });
  });

  it("refuses unmapped and owner-decision modules without a request (no mock fallback, no proof bypass)", async () => {
    const api = fakeApi(() => err(500));
    const repo = createApiCompanyRepository(api.client);
    // Contract gaps (Session 4): no request, an explicit reason.
    for (const call of [() => repo.markNotReceived(C, "r1", "note"), () => repo.chains(C), () => repo.effectivePolicies(C, "d1")])
      await expect(call()).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("Companies API:") });
    expect(api.calls).toEqual([]);
  });
});

/* Company stabilization CO-01…CO-06 + Leave (company-workspace-audit.md). */
describe("live Companies repository — stabilization", () => {
  // In a child without a seat the server answers access/me with the inherited root seat (same accessId, ADR 0034).
  const inherited = (call: FakeCall, parts: string[]) => (call.method === "GET" && parts[2] === "contexts" && parts[3] === "s-d2" && parts[4] === "access" ? json(ME) : null);

  it("CO-06: an inherited access/me answer is not a department of mine; CO-05: settings.manage opens Settings, lifecycle stays Owner", async () => {
    const repo = createApiCompanyRepository(companyApi(inherited).client);
    const access = await repo.access(C);
    if (access.status !== "ok") throw new Error(access.status);
    expect(access.myDepartmentIds).toEqual(["d1"]);
    const orgAdmin = companyCapabilitiesOf({ accessId: "m9", actorId: "a-m9", role: "ORG_ADMIN", generation: 1, capabilities: ["settings.manage", "directory.read"] }, []);
    expect(orgAdmin).toMatchObject({ openSettings: true, lifecycle: false, dissolve: false });
    expect(orgAdmin.modules.settings).toBe(true);
    // BE-11: an Org Admin is served custody.archive (archive/restore) but never custody.dissolve (permanent delete is Owner-only, GD-26).
    const orgAdminArchive = companyCapabilitiesOf({ accessId: "m9", actorId: "a-m9", role: "ORG_ADMIN", generation: 1, capabilities: ["settings.manage", "custody.archive"] }, []);
    expect(orgAdminArchive).toMatchObject({ lifecycle: true, dissolve: false });
    const owner = companyCapabilitiesOf({ accessId: "m9", actorId: "a-m9", role: "OWNER", generation: 1, capabilities: ["custody.archive", "custody.dissolve"] }, []);
    expect(owner).toMatchObject({ lifecycle: true, dissolve: true });
    const member = companyCapabilitiesOf({ accessId: "m9", actorId: "a-m9", role: "MEMBER", generation: 1, capabilities: ["directory.read"] }, []);
    expect(member).toMatchObject({ openSettings: false, lifecycle: false, manageFinanceSettings: false });
    // A Dept Manager reaches the departmental finance / approval-chain tabs only: never the general Company Settings.
    const manager = companyCapabilitiesOf({ accessId: "m9", actorId: "a-m9", role: "DEPT_MANAGER", generation: 1, capabilities: ["directory.read"] }, ["d1"]);
    expect(manager).toMatchObject({ openSettings: false, lifecycle: false, manageFinanceSettings: true, allDepartments: false, managedDepartmentIds: ["d1"] });
    expect(manager.modules.settings).toBe(true);
    expect(orgAdmin.manageFinanceSettings).toBe(true);
  });

  it("CO-01: People lists ACTIVE members without a staff profile (roster name / role, seat departments, nothing invented); no edit without a profile", async () => {
    const row = { profileId: "p2", member: { accessId: "m2", displayName: "Sara" }, position: "Designer", workStatus: "ACTIVE", workEmail: "s@x.io", workPhone: null, workHours: null, workLocation: null };
    const api = companyApi((call, parts) => {
      if (call.method !== "GET" || parts[2] !== "contexts") return null;
      if (parts[4] === "directory") return json({ items: parts[3] === ROOT ? [row] : [], nextCursor: null });
      if (parts[4] === "staff-profiles") return json({ items: [], nextCursor: null });
      if (parts[4] === "members" && parts[3] === ROOT)
        return json({ items: [{ ...member("m1", "Mehran"), role: "OWNER", memberRole: "ORG_ADMIN" }, member("m2", "Sara"), member("m3", "Gone", "LEFT"), member("m4", "Nima")], nextCursor: null });
      if (parts[4] === "members" && parts[3] === "s-d1") return json({ items: [{ ...member("d1-m4", "Nima"), scopeId: "s-d1", actorId: "a-m4" }], nextCursor: null });
      if (parts[4] === "members" && parts[3] === "s-u1") return json({ items: [], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    const people = await repo.staff(C, "owner");
    expect(people.map((p) => [p.id, p.role, p.position, p.hasProfile ?? true, p.departmentIds])).toEqual([
      ["m2", "member", "Designer", true, []],
      ["m1", "owner", "", false, []],
      ["m4", "member", "", false, ["d1"]],
    ]);
    expect(people.find((p) => p.id === "m4")).toMatchObject({ email: "", phone: null, supervisorId: null, status: "active" });
    await expect(repo.updateWorkProfile(C, "m4", { position: "x", location: "", workHours: "", phone: null })).rejects.toMatchObject({ code: "not-found" });
    expect(api.writes()).toEqual([]);
  });

  it("CO-02: goals skip a department without a seat (no request there); an unexpected failure is not swallowed", async () => {
    let failing = false;
    const api = companyApi((call, parts) => {
      const answer = inherited(call, parts);
      if (answer) return answer;
      if (call.method === "GET" && parts[2] === "contexts" && parts[4] === "goals") return failing && parts[3] === "s-d1" ? err(500) : json({ items: [], nextCursor: null });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await expect(repo.goals(C)).resolves.toEqual([]);
    expect(api.calls.filter((call) => call.path.endsWith("/goals")).map((call) => call.path.split("/")[4])).toEqual([ROOT, "s-d1"]);
    failing = true;
    await expect(repo.goals(C)).rejects.toBeTruthy();
  });

  it("CO-04: attach candidates are read in the chosen department; none chosen → invalid, no request; a refusal stays a refusal", async () => {
    const api = companyApi((call, parts) => {
      if (parts[4] !== "association-candidates") return null;
      return parts[3] === "s-d1" ? json({ items: [{ kind: "PROJECT", sourceId: "p1", title: "Apollo" }] }) : err(404);
    });
    const repo = createApiCompanyRepository(api.client);
    await expect(repo.attachCandidates(C, "d1")).resolves.toEqual([{ id: "PROJECT:p1", kind: "project", name: "Apollo", ownerName: "" }]);
    await expect(repo.attachCandidates(C, "d2")).rejects.toMatchObject({ code: "not-found" });
    const before = api.calls.length;
    await expect(repo.attachCandidates(C, "")).rejects.toMatchObject({ code: "invalid" });
    expect(api.calls).toHaveLength(before);
    expect(api.calls.filter((call) => call.path.endsWith("/association-candidates")).map((call) => call.path.split("/")[4])).toEqual(["s-d1", "s-d2"]);
  });

  it("CO-04: an attach request proposed into a department is found there for cancel (revoke in that context, target = association id)", async () => {
    const row = { id: "as1", kind: "PROJECT", sourceId: "p1", state: "PENDING", revision: 3, createdAt: "x" };
    const api = companyApi((call, parts) => {
      if (call.method === "GET" && parts[4] === "associations") return json({ items: parts[3] === "s-d1" ? [row] : [], nextCursor: null });
      if (call.method === "POST" && parts[7] === "revoke") return json({ ...row, state: "REVOKED", revision: 4 });
      return null;
    });
    const repo = createApiCompanyRepository(api.client);
    await repo.cancelAttach(C, "as1");
    expect(api.calls.filter((call) => call.method === "POST").map((call) => [call.path, call.ifMatch, call.body.side])).toEqual([[`/companies/${C}/contexts/s-d1/associations/PROJECT/as1/revoke`, "\"3\"", "COMPANY"]]);
    await expect(repo.cancelAttach(C, "missing")).rejects.toMatchObject({ code: "not-found" });
  });

  it("Leave: POST the company context leave with my own seat revision; a server refusal (Owner) is reported", async () => {
    let refuse = false;
    const api = companyApi((call, parts) => (call.method === "POST" && parts[4] === "leave" ? (refuse ? err(409) : json({ id: "m1", revision: 2 })) : null));
    const repo = createApiCompanyRepository(api.client);
    await repo.leave(C);
    expect(api.calls.filter((call) => call.method === "POST").map((call) => [call.path, call.ifMatch])).toEqual([[`/companies/${C}/contexts/${ROOT}/leave`, '"1"']]);
    refuse = true;
    await expect(repo.leave(C)).rejects.toMatchObject({ code: "conflict" });
  });
});
