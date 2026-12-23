import { describe, expect, it } from "vitest";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { auditKind, createCompanyReporting } from "./api-company-reporting";
import { err, fakeApi, json, type FakeCall } from "./test-support";

/* P06-D (CO-13): paths, headers, bodies, error mapping and honesty of the reporting adapter against contract fakes. */

const C = "c1";
const ROOT = "root-scope";
const DEPT = "dept-scope";
const SALES = "sales-scope";
const scopes: FinanceScope[] = [
  { scopeId: ROOT, departmentId: null, name: "Acme", meAccessId: "m1", meGeneration: 1, meRoles: ["OWNER"] },
  { scopeId: DEPT, departmentId: "d1", name: "Ops", meAccessId: "m1", meGeneration: 1, meRoles: ["DEPT_MANAGER"] },
  { scopeId: SALES, departmentId: "d2", name: "Sales", meAccessId: "m1", meGeneration: 1, meRoles: [] },
];
const BASE = `/companies/c1/contexts/${ROOT}`;
const T0 = "2026-12-01T00:00:00.000Z";
const WINDOW = { fromDate: "2026-11-01", toDate: "2026-12-01", timezone: "Asia/Tehran" };
const RANGE = { from: "2026-01-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" };

const kpi = (over: Record<string, unknown> = {}) => ({
  id: "k1", metric: "NPS", source: "Survey", unit: "points", value: "41.5000", periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2026-11-01T00:00:00.000Z",
  revision: 1, createdAt: T0, updatedAt: T0, recordedByActorId: "a1", evidence: "OBSERVED", ...over,
});
const operations = {
  schemaVersion: 1, spaceId: "sp", scopeId: ROOT, generatedAt: T0, ...WINDOW, basis: "CURRENT_ADMISSIONS_AND_EXPLICIT_COMPANY_PLANNING",
  memberCount: 12, profileCount: 9, knownCapacityDays: 100, unknownCapacityDays: 20, availableMinutes: 48_000, resourceCount: 7, activeAllocationCount: 3,
};

function setup(handle: (call: FakeCall, parts: string[]) => Response | null) {
  const fake = fakeApi((call, parts) => handle(call, parts) ?? json({ items: [], nextCursor: null }));
  const repo = createCompanyReporting(fake.client as unknown as Parameters<typeof createCompanyReporting>[0], async () => scopes);
  return { fake, repo: repo as Required<typeof repo> };
}

describe("P06-D · CO-13 reporting adapter", () => {
  it("contexts: manage only for Owner / Org Admin or the department's own manager", async () => {
    const { repo } = setup(() => null);
    expect(await repo.reportingContexts!(C)).toEqual([
      { departmentId: null, name: "Acme", manages: true },
      { departmentId: "d1", name: "Ops", manages: true },
      { departmentId: "d2", name: "Sales", manages: false },
    ]);
  });

  it("GET reports/operations: every figure of the contract, the window sent as the query", async () => {
    const { repo, fake } = setup((call) => (call.path === `${BASE}/reports/operations` ? json(operations) : null));
    expect(await repo.reportingOperations!(C, null, WINDOW)).toMatchObject({ memberCount: 12, profileCount: 9, knownCapacityDays: 100, unknownCapacityDays: 20, availableMinutes: 48_000, resourceCount: 7, activeAllocationCount: 3 });
    expect(fake.calls[0]!.query).toEqual(WINDOW);
  });

  it("a window that is empty or longer than 93 days is refused before any request", async () => {
    const { repo, fake } = setup(() => null);
    await expect(repo.reportingOperations!(C, null, { ...WINDOW, fromDate: "2026-12-01" })).rejects.toMatchObject({ code: "invalid", message: "window-invalid" });
    await expect(repo.reportingOperations!(C, null, { ...WINDOW, fromDate: "2026-01-01" })).rejects.toMatchObject({ message: "window-invalid" });
    expect(fake.calls).toHaveLength(0);
  });

  it("a context the caller does not manage is refused without a request; the server's 403 stays a refusal", async () => {
    const { repo, fake } = setup((call) => (call.path === `${BASE}/audit` ? err(403) : null));
    await expect(repo.reportingOperations!(C, "d2", WINDOW)).rejects.toMatchObject({ code: "forbidden" });
    expect(fake.calls).toHaveLength(0);
    await expect(repo.reportingAudit!(C, null)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("GET exports and exports/{id}: the server's state, never a download it does not offer", async () => {
    const { repo, fake } = setup((call, parts) => {
      if (call.path === `${BASE}/exports`) return json({ items: [{ id: "e1", scopeId: ROOT, state: "PUBLISHED", publishedAt: T0, downloadAvailable: false }], nextCursor: "n1" });
      if (parts.at(-2) === "exports") return json({ id: parts.at(-1), scopeId: ROOT, state: "PUBLISHED", publishedAt: T0, downloadAvailable: false });
      return null;
    });
    const page = await repo.reportingExports!(C, null, "c0");
    expect(page).toEqual({ items: [{ id: "e1", departmentId: null, state: "published", publishedAt: T0, downloadAvailable: false }], nextCursor: "n1" });
    expect(fake.calls[0]!.query).toEqual({ limit: "50", after: "c0" });
    expect(await repo.reportingExport!(C, null, "e1")).toMatchObject({ id: "e1", state: "published", downloadAvailable: false });
    await expect(repo.reportingExport!(C, "d2", "e1")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("POST exports: dataset, format and window go as the contract says; the CSV bytes and the read-back status are returned", async () => {
    const { repo, fake } = setup((call, parts) => {
      if (call.method === "POST") return new Response("a,b\n1,2\n", { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "X-Export-Id": "e9" } });
      if (parts.at(-2) === "exports") return json({ id: "e9", scopeId: ROOT, state: "PUBLISHED", publishedAt: T0, downloadAvailable: false });
      return null;
    });
    const result = await repo.requestReportingExport!(C, null, { dataset: "FINANCE", format: "CSV", window: WINDOW });
    expect(fake.calls[0]).toMatchObject({ method: "POST", path: `${BASE}/exports`, body: { ...WINDOW, dataset: "FINANCE", format: "CSV" } });
    expect(await result.file.blob.text()).toBe("a,b\n1,2\n");
    expect(result).toMatchObject({ exportId: "e9", dataset: "FINANCE", format: "CSV", publication: { id: "e9", state: "published", downloadAvailable: false } });
    expect(result.file.name).toBe("Acme-finance-e9.csv");
  });

  it("POST exports in JSON: the document is kept as served; a failed read-back leaves the publication unknown, not invented", async () => {
    const { repo } = setup((call) => {
      if (call.method === "POST") return new Response(JSON.stringify({ schemaVersion: 1, dataset: "OPERATIONS", data: { memberCount: 1 } }), { status: 200, headers: { "Content-Type": "application/json", "X-Export-Id": "e8" } });
      return err(500);
    });
    const result = await repo.requestReportingExport!(C, null, { dataset: "OPERATIONS", format: "JSON", window: WINDOW });
    expect(JSON.parse(await result.file.blob.text())).toEqual({ schemaVersion: 1, dataset: "OPERATIONS", data: { memberCount: 1 } });
    expect(result.publication).toBeNull();
    expect(result.file.name).toBe("Acme-operations-e8.json");
  });

  it("POST exports refusals: 409 source changed, 413 too large, 429 busy, 403 not allowed, nothing replayed", async () => {
    for (const [status, expected] of [[409, { code: "conflict", message: "source-changed" }], [413, { code: "invalid", message: "too-large" }], [429, { code: "conflict", message: "busy" }], [403, { code: "forbidden" }]] as const) {
      const { repo, fake } = setup(() => err(status));
      await expect(repo.requestReportingExport!(C, null, { dataset: "PORTFOLIO", format: "CSV", window: WINDOW })).rejects.toMatchObject(expected);
      expect(fake.calls).toHaveLength(1);
    }
  });

  it("GET audit: one cursor page, actor names kept and an unnamed actor stays unnamed", async () => {
    const { repo, fake } = setup((call) =>
      call.path === `${BASE}/audit`
        ? json({
            items: [
              { id: "a1", actorId: "x1", actorDisplayName: "Sara", action: "company.export.publish", resourceId: ROOT, occurredAt: T0 },
              { id: "a2", actorId: "x2", action: "company.report.finance", resourceId: null, occurredAt: T0 },
            ],
            nextCursor: "n2",
          })
        : null,
    );
    const page = await repo.reportingAudit!(C, null, "n1");
    expect(page.items.map((row) => [row.id, row.who, row.kind, row.subject])).toEqual([["a1", "Sara", "export", ROOT], ["a2", null, "report", null]]);
    expect(page.nextCursor).toBe("n2");
    expect(fake.calls[0]!.query).toEqual({ limit: "50", after: "n1" });
    expect(auditKind("company.budget.update")).toBe("approval");
    expect(auditKind("company.something.else")).toBe("other");
  });

  it("GET reports/department-analytics: counts as served; work evidence is unknown, never a number", async () => {
    const { repo, fake } = setup((call) =>
      call.path === `/companies/c1/contexts/${DEPT}/reports/department-analytics`
        ? json({
            scopeId: DEPT, from: RANGE.from, to: RANGE.to, snapshotAt: T0, goals: 4, kpiObservations: 6, approvalThroughput: { approved: 5, rejected: 1, canceled: 0 },
            activeMembers: 8, units: 2, resources: 3, transfers: 1, reviewCompletion: { submitted: 2, completed: 3, total: 6 }, workEvidence: "UNKNOWN",
            financeEvidence: "SEPARATE_AUTHORIZED_REPORT", privateContentIncluded: false,
          })
        : null,
    );
    expect(await repo.reportingAnalytics!(C, "d1", RANGE)).toMatchObject({ goals: 4, kpiObservations: 6, activeMembers: 8, workEvidence: "unknown", financeEvidence: "separate-report", reviewCompletion: { total: 6 } });
    expect(fake.calls[0]!.query).toEqual(RANGE);
    await expect(repo.reportingAnalytics!(C, "d1", { from: RANGE.from, to: "2028-01-01T00:00:00.000Z" })).rejects.toMatchObject({ message: "range-invalid" });
  });

  it("GET kpi-observations: range and cursor are the query; values stay exact strings", async () => {
    const { repo, fake } = setup((call) => (call.path === `${BASE}/reports/kpi-observations` ? json({ items: [kpi()], nextCursor: null }) : null));
    const page = await repo.reportingKpiObservations!(C, null, RANGE, "z");
    expect(page.items[0]).toMatchObject({ id: "k1", metric: "NPS", value: "41.5000", unit: "points", recordedByActorId: "a1" });
    expect(fake.calls[0]!.query).toEqual({ ...RANGE, limit: "50", after: "z" });
  });

  it("POST kpi-observations: validated like the server, one id as resource id and Idempotency-Key", async () => {
    const { repo, fake } = setup((call) => (call.method === "POST" ? json(kpi({ id: "act-1", value: "7.0000" }), 200, '"1"') : null));
    const input = { actionId: "act-1", metric: " NPS ", source: "Survey", unit: "points", value: "7", periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2026-11-01T00:00:00.000Z" };
    expect(await repo.recordKpiObservation!(C, null, input)).toMatchObject({ id: "act-1", value: "7.0000" });
    expect(fake.calls[0]).toMatchObject({ method: "POST", path: `${BASE}/reports/kpi-observations`, key: "act-1", body: { id: "act-1", metric: "NPS", value: "7" } });
    for (const [change, reason] of [
      [{ metric: " " }, "metric-required"],
      [{ value: "1.23456" }, "value-invalid"],
      [{ value: "abc" }, "value-invalid"],
      [{ unit: "" }, "unit-required"],
      [{ periodEnd: "2026-09-01T00:00:00.000Z" }, "period-order"],
      [{ periodEnd: "2999-01-01T00:00:00.000Z" }, "period-future"],
    ] as const) {
      await expect(repo.recordKpiObservation!(C, null, { ...input, ...change })).rejects.toMatchObject({ code: "invalid", message: reason });
    }
    expect(fake.calls).toHaveLength(1);
    await expect(repo.recordKpiObservation!(C, "d2", input)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("POST kpi-observations refusals: bare 409 is a conflict, 413 too many, 403 not allowed", async () => {
    const input = { actionId: "act-2", metric: "NPS", source: "Survey", unit: "points", value: "7", periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2026-11-01T00:00:00.000Z" };
    for (const [status, expected] of [[409, { code: "conflict", message: "kpi-conflict" }], [413, { message: "too-large" }], [403, { code: "forbidden" }]] as const) {
      const { repo } = setup(() => err(status));
      const failure = await repo.recordKpiObservation!(C, null, input).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(RepositoryError);
      expect(failure).toMatchObject(expected);
    }
  });

  it("public reasons: PORTFOLIO_SOURCE_CHANGED, FUTURE_OBSERVATION_FORBIDDEN and a sensitive hold are named; reads under a hold say held", async () => {
    const reason = (status: number, named: string) => json({ error: { code: named, message: "x", requestId: "6f1c2b8e-3d4a-4b5c-9d6e-7f8091a2b3c4", details: [{ path: "", code: named }] } }, status);
    const exp = { dataset: "PORTFOLIO", format: "CSV", window: WINDOW } as const;
    await expect(setup(() => reason(409, "PORTFOLIO_SOURCE_CHANGED")).repo.requestReportingExport!(C, null, exp)).rejects.toMatchObject({ code: "conflict", message: "source-changed" });
    await expect(setup(() => reason(409, "SENSITIVE_ERASURE_DISPOSITION_REQUIRED")).repo.requestReportingExport!(C, null, exp)).rejects.toMatchObject({ code: "conflict", message: "held" });
    const input = { actionId: "act-3", metric: "NPS", source: "Survey", unit: "points", value: "7", periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2026-11-01T00:00:00.000Z" };
    await expect(setup(() => reason(409, "FUTURE_OBSERVATION_FORBIDDEN")).repo.recordKpiObservation!(C, null, input)).rejects.toMatchObject({ code: "invalid", message: "kpi-future" });
    await expect(setup(() => reason(409, "SENSITIVE_ERASURE_DISPOSITION_REQUIRED")).repo.reportingAudit!(C, null)).rejects.toMatchObject({ code: "conflict", message: "held" });
  });
});
