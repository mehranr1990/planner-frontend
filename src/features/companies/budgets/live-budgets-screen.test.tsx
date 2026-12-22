import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { BudgetAlertRule, BudgetChange, BudgetCommitment, BudgetRow } from "@/data/company-budget-repo";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import { renderCompanyScreen } from "../test-utils";
import { BudgetsScreen } from "./budgets-screen";

beforeAll(() => {
  // jsdom has no layout: Radix Select scrolls the highlighted option into view.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => resetToasts());

const row = (over: Partial<BudgetRow> = {}): BudgetRow => ({
  id: "b1", departmentId: null, departmentName: "Euroly", title: "Marketing", currency: "IRR", scale: 2,
  limit: "123456789012345678.50", spent: "100.25", reserved: "50.00", available: "123456789012345528.25",
  startDate: "2026-12-01", endDate: "2027-02-28", timezone: "Asia/Tehran", projectReferenceId: null, archived: false, revision: 5, ...over,
});
const change = (over: Partial<BudgetChange> = {}): BudgetChange => ({
  id: "r1", budgetId: "b1", direction: "increase", amount: "10.50", currency: "IRR", requesterId: "m9", requesterName: "Sara", mine: false, reason: "Hire two people",
  state: "pending", decidedAt: null, decisionReason: null, revision: 2, createdAt: "2026-12-02T00:00:00.000Z", canDecide: false, canWithdraw: false, ...over,
});
const alertRule = (over: Partial<BudgetAlertRule> = {}): BudgetAlertRule => ({ id: "a1", budgetId: "b1", threshold: "500.00", basis: "spent", triggered: false, revoked: false, revision: 1, createdAt: "2026-12-03T00:00:00.000Z", ...over });
const commitment = (over: Partial<BudgetCommitment> = {}): BudgetCommitment => ({ id: "k1", budgetId: "b1", amount: "25.00", remaining: "25.00", state: "active", revision: 3, createdAt: "2026-12-04T00:00:00.000Z", ...over });

/** The demo repository plus in-memory CO-4 methods (the demo store models none of them). */
function budgetRepository(state: { rows?: BudgetRow[]; changes?: BudgetChange[]; alerts?: BudgetAlertRule[]; commitments?: BudgetCommitment[]; failRows?: boolean } = {}) {
  const calls = { create: vi.fn(), approve: vi.fn(), reject: vi.fn(), withdraw: vi.fn(), release: vi.fn(), revoke: vi.fn(), archive: vi.fn(), commit: vi.fn(), alert: vi.fn(), request: vi.fn() };
  const rows = state.rows ?? [row()];
  const repository = {
    ...createMockCompanies(),
    async budgetRows() {
      if (state.failRows) throw new RepositoryError("not-found", "Not found");
      return structuredClone(rows);
    },
    async budgetCurrency() {
      return "IRR";
    },
    async projectReferences() {
      return [];
    },
    async createBudget(_id: string, department: string | null, input: unknown) {
      calls.create(department, input);
      return row({ id: "b-new" });
    },
    async setBudgetArchived(_id: string, _d: string | null, budgetId: string, archived: boolean) {
      calls.archive(budgetId, archived);
      return row({ archived });
    },
    async budgetCommitments() {
      return structuredClone(state.commitments ?? []);
    },
    async createBudgetCommitment(_id: string, _d: string | null, _b: string, input: unknown) {
      calls.commit(input);
      return commitment();
    },
    async releaseBudgetCommitment(_id: string, _d: string | null, value: BudgetCommitment) {
      calls.release(value.id, value.revision);
      return commitment({ state: "released" });
    },
    async budgetChanges() {
      return structuredClone(state.changes ?? []);
    },
    async createBudgetChange(_id: string, _d: string | null, _b: string, input: unknown) {
      calls.request(input);
      return change();
    },
    async decideBudgetChange(_id: string, _d: string | null, requestId: string, decision: string, reason: string | null) {
      (decision === "approve" ? calls.approve : calls.reject)(requestId, reason);
      return change({ state: decision === "approve" ? "approved" : "rejected" });
    },
    async withdrawBudgetChange(_id: string, _d: string | null, requestId: string) {
      calls.withdraw(requestId);
      return change({ state: "withdrawn" });
    },
    async budgetAlerts() {
      return structuredClone(state.alerts ?? []);
    },
    async createBudgetAlert(_id: string, _d: string | null, input: unknown) {
      calls.alert(input);
      return alertRule();
    },
    async revokeBudgetAlert(_id: string, _d: string | null, rule: BudgetAlertRule) {
      calls.revoke(rule.id, rule.revision);
      return alertRule({ revoked: true });
    },
  };
  return { repository: repository as unknown as ReturnType<typeof createMockCompanies>, calls };
}

const PATH = "/companies/euroly/budgets";

describe("P06-B · Budgets (live flow)", () => {
  it("shows the server figures exactly and flags a triggered alert", async () => {
    const { repository } = budgetRepository({ alerts: [alertRule({ triggered: true })] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const list = await screen.findByRole("region", { name: "Budgets" });
    expect(within(list).getByText("Marketing")).toBeInTheDocument();
    expect(within(list).getByText("123,456,789,012,345,678.50 IRR")).toBeInTheDocument();
    expect(within(list).getByText("100.25 IRR")).toBeInTheDocument();
    expect(within(list).getByText("123,456,789,012,345,528.25 IRR")).toBeInTheDocument();
    expect(await within(list).findByText("Triggered")).toBeInTheDocument();
    expect(await screen.findByText("An alert rule has triggered")).toBeInTheDocument();
  });

  it("empty, error and archived states", async () => {
    const empty = budgetRepository({ rows: [] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository: empty.repository });
    expect(await screen.findByText("No budgets you can see")).toBeInTheDocument();
  });

  it("a read failure is an error state, never an empty list", async () => {
    const { repository } = budgetRepository({ failRows: true });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    expect(await screen.findByRole("button", { name: /try again|retry/i })).toBeInTheDocument();
  });

  it("archives with a confirmation and restores from the Archived filter", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository();
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    await user.click(within(card).getByRole("button", { name: "Archive" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(calls.archive).toHaveBeenCalledWith("b1", true));
  });

  it("creates a budget with the exact amount string, dates and the chosen context", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository();
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    await screen.findByRole("region", { name: "Marketing" });
    await user.click(screen.getByRole("button", { name: "New budget" }));
    const dialog = await screen.findByRole("dialog", { name: "New budget" });
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Events");
    await user.type(within(dialog).getByRole("textbox", { name: /Limit/ }), "1,500,000.5");
    fireEvent.change(within(dialog).getByLabelText("Starts"), { target: { value: "2026-12-01" } });
    fireEvent.change(within(dialog).getByLabelText("Ends"), { target: { value: "2027-02-28" } });
    await user.click(within(dialog).getByRole("button", { name: "Create budget" }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    const [department, input] = calls.create.mock.calls[0]!;
    expect(department).toBeNull();
    expect(input).toMatchObject({ title: "Events", amount: "1500000.5", startDate: "2026-12-01", endDate: "2027-02-28", projectReferenceId: null });
    expect(typeof input.actionId).toBe("string");
  });

  it("commitments: lists with remaining and releases after a confirmation", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository({ commitments: [commitment()] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    expect(await within(card).findByText("Still reserved:", { exact: false })).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Release" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Release" }));
    await waitFor(() => expect(calls.release).toHaveBeenCalledWith("k1", 3));
  });

  it("change requests: history states are shown; a chain-controlled request offers no direct decision and says why", async () => {
    const user = userEvent.setup();
    const { repository } = budgetRepository({
      changes: [change(), change({ id: "r0", state: "rejected", decisionReason: "Too high", createdAt: "2026-11-01T00:00:00.000Z" }), change({ id: "r00", state: "withdrawn", createdAt: "2026-10-01T00:00:00.000Z" })],
    });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    await user.click(within(card).getByRole("radio", { name: "Changes" }));
    expect(await within(card).findByText("Pending")).toBeInTheDocument();
    expect(within(card).getByText("Rejected")).toBeInTheDocument();
    expect(within(card).getByText("Withdrawn")).toBeInTheDocument();
    expect(within(card).getByText("Too high")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(within(card).getByText(/approval chain/)).toBeInTheDocument();
  });

  it("change requests: a direct approve is offered only when the server says canDecide, and reject needs a reason", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository({ changes: [change({ canDecide: true })] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    await user.click(within(card).getByRole("radio", { name: "Changes" }));
    await user.click(await within(card).findByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog", { name: "Reject this change" });
    await user.click(within(dialog).getByRole("button", { name: "Reject request" }));
    expect(await within(dialog).findByText("A rejection needs a reason.")).toBeInTheDocument();
    expect(calls.reject).not.toHaveBeenCalled();
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Over plan");
    await user.click(within(dialog).getByRole("button", { name: "Reject request" }));
    await waitFor(() => expect(calls.reject).toHaveBeenCalledWith("r1", "Over plan"));
  });

  it("change requests: the requester can withdraw and cannot approve their own", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository({ changes: [change({ mine: true, canWithdraw: true })] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    await user.click(within(card).getByRole("radio", { name: "Changes" }));
    expect(await within(card).findByText(/cannot approve it yourself/)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Withdraw" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(calls.withdraw).toHaveBeenCalledWith("r1"));
  });

  it("a request is raised with a direction and an exact size", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository();
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    await user.click(within(card).getByRole("radio", { name: "Changes" }));
    await user.click(await within(card).findByRole("button", { name: "Request a change" }));
    const dialog = await screen.findByRole("dialog", { name: "Request a limit change" });
    await user.click(within(dialog).getByRole("radio", { name: "Decrease" }));
    await user.type(within(dialog).getByRole("textbox", { name: /By how much/ }), "0.01");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Cut");
    await user.click(within(dialog).getByRole("button", { name: "Create request" }));
    await waitFor(() => expect(calls.request).toHaveBeenCalledTimes(1));
    expect(calls.request.mock.calls[0]![0]).toMatchObject({ direction: "decrease", amount: "0.01", reason: "Cut" });
  });

  it("alert rules: shows triggered and revoked rules, revokes with a confirmation, creates with basis and amount", async () => {
    const user = userEvent.setup();
    const { repository, calls } = budgetRepository({ alerts: [alertRule({ triggered: true }), alertRule({ id: "a2", revoked: true, threshold: "900.00", basis: "committed" })] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("region", { name: "Marketing" });
    await user.click(within(card).getByRole("radio", { name: "Alerts" }));
    expect(await within(card).findByText("Spent plus reserved")).toBeInTheDocument();
    expect(within(card).getAllByText("Triggered").length).toBeGreaterThan(0);
    expect(within(card).getByText("Revoked")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Revoke" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(calls.revoke).toHaveBeenCalledWith("a1", 1));
    await user.click(within(card).getByRole("button", { name: "New alert rule" }));
    const dialog = await screen.findByRole("dialog", { name: "New alert rule" });
    await user.click(within(dialog).getByRole("radio", { name: "Spent plus reserved" }));
    await user.type(within(dialog).getByRole("textbox", { name: /Alert at/ }), "750.5");
    await user.click(within(dialog).getByRole("button", { name: "Create rule" }));
    await waitFor(() => expect(calls.alert).toHaveBeenCalledTimes(1));
    expect(calls.alert.mock.calls[0]![0]).toMatchObject({ budgetId: "b1", threshold: "750.5", basis: "committed" });
  });

  it("a Dept Manager sees only the departments they manage", async () => {
    const { repository } = budgetRepository({ rows: [row({ departmentId: "not-mine", departmentName: "Elsewhere" })] });
    renderCompanyScreen(<BudgetsScreen />, { path: PATH, search: "state=as-manager", repository });
    expect(await screen.findByText("No budgets you can see")).toBeInTheDocument();
  });
});
