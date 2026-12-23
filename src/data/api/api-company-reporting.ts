import { type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import {
  kpiProblem,
  REPORT_RANGE_MAX_DAYS,
  REPORT_WINDOW_MAX_DAYS,
  type AuditKind,
  type DepartmentAnalytics,
  type ExportPublication,
  type KpiObservation,
  type OperationsFigures,
  type ReportingAuditEvent,
  type ReportingContext,
  type ReportingFlowRepository,
  type ReportingRange,
  type ReportingWindow,
} from "../company-reporting-repo";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { invalid, mapErrors } from "./api-shared";

/*
 * P06-D · CO-13 live adapter: operations report, exports (history, detail, create), audit, department analytics and
 * KPI observations per reporting context (company root or one department / unit).
 *
 * What the Backend allows (read from its source): all eight operations need `manage` (Owner / Org Admin anywhere, a
 * Dept Manager inside their own department, never at the root); the server decides again on every call. An export
 * is built from what the requester may read and returned in the same response (header `X-Export-Id`); nothing is
 * stored, so the history and detail say PUBLISHED and `downloadAvailable: false` and the Client offers no later
 * download. The audit read has only a cursor (no filter, no date range); one page is read per call. A KPI
 * observation is immutable evidence: no edit, no delete; its period must end in the past; the same Idempotency-Key
 * replays the same result. A 409 on an export means a project source changed while it was built; reads that hit 429
 * wait Retry-After once, writes are never replayed on a throttle.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<P extends keyof paths, M extends "get" | "post"> = ResponseDataIn<paths, P, M>;
type ApiAudit = Data<`${X}/audit`, "get">["items"][number];
type ApiKpi = Data<`${X}/reports/kpi-observations`, "get">["items"][number];
type ApiPublication = Data<`${X}/exports/{exportId}`, "get">;

const PAGE = 50;
const SCOPES_TTL_MS = 30_000;
const MAX_WAIT_MS = 10_000;
const DAY_MS = 86_400_000;

const manages = (scope: FinanceScope) => scope.meRoles.some((role) => role === "OWNER" || role === "ORG_ADMIN" || (scope.departmentId !== null && role === "DEPT_MANAGER"));

/** Audit actions grouped into the screen's filters; anything else is "other". */
export function auditKind(action: string): AuditKind {
  if (action.startsWith("company.export")) return "export";
  if (action.startsWith("company.report")) return "report";
  if (action.startsWith("company.policy")) return "policy";
  if (/^company\.(employee\.case|case\.|profile|knowledge\.file|finance\.receipt)/.test(action)) return "file";
  if (/^company\.(financial|finance|expense|reimbursement|payment|acknowledgement|budget|commitment)/.test(action)) return "approval";
  if (/^company\.(membership|ownership|custody|handover|archive|restore|delete)/.test(action)) return "ownership";
  return "other";
}

/** The Backend's public reasons for this area; undefined when the error names none (older Backends: bare status). */
function publicReason(error: unknown): RepositoryError | undefined {
  if (!(error instanceof ApiHttpError)) return undefined;
  const codes = apiReasonCodes(error);
  if (codes.includes("SENSITIVE_ERASURE_DISPOSITION_REQUIRED")) return new RepositoryError("conflict", "held");
  if (codes.includes("FUTURE_OBSERVATION_FORBIDDEN")) return new RepositoryError("invalid", "kpi-future");
  if (codes.includes("PORTFOLIO_SOURCE_CHANGED")) return new RepositoryError("conflict", "source-changed");
  return undefined;
}

/** Maps a refused write to the seam's error; `conflict` names what a bare 409 means for that operation. */
function reasoned<T>(call: () => Promise<T>, conflict: string): Promise<T> {
  return mapErrors(async () => {
    try {
      return await call();
    } catch (error) {
      const named = publicReason(error);
      if (named) throw named;
      if (error instanceof ApiHttpError) {
        if (error.status === 409) throw new RepositoryError("conflict", conflict);
        if (error.status === 413) throw new RepositoryError("invalid", "too-large");
        if (error.status === 429) throw new RepositoryError("conflict", "busy");
        if (error.status === 503) throw new RepositoryError("conflict", "unavailable");
      }
      throw error;
    }
  });
}

const throttled = (error: unknown): number | null => (error instanceof ApiHttpError && error.status === 429 ? Math.min(error.retryAfter ?? 2, MAX_WAIT_MS / 1000) * 1000 : null);

/** A read waits Retry-After once on 429. */
async function read<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const wait = throttled(error);
    if (wait === null) throw publicReason(error) ?? error;
    await new Promise((resolve) => setTimeout(resolve, wait));
    return call();
  }
}

const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;

function checkWindow(window: ReportingWindow) {
  const span = days(window.fromDate, window.toDate);
  if (!(span > 0) || span > REPORT_WINDOW_MAX_DAYS || !window.timezone) invalid("window-invalid");
}
function checkRange(range: ReportingRange) {
  const span = days(range.from, range.to);
  if (!(span > 0) || span > REPORT_RANGE_MAX_DAYS) invalid("range-invalid");
}

export function createCompanyReporting(api: Client, scopesOf: (id: string) => Promise<FinanceScope[]>): Partial<CompanyRepository> {
  const memo = new Map<string, { at: number; scopes: Promise<FinanceScope[]> }>();
  const scopes = (id: string): Promise<FinanceScope[]> => {
    const hit = memo.get(id);
    if (hit && Date.now() - hit.at < SCOPES_TTL_MS) return hit.scopes;
    const next = scopesOf(id);
    memo.set(id, { at: Date.now(), scopes: next });
    next.catch(() => memo.delete(id));
    return next;
  };
  /** The context's scope; a caller who may not manage it is refused here, without a request. */
  const scopeFor = async (id: string, departmentId: string | null): Promise<FinanceScope> => {
    const scope = (await scopes(id)).find((entry) => entry.departmentId === (departmentId || null));
    if (!scope || !manages(scope)) throw new RepositoryError("forbidden", "Not allowed");
    return scope;
  };

  const toPublication = (row: ApiPublication, scope: FinanceScope): ExportPublication => ({
    id: row.id,
    departmentId: scope.departmentId,
    state: "published",
    publishedAt: row.publishedAt,
    downloadAvailable: row.downloadAvailable,
  });
  const toAudit = (row: ApiAudit): ReportingAuditEvent => ({
    id: row.id,
    at: row.occurredAt,
    actorId: row.actorId,
    who: row.actorDisplayName ?? null,
    action: row.action,
    subject: row.resourceId,
    kind: auditKind(row.action),
  });
  const toKpi = (row: ApiKpi): KpiObservation => ({
    id: row.id,
    metric: row.metric,
    source: row.source,
    unit: row.unit,
    value: row.value,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    recordedByActorId: row.recordedByActorId,
  });

  const repo: ReportingFlowRepository = {
    reportingContexts: (id) =>
      mapErrors(async (): Promise<ReportingContext[]> => (await scopes(id)).map((scope) => ({ departmentId: scope.departmentId, name: scope.name, manages: manages(scope) }))),

    // GET reports/operations: every figure the contract serves.
    reportingOperations: (id, departmentId, window) =>
      mapErrors(async (): Promise<OperationsFigures> => {
        checkWindow(window);
        const scope = await scopeFor(id, departmentId);
        const { data } = await read(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/reports/operations", { path: { id, scopeId: scope.scopeId }, query: window }));
        return {
          generatedAt: data.generatedAt,
          fromDate: data.fromDate,
          toDate: data.toDate,
          timezone: data.timezone,
          basis: data.basis,
          memberCount: data.memberCount,
          profileCount: data.profileCount,
          knownCapacityDays: data.knownCapacityDays,
          unknownCapacityDays: data.unknownCapacityDays,
          availableMinutes: data.availableMinutes,
          resourceCount: data.resourceCount,
          activeAllocationCount: data.activeAllocationCount,
        };
      }),

    // GET exports: one cursor page of the history.
    reportingExports: (id, departmentId, after) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await read(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/exports", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } }));
        return { items: data.items.map((row) => toPublication(row, scope)), nextCursor: data.nextCursor };
      }),

    // GET exports/{exportId}: the server's own status of one export.
    reportingExport: (id, departmentId, exportId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await read(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/exports/{exportId}", { path: { id, scopeId: scope.scopeId, exportId } }));
        return toPublication(data, scope);
      }),

    // POST exports: the file is the response; the detail is then read back so the status shown is the server's.
    requestReportingExport: (id, departmentId, input) =>
      reasoned(async () => {
        checkWindow(input.window);
        const scope = await scopeFor(id, departmentId);
        const result = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/exports", {
          path: { id, scopeId: scope.scopeId },
          body: { ...input.window, dataset: input.dataset, format: input.format },
        });
        const raw: unknown = result.data;
        const exportId = result.headers.get("X-Export-Id");
        // CSV arrives as the server's bytes; JSON is parsed by the transport, so it is serialised again.
        const blob = raw instanceof Blob ? raw : new Blob([JSON.stringify(raw, null, 2)], { type: "application/json" });
        const publication = exportId
          ? await api
              .request("get", "/api/v1/companies/{id}/contexts/{scopeId}/exports/{exportId}", { path: { id, scopeId: scope.scopeId, exportId } })
              .then(({ data }) => toPublication(data, scope), () => null)
          : null;
        const extension = input.format === "CSV" ? "csv" : "json";
        return {
          exportId,
          dataset: input.dataset,
          format: input.format,
          publication,
          file: { blob, name: `${scope.name}-${input.dataset.toLowerCase()}${exportId ? `-${exportId}` : ""}.${extension}` },
        };
      }, "source-changed"),

    // GET audit: one cursor page (the contract has no filter or range).
    reportingAudit: (id, departmentId, after) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await read(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/audit", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } }));
        return { items: data.items.map(toAudit), nextCursor: data.nextCursor };
      }),

    // GET reports/department-analytics: counts as served; unknown stays unknown.
    reportingAnalytics: (id, departmentId, range) =>
      mapErrors(async (): Promise<DepartmentAnalytics> => {
        checkRange(range);
        const scope = await scopeFor(id, departmentId);
        const { data } = await read(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/reports/department-analytics", { path: { id, scopeId: scope.scopeId }, query: range }));
        return {
          scopeId: data.scopeId,
          from: data.from,
          to: data.to,
          snapshotAt: data.snapshotAt,
          goals: data.goals,
          kpiObservations: data.kpiObservations,
          approvalThroughput: data.approvalThroughput,
          activeMembers: data.activeMembers,
          units: data.units,
          resources: data.resources,
          transfers: data.transfers,
          reviewCompletion: data.reviewCompletion,
          workEvidence: "unknown",
          financeEvidence: "separate-report",
          privateContentIncluded: false,
        };
      }),

    // GET reports/kpi-observations: one cursor page inside the range.
    reportingKpiObservations: (id, departmentId, range, after) =>
      mapErrors(async () => {
        checkRange(range);
        const scope = await scopeFor(id, departmentId);
        const { data } = await read(() =>
          api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/reports/kpi-observations", { path: { id, scopeId: scope.scopeId }, query: { ...range, limit: PAGE, after } }),
        );
        return { items: data.items.map(toKpi), nextCursor: data.nextCursor };
      }),

    // POST reports/kpi-observations: validated like the server; one actionId = resource id + Idempotency-Key.
    recordKpiObservation: (id, departmentId, input) =>
      reasoned(async () => {
        const problem = kpiProblem(input);
        if (problem) invalid(problem);
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/reports/kpi-observations", {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": input.actionId },
          body: {
            id: input.actionId,
            metric: input.metric.trim(),
            source: input.source.trim(),
            unit: input.unit.trim(),
            value: input.value.trim(),
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
          },
        });
        return toKpi(data);
      }, "kpi-conflict"),
  };
  return repo;
}
