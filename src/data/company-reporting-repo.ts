/*
 * P06-D · CO-13 reporting (live only). Every method is optional on CompanyRepository and reported as "unsupported"
 * in demo mode, never faked. Each method addresses one reporting context: `departmentId` is the department / unit
 * id, or null for the company root.
 *
 * Backend rules the types reflect (read from its source): every reporting operation needs `manage`: an Owner or
 * Org Admin, or a Dept Manager inside their own department (never at the root); members and outsiders are refused.
 * A report window is `fromDate < toDate`, at most 93 days; the KPI / analytics range is `from < to` instants, at
 * most 366 days. An export is built and returned INLINE by the request that creates it (CSV or JSON); the server
 * keeps no artifact, so its history and detail only ever say PUBLISHED with `downloadAvailable: false`. The audit
 * read is a cursor page with no server-side filter. A KPI observation is OBSERVED evidence recorded by a manager:
 * its period must end in the past, `value` is an exact decimal string, and it can never be edited or removed.
 */

export const REPORT_WINDOW_MAX_DAYS = 93;
export const REPORT_RANGE_MAX_DAYS = 366;
export const KPI_METRIC_MAX = 100;
export const KPI_SOURCE_MAX = 300;
export const KPI_UNIT_MAX = 80;
/** The contract's exact decimal: optional sign, up to 18 integer digits, up to 4 decimals. */
export const KPI_VALUE_PATTERN = /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,4})?$/;

export const REPORTING_DATASETS = ["OPERATIONS", "FINANCE", "PORTFOLIO", "KNOWLEDGE", "AUDIT"] as const;
export type ReportingDataset = (typeof REPORTING_DATASETS)[number];
export const REPORTING_FORMATS = ["CSV", "JSON"] as const;
export type ReportingFormat = (typeof REPORTING_FORMATS)[number];

export interface ReportingContext {
  /** Department / unit id, or null for the company root. */
  departmentId: string | null;
  name: string;
  /** True when this caller may read reports here (the server decides again on every call). */
  manages: boolean;
}

/** Local calendar days of a report window (`fromDate < toDate`, at most 93 days apart). */
export interface ReportingWindow {
  fromDate: string;
  toDate: string;
  timezone: string;
}

/** ISO instants of a KPI / analytics range (`from < to`, at most 366 days apart). */
export interface ReportingRange {
  from: string;
  to: string;
}

export interface ReportingPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Everything the operations report serves. */
export interface OperationsFigures {
  generatedAt: string;
  fromDate: string;
  toDate: string;
  timezone: string;
  basis: string;
  memberCount: number;
  profileCount: number;
  knownCapacityDays: number;
  unknownCapacityDays: number;
  availableMinutes: number;
  resourceCount: number;
  activeAllocationCount: number;
}

/** One row of the export history: the server's only states are PUBLISHED and "no download". */
export interface ExportPublication {
  id: string;
  departmentId: string | null;
  state: "published";
  publishedAt: string;
  /** Always false in the contract: the file exists only in the response that created it. */
  downloadAvailable: boolean;
}

export interface ReportingExportInput {
  dataset: ReportingDataset;
  format: ReportingFormat;
  window: ReportingWindow;
}

export interface ReportingExportResult {
  /** The server's `X-Export-Id` (null if it did not send one). */
  exportId: string | null;
  dataset: ReportingDataset;
  format: ReportingFormat;
  /** The detail read of that export, or null when it could not be read back. */
  publication: ExportPublication | null;
  file: { blob: Blob; name: string };
}

export type AuditKind = "export" | "report" | "policy" | "file" | "approval" | "ownership" | "other";

export interface ReportingAuditEvent {
  id: string;
  at: string;
  actorId: string;
  /** Null when the server names no actor. */
  who: string | null;
  action: string;
  /** The resource id the event names, or null. */
  subject: string | null;
  kind: AuditKind;
}

export interface DepartmentAnalytics {
  scopeId: string;
  from: string;
  to: string;
  snapshotAt: string;
  goals: number;
  kpiObservations: number;
  approvalThroughput: { approved: number; rejected: number; canceled: number };
  activeMembers: number;
  units: number;
  resources: number;
  transfers: number;
  reviewCompletion: { submitted: number; completed: number; total: number };
  /** The server states work evidence is unknown (never invented); finance lives in its own authorised report. */
  workEvidence: "unknown";
  financeEvidence: "separate-report";
  privateContentIncluded: false;
}

export interface KpiObservation {
  id: string;
  metric: string;
  source: string;
  unit: string;
  /** Exact decimal string as stored (four decimals). */
  value: string;
  periodStart: string;
  periodEnd: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  recordedByActorId: string;
}

export interface NewKpiObservationInput {
  /** Resource id AND Idempotency-Key: a retry of the same input replays the same request. */
  actionId: string;
  metric: string;
  source: string;
  unit: string;
  value: string;
  periodStart: string;
  periodEnd: string;
}

/** Why a KPI input cannot be sent (the key of `CompanyReporting.kpi.errors`), or null when it can. */
export function kpiProblem(input: Omit<NewKpiObservationInput, "actionId">, now: number = Date.now()): string | null {
  if (!input.metric.trim()) return "metric-required";
  if (input.metric.trim().length > KPI_METRIC_MAX) return "metric-too-long";
  if (!input.source.trim()) return "source-required";
  if (input.source.trim().length > KPI_SOURCE_MAX) return "source-too-long";
  if (!input.unit.trim()) return "unit-required";
  if (input.unit.trim().length > KPI_UNIT_MAX) return "unit-too-long";
  if (!KPI_VALUE_PATTERN.test(input.value.trim())) return "value-invalid";
  const start = Date.parse(input.periodStart);
  const end = Date.parse(input.periodEnd);
  if (Number.isNaN(start) || Number.isNaN(end)) return "period-required";
  if (start >= end) return "period-order";
  if (end > now) return "period-future";
  return null;
}

export interface ReportingFlowRepository {
  reportingContexts(id: string): Promise<ReportingContext[]>;
  reportingOperations(id: string, departmentId: string | null, window: ReportingWindow): Promise<OperationsFigures>;
  reportingExports(id: string, departmentId: string | null, after?: string): Promise<ReportingPage<ExportPublication>>;
  reportingExport(id: string, departmentId: string | null, exportId: string): Promise<ExportPublication>;
  requestReportingExport(id: string, departmentId: string | null, input: ReportingExportInput): Promise<ReportingExportResult>;
  reportingAudit(id: string, departmentId: string | null, after?: string): Promise<ReportingPage<ReportingAuditEvent>>;
  reportingAnalytics(id: string, departmentId: string | null, range: ReportingRange): Promise<DepartmentAnalytics>;
  reportingKpiObservations(id: string, departmentId: string | null, range: ReportingRange, after?: string): Promise<ReportingPage<KpiObservation>>;
  recordKpiObservation(id: string, departmentId: string | null, input: NewKpiObservationInput): Promise<KpiObservation>;
}
