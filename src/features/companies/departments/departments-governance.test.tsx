import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { TransferHistoryRow } from "@/data/company-governance-repo";
import { RepositoryError } from "@/data/repositories";
import { governanceRepository } from "../settings/governance-test-support";
import { renderCompanyScreen } from "../test-utils";
import { DepartmentsScreen } from "./departments-screen";

vi.mock("@/messages/client", async (importOriginal) => (await import("../settings/governance-test-support")).withGovernanceMessages(await importOriginal()));

afterEach(() => resetToasts());

const transfer = (id: string, at: string, over: Partial<TransferHistoryRow> = {}): TransferHistoryRow => ({
  id, employeeName: "Sara", fromScopeId: "d1", fromName: "Engineering", toScopeId: "d2", toName: "Finance", role: "MEMBER", state: "CONFIRMED", effectiveAt: at, ...over,
});

describe("P06-D · Departments › organisation chart and transfer history", () => {
  it("demo mode keeps its chart and says transfer history is unavailable", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<DepartmentsScreen />, { path: "/companies/euroly/departments" });
    await user.click(await screen.findByRole("radio", { name: "Chart" }));
    expect(await screen.findByRole("region", { name: "Chart" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Organisation chart" })).not.toBeInTheDocument();
    const panel = screen.getByRole("region", { name: "Transfer history" });
    expect(within(panel).getByText("History isn’t available in this mode")).toBeInTheDocument();
  });

  it("live: the chart is the server's, a restricted context is shown as restricted with no counts", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository();
    renderCompanyScreen(<DepartmentsScreen />, { path: "/companies/euroly/departments", repository });
    await user.click(await screen.findByRole("radio", { name: "Chart" }));
    const chart = await screen.findByRole("region", { name: "Organisation chart" });
    expect(await within(chart).findByText("Engineering")).toBeInTheDocument();
    expect(within(chart).getByText("QA unit")).toBeInTheDocument();
    const finance = within(chart).getByText("Finance").closest("div")!;
    expect(finance).toHaveTextContent("Restricted");
    expect(finance).not.toHaveTextContent("people");
    expect(within(chart).getByText("Euroly").closest("div")).toHaveTextContent("12 people");
  });

  it("live: the chart refusal is said, not drawn empty", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository({ failures: { organizationChart: new RepositoryError("forbidden", "Not allowed") } });
    renderCompanyScreen(<DepartmentsScreen />, { path: "/companies/euroly/departments", repository });
    await user.click(await screen.findByRole("radio", { name: "Chart" }));
    expect(await screen.findByText("You don’t have permission to see this.")).toBeInTheDocument();
  });

  it("live: transfer history, newest first, with names the server could resolve and a fallback otherwise", async () => {
    const { repository } = governanceRepository({
      transfers: [transfer("t1", "2026-11-01T00:00:00.000Z"), transfer("t2", "2026-12-01T00:00:00.000Z", { employeeName: "", toName: "" })],
    });
    renderCompanyScreen(<DepartmentsScreen />, { path: "/companies/euroly/departments", repository });
    const panel = await screen.findByRole("region", { name: "Transfer history" });
    const rows = await within(panel).findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Name not available");
    expect(rows[0]).toHaveTextContent("Unknown context");
    expect(rows[1]).toHaveTextContent("Sara");
    expect(rows[1]).toHaveTextContent("Engineering");
    expect(rows[1]).toHaveTextContent("Finance");
  });

  it("live: a refused history is a refusal, never 'no transfers'", async () => {
    const { repository } = governanceRepository({ failures: { departmentTransferHistory: new RepositoryError("forbidden", "Not allowed") } });
    renderCompanyScreen(<DepartmentsScreen />, { path: "/companies/euroly/departments", repository });
    const panel = await screen.findByRole("region", { name: "Transfer history" });
    expect(await within(panel).findByText("You don’t have permission to see this.")).toBeInTheDocument();
    expect(within(panel).queryByText("No transfers yet")).not.toBeInTheDocument();
  });

  it("people outside Owner / Org Admin do not get the history control", async () => {
    const { repository } = governanceRepository();
    renderCompanyScreen(<DepartmentsScreen />, { path: "/companies/euroly/departments", search: "state=as-member", repository });
    await screen.findByRole("region", { name: "Engineering" });
    expect(screen.queryByRole("region", { name: "Transfer history" })).not.toBeInTheDocument();
  });
});
