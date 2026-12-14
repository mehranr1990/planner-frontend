import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import { renderCompanyScreen } from "../test-utils";
import { CompanyOverviewScreen } from "./company-overview-screen";

describe("CO-01 · Company overview", () => {
  it("shows the portfolio signature card, sourced KPIs, budget and approvals for me (Org Admin)", async () => {
    renderCompanyScreen(<CompanyOverviewScreen />);
    expect(await screen.findByRole("heading", { name: "Euroly", level: 1 })).toBeInTheDocument();
    const portfolio = await screen.findByRole("region", { name: "Portfolio · Q4 1405" });
    expect(portfolio).toHaveTextContent("12/14projects on track");
    expect(portfolio).toHaveTextContent("status set by each project’s managers");
    expect(within(portfolio).getByRole("button", { name: "Open portfolio" })).toBeInTheDocument();
    expect(screen.getByText("oldest waiting 2 days")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Watch" })).toHaveTextContent("source: Resources › Capacity");
    const budget = screen.getByRole("region", { name: "Budget · Q4" });
    expect(budget).toHaveTextContent("are not counted until approved");
    const approvals = screen.getByRole("region", { name: "Approvals for you" });
    expect(await within(approvals).findByRole("link", { name: "Review Hire: senior front-end" })).toHaveAttribute(
      "href",
      "/companies/euroly/approvals/ap-hire",
    );
    expect(within(approvals).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Review approvals · 4" })).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Company sections" })).toBeInTheDocument();
    // No composite score anywhere.
    expect(screen.queryByText(/health/i)).not.toBeInTheDocument();
  });

  it("member view: no budget, no approvals, no export", async () => {
    renderCompanyScreen(<CompanyOverviewScreen />, { search: "state=as-member" });
    expect(await screen.findByRole("region", { name: "Portfolio · Q4 1405" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Budget · Q4" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Approvals for you" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
  });

  it("a refused overview (live member: KPI report is for managers) explains it instead of a connection error", async () => {
    const repository = createMockCompanies();
    vi.spyOn(repository, "overview").mockRejectedValue(new RepositoryError("forbidden", "Forbidden"));
    renderCompanyScreen(<CompanyOverviewScreen />, { search: "state=as-member", repository });
    expect(await screen.findByRole("heading", { name: "Company figures are for managers", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open People" })).toHaveAttribute("href", "/companies/euroly/people");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("CO-03: a Department Manager without company-wide figures opens their managed department, never the company scope", async () => {
    const repository = createMockCompanies();
    const overview = vi.spyOn(repository, "overview");
    renderCompanyScreen(<CompanyOverviewScreen />, { search: "state=as-manager", repository });
    expect(await screen.findByRole("region", { name: "Portfolio · Q4 1405" })).toBeInTheDocument();
    expect(overview).toHaveBeenCalled();
    expect(overview.mock.calls.every(([, departmentId]) => departmentId === "d-ops")).toBe(true);
  });

  it("shows the gate states (not available, left)", async () => {
    renderCompanyScreen(<CompanyOverviewScreen />, { path: "/companies/nope" });
    expect(await screen.findByText("This company isn’t available")).toBeInTheDocument();
  });
});
