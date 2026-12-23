import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { DepartmentAnalytics, ExportPublication, KpiObservation, OperationsFigures, ReportingAuditEvent, ReportingContext } from "@/data/company-reporting-repo";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import { APP_TIME_ZONE } from "@/lib/dates/zone";
import { clientMessages } from "@/messages/client";
import enReporting from "@/messages/en/companyReporting.json";
import faReporting from "@/messages/fa/companyReporting.json";
import { renderCompanyScreen } from "../test-utils";
import { ReportsScreen } from "./reports-screen";

/* P06-D (CO-13): the live Reports screen against a contract-shaped fake repository. */

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => resetToasts());

const T0 = "2026-12-01T10:30:00.000Z";
const operations: OperationsFigures = {
  generatedAt: T0, fromDate: "2026-11-01", toDate: "2026-12-01", timezone: "Asia/Tehran", basis: "CURRENT_ADMISSIONS_AND_EXPLICIT_COMPANY_PLANNING",
  memberCount: 12, profileCount: 9, knownCapacityDays: 100, unknownCapacityDays: 20, availableMinutes: 48_000, resourceCount: 7, activeAllocationCount: 3,
};
const analytics: DepartmentAnalytics = {
  scopeId: "s", from: T0, to: T0, snapshotAt: T0, goals: 4, kpiObservations: 6, approvalThroughput: { approved: 5, rejected: 1, canceled: 2 },
  activeMembers: 8, units: 2, resources: 3, transfers: 1, reviewCompletion: { submitted: 2, completed: 3, total: 6 }, workEvidence: "unknown", financeEvidence: "separate-report", privateContentIncluded: false,
};
const kpi = (over: Partial<KpiObservation> = {}): KpiObservation => ({
  id: "k1", metric: "Customer satisfaction", source: "Quarterly survey", unit: "points", value: "41.5000", periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2026-11-01T00:00:00.000Z",
  revision: 1, createdAt: T0, updatedAt: T0, recordedByActorId: "a1", ...over,
});
const publication = (over: Partial<ExportPublication> = {}): ExportPublication => ({ id: "e1234567-aaaa", departmentId: null, state: "published", publishedAt: T0, downloadAvailable: false, ...over });
const event = (over: Partial<ReportingAuditEvent> = {}): ReportingAuditEvent => ({ id: "a1", at: T0, actorId: "x", who: "Sara", action: "company.export.publish", subject: null, kind: "export", ...over });

interface State {
  manages?: boolean;
  contexts?: ReportingContext[];
  failOperations?: unknown;
  audit?: ReportingAuditEvent[][];
}

function reportingRepository(state: State = {}) {
  const calls = { exportRequest: vi.fn(), exportDetail: vi.fn(), record: vi.fn(), operations: vi.fn(), audit: vi.fn() };
  const kpis = [kpi()];
  const pages = state.audit ?? [[event()]];
  const repository = {
    ...createMockCompanies(),
    async reportingContexts(): Promise<ReportingContext[]> {
      return state.contexts ?? [{ departmentId: null, name: "Euroly", manages: state.manages ?? true }];
    },
    async reportingOperations(_id: string, departmentId: string | null, window: unknown) {
      calls.operations(departmentId, window);
      if (state.failOperations) throw state.failOperations;
      return operations;
    },
    async reportingAnalytics() {
      return analytics;
    },
    async reportingKpiObservations() {
      return { items: structuredClone(kpis), nextCursor: null };
    },
    async recordKpiObservation(_id: string, _d: string | null, input: Record<string, unknown>) {
      calls.record(input);
      const row = kpi({ id: String(input.actionId), metric: String(input.metric), value: "7.0000" });
      kpis.push(row);
      return row;
    },
    async reportingExports() {
      return { items: [publication()], nextCursor: null };
    },
    async reportingExport(_id: string, _d: string | null, exportId: string) {
      calls.exportDetail(exportId);
      return publication({ id: exportId });
    },
    async requestReportingExport(_id: string, _d: string | null, input: unknown) {
      calls.exportRequest(input);
      return { exportId: "e9", dataset: "FINANCE", format: "CSV", publication: publication({ id: "e9" }), file: { blob: new Blob(["a,b\n"]), name: "Euroly-finance-e9.csv" } };
    },
    async reportingAudit(_id: string, _d: string | null, after?: string) {
      calls.audit(after ?? null);
      const index = after ? Number(after) : 0;
      return { items: pages[index] ?? [], nextCursor: index + 1 < pages.length ? String(index + 1) : null };
    },
  };
  return { repository: repository as unknown as ReturnType<typeof createMockCompanies>, calls };
}

/** The shell's messages plus this phase's namespace (not yet in the shared bundle). */
function withReporting(ui: ReactElement, locale: "en" | "fa" = "en") {
  return (
    <NextIntlClientProvider locale={locale} messages={{ ...clientMessages[locale], CompanyReporting: locale === "en" ? enReporting : faReporting }} timeZone={APP_TIME_ZONE}>
      {ui}
    </NextIntlClientProvider>
  );
}

function open(state: State = {}, search = "") {
  const fake = reportingRepository(state);
  renderCompanyScreen(withReporting(<ReportsScreen />), { path: "/companies/euroly/reports", search, repository: fake.repository });
  return fake;
}

describe("P06-D · CO-13 live Reports", () => {
  it("shows every operations figure and the analytics as served, with work evidence unavailable", async () => {
    const { calls } = open();
    const operationsCard = await screen.findByRole("region", { name: "Operations" });
    expect(await within(operationsCard).findByText("Capacity days unknown")).toBeInTheDocument();
    expect(operationsCard).toHaveTextContent("800");
    expect(operationsCard).toHaveTextContent("Active bookings");
    expect(operationsCard).toHaveTextContent("never as zero");
    const analyticsCard = await screen.findByRole("region", { name: "Department analytics" });
    expect(await within(analyticsCard).findByText("Approvals canceled")).toBeInTheDocument();
    expect(analyticsCard).toHaveTextContent("Not available: the server does not report it");
    expect(calls.operations).toHaveBeenCalledWith(null, expect.objectContaining({ timezone: expect.any(String) }));
  });

  it("a refused operations read is said as a refusal, not shown as zeros", async () => {
    open({ failOperations: new RepositoryError("forbidden", "Not allowed") });
    const card = await screen.findByRole("region", { name: "Operations" });
    expect(await within(card).findByRole("alert")).toHaveTextContent("You are not allowed to do this here.");
    expect(within(card).queryByText("Active bookings")).not.toBeInTheDocument();
  });

  it("lists KPI observations and records one with the server's rules; a bad value sends nothing", async () => {
    const user = userEvent.setup();
    const { calls } = open();
    const list = await screen.findByRole("region", { name: "KPI observations" });
    expect(await within(list).findByText("Customer satisfaction")).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: "Record observation" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Metric"), "Churn");
    await user.type(within(dialog).getByLabelText("Source"), "CRM");
    await user.type(within(dialog).getByLabelText("Unit"), "%");
    await user.type(within(dialog).getByLabelText("Value"), "1.23456");
    await user.type(within(dialog).getByLabelText("Period starts"), "2026-10-01");
    await user.type(within(dialog).getByLabelText("Period ends"), "2026-10-31");
    await user.click(within(dialog).getByRole("button", { name: "Record" }));
    expect(await within(dialog).findByText("Enter a number with up to 4 decimals, for example 41.5.")).toBeInTheDocument();
    expect(calls.record).not.toHaveBeenCalled();
    await user.clear(within(dialog).getByLabelText("Value"));
    await user.type(within(dialog).getByLabelText("Value"), "7");
    await user.click(within(dialog).getByRole("button", { name: "Record" }));
    await waitFor(() => expect(calls.record).toHaveBeenCalledTimes(1));
    expect(calls.record.mock.calls[0]![0]).toMatchObject({ metric: "Churn", source: "CRM", unit: "%", value: "7" });
    expect(typeof calls.record.mock.calls[0]![0].actionId).toBe("string");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("creates an export for the chosen dataset and saves the response; history rows have no download, only a status check", async () => {
    const user = userEvent.setup();
    const { calls } = open({}, "tab=exports");
    expect(await screen.findByText(/it keeps no file afterwards/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create export" }));
    await waitFor(() => expect(calls.exportRequest).toHaveBeenCalledTimes(1));
    expect(calls.exportRequest.mock.calls[0]![0]).toMatchObject({ dataset: "OPERATIONS", format: "CSV" });
    expect(await screen.findByText("Last export")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save file again" })).toBeInTheDocument();
    expect(await screen.findByText(/No download: the server keeps no file/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Download/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Check the status of export/ }));
    await waitFor(() => expect(calls.exportDetail).toHaveBeenCalledWith("e1234567-aaaa"));
    expect(await screen.findByText(/Server status: Published/)).toBeInTheDocument();
  });

  it("audit: one cursor page at a time, the filter says it covers only loaded rows", async () => {
    const user = userEvent.setup();
    const { calls } = open(
      { audit: [[event(), event({ id: "a2", action: "company.report.finance", kind: "report", who: null })], [event({ id: "a3", action: "company.policy.update", kind: "policy" })]] },
      "tab=audit",
    );
    const table = await screen.findByRole("table", { name: "Audit log" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("Not named")).toBeInTheDocument();
    expect(screen.getByText(/applies only to the rows already loaded/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(screen.getByRole("table", { name: "Audit log" })).getAllByRole("row")).toHaveLength(4));
    expect(calls.audit.mock.calls.map((call) => call[0])).toEqual([null, "1"]);
    await user.click(screen.getByRole("radio", { name: "Policies 1" }));
    expect(within(screen.getByRole("table", { name: "Audit log" })).getAllByRole("row")).toHaveLength(2);
  });

  it("a caller who manages no area sees why and no request is made", async () => {
    const { calls } = open({ manages: false });
    expect(await screen.findByText("Reports are for managers")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Exports" })).not.toBeInTheDocument();
    expect(calls.operations).not.toHaveBeenCalled();
  });
});

describe("P06-D · CO-13 messages", () => {
  const keys = (value: unknown, prefix = ""): string[] =>
    value && typeof value === "object" ? Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}${key}.`)) : [prefix];
  it("English and Persian carry the same keys, and no Persian value is left in English", () => {
    expect(keys(faReporting).sort()).toEqual(keys(enReporting).sort());
    const strings = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : []);
    const latinOnly = strings(faReporting).filter((text) => /[A-Za-z]{4,}/.test(text.replace(/\{[^}]+\}/g, "").replace(/CSV|JSON/g, "")));
    expect(latinOnly).toEqual([]);
  });
});

describe("P06-D · named refusal reasons resolve to precise, translated messages", () => {
  it("held and kpi-future exist in English and Persian and are what reportingErrorKey returns", async () => {
    const { reportingErrorKey } = await import("./reporting-support");
    for (const key of ["held", "kpi-future", "source-changed"]) {
      expect(reportingErrorKey(new RepositoryError("conflict", key))).toBe(key);
      expect((enReporting.errors as Record<string, string>)[key]).toBeTruthy();
      expect((faReporting.errors as Record<string, string>)[key]).toBeTruthy();
    }
    expect(reportingErrorKey(new RepositoryError("conflict", "unknown-reason"))).toBe("failed");
  });
});
