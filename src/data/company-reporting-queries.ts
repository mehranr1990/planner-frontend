"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type {
  DepartmentAnalytics,
  ExportPublication,
  KpiObservation,
  NewKpiObservationInput,
  OperationsFigures,
  ReportingAuditEvent,
  ReportingContext,
  ReportingExportInput,
  ReportingExportResult,
  ReportingPage,
  ReportingRange,
  ReportingWindow,
} from "./company-reporting-repo";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import { afterHydration } from "./queries";
import { RepositoryError } from "./repositories";

/*
 * P06-D · CO-13 hooks. One query per reporting context and window; lists are cursor pages ("Load more", never a
 * silent full read). Nothing refetches on focus (the Backend throttles reads); a writer refreshes the company's
 * queries when it settles. A refusal (403 / 404) is not retried.
 */

const scopeKey = (departmentId: string | null) => departmentId ?? "root";
const refusal = (error: unknown) => error instanceof RepositoryError && ["forbidden", "not-found", "unsupported", "invalid"].includes(error.code);

function need<K extends keyof CompanyRepository>(repo: CompanyRepository, name: K): NonNullable<CompanyRepository[K]> {
  const method = repo[name];
  if (!method) throw new RepositoryError("unsupported", "not-available");
  return method as NonNullable<CompanyRepository[K]>;
}

const options = {
  refetchOnWindowFocus: false,
  retry: (count: number, error: unknown) => !refusal(error) && count < 2,
} as const;

/** True when this data source serves the CO-13 reporting flow (live mode; the demo store does not). */
export function useReportingFlowAvailable(): boolean {
  return Boolean(useCompanyRepository().reportingContexts);
}

export function useReportingContexts(id: string) {
  const repo = useCompanyRepository();
  const hydrated = useIsClient();
  return afterHydration(
    useQuery<ReportingContext[]>({ queryKey: companyKeys.item(id, "rp", "contexts"), queryFn: () => need(repo, "reportingContexts")(id), ...options, enabled: hydrated }),
    hydrated,
  );
}

export function useReportingOperations(id: string, departmentId: string | null, window: ReportingWindow, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<OperationsFigures>({
    queryKey: companyKeys.item(id, "rp", "operations", scopeKey(departmentId), window.fromDate, window.toDate, window.timezone),
    queryFn: () => need(repo, "reportingOperations")(id, departmentId, window),
    ...options,
    enabled,
  });
}

export function useReportingAnalytics(id: string, departmentId: string | null, range: ReportingRange, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<DepartmentAnalytics>({
    queryKey: companyKeys.item(id, "rp", "analytics", scopeKey(departmentId), range.from, range.to),
    queryFn: () => need(repo, "reportingAnalytics")(id, departmentId, range),
    ...options,
    enabled,
  });
}

export function useReportingExports(id: string, departmentId: string | null, enabled = true) {
  const repo = useCompanyRepository();
  return useInfiniteQuery<ReportingPage<ExportPublication>, Error, { pages: ReportingPage<ExportPublication>[] }, readonly unknown[], string | undefined>({
    queryKey: companyKeys.item(id, "rp", "exports", scopeKey(departmentId)),
    queryFn: ({ pageParam }) => need(repo, "reportingExports")(id, departmentId, pageParam),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...options,
    enabled,
  });
}

/** The server's own status of one export; read on demand (`enabled`), not polled: the contract has one state. */
export function useReportingExport(id: string, departmentId: string | null, exportId: string, enabled: boolean) {
  const repo = useCompanyRepository();
  return useQuery<ExportPublication>({
    queryKey: companyKeys.item(id, "rp", "export", scopeKey(departmentId), exportId),
    queryFn: () => need(repo, "reportingExport")(id, departmentId, exportId),
    ...options,
    staleTime: 0,
    enabled,
  });
}

export function useReportingAudit(id: string, departmentId: string | null, enabled = true) {
  const repo = useCompanyRepository();
  return useInfiniteQuery<ReportingPage<ReportingAuditEvent>, Error, { pages: ReportingPage<ReportingAuditEvent>[] }, readonly unknown[], string | undefined>({
    queryKey: companyKeys.item(id, "rp", "audit", scopeKey(departmentId)),
    queryFn: ({ pageParam }) => need(repo, "reportingAudit")(id, departmentId, pageParam),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...options,
    enabled,
  });
}

export function useReportingKpiObservations(id: string, departmentId: string | null, range: ReportingRange, enabled = true) {
  const repo = useCompanyRepository();
  return useInfiniteQuery<ReportingPage<KpiObservation>, Error, { pages: ReportingPage<KpiObservation>[] }, readonly unknown[], string | undefined>({
    queryKey: companyKeys.item(id, "rp", "kpi", scopeKey(departmentId), range.from, range.to),
    queryFn: ({ pageParam }) => need(repo, "reportingKpiObservations")(id, departmentId, range, pageParam),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...options,
    enabled,
  });
}

/* ── writes (each refreshes the company's queries when it settles) ── */

export function useRequestReportingExport(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; input: ReportingExportInput }): Promise<ReportingExportResult> =>
    need(repo, "requestReportingExport")(cid, vars.departmentId, vars.input),
  );
}
export function useRecordKpiObservation(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { departmentId: string | null; input: NewKpiObservationInput }) => need(repo, "recordKpiObservation")(cid, vars.departmentId, vars.input));
}
