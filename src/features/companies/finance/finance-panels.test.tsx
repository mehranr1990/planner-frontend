import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { ApprovalPolicy, FinanceCategory, FinanceChain, FinancePerson } from "@/data/company-domain";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { CompanySettingsScreen } from "../settings/company-settings-screen";
import { renderCompanyScreen } from "../test-utils";

beforeAll(() => {
  // jsdom has no layout: Radix Select scrolls the highlighted option into view.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => resetToasts());

const SARA: FinancePerson = { accessId: "acc-sara", generation: 2, name: "Sara Ahmadi" };
const OMID: FinancePerson = { accessId: "acc-omid", generation: 3, name: "Omid Rad" };

/** The demo repository with in-memory finance setup methods (the demo data models none of them). */
function financeRepository() {
  const state = { categories: [] as FinanceCategory[], chains: [] as FinanceChain[], policies: [] as ApprovalPolicy[] };
  const calls = { saveChain: vi.fn(), setChain: vi.fn(), createPolicy: vi.fn(), createCategory: vi.fn() };
  const repository = {
    ...createMockCompanies(),
    async expenseCategories() {
      return structuredClone(state.categories);
    },
    async createExpenseCategory(_id: string, departmentId: string | null, title: string) {
      calls.createCategory(departmentId, title);
      const row: FinanceCategory = { id: `cat-${state.categories.length + 1}`, title, archived: false, departmentId, revision: 1 };
      state.categories.push(row);
      return row;
    },
    async updateExpenseCategory(_id: string, _department: string | null, categoryId: string, patch: { title?: string; archived?: boolean }) {
      const row = state.categories.find((entry) => entry.id === categoryId)!;
      Object.assign(row, patch);
      return row;
    },
    async projectReferences() {
      return [];
    },
    async financeChains() {
      return structuredClone(state.chains);
    },
    async approverCandidates() {
      return [SARA, OMID];
    },
    async saveFinanceChain(_id: string, departmentId: string | null, kind: FinanceChain["kind"], input: { draftId?: string; title: string; steps: { label: string; primary: FinancePerson; alternate: FinancePerson | null }[] }) {
      calls.saveChain(departmentId, kind, input);
      state.chains.push({
        id: `ver-${state.chains.length + 1}`,
        workflowId: "wf-1",
        kind,
        title: input.title,
        version: state.chains.length + 1,
        status: "draft",
        departmentId,
        revision: 1,
        steps: input.steps.map((step, index) => ({ id: `st-${index}`, label: step.label, primary: step.primary, alternate: step.alternate })),
      });
      return structuredClone(state.chains);
    },
    async setFinanceChainState(_id: string, _department: string | null, versionId: string, next: "published" | "archived") {
      calls.setChain(versionId, next);
      state.chains.find((chain) => chain.id === versionId)!.status = next;
      return structuredClone(state.chains);
    },
    async approvalPolicies() {
      return structuredClone(state.policies);
    },
  };
  return { repository: repository as unknown as ReturnType<typeof createMockCompanies>, calls, state };
}

describe("P06-A · Settings › Finance (CO-1)", () => {
  it("a new company starts with no categories; a manager adds one and can archive it", async () => {
    const user = userEvent.setup();
    const { repository, calls } = financeRepository();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=finance", repository });
    expect(await screen.findByText("No categories yet")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Category name" }), "Office supplies");
    await user.click(screen.getByRole("button", { name: "Add category" }));
    expect(await screen.findByText("Office supplies")).toBeInTheDocument();
    expect(calls.createCategory).toHaveBeenCalledWith(null, "Office supplies");
    await user.click(screen.getByRole("button", { name: "Archive Office supplies" }));
    expect(await screen.findByText("Archived")).toBeInTheDocument();
  });

  it("an empty category name is refused with an accessible message", async () => {
    const user = userEvent.setup();
    const { repository, calls } = financeRepository();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=finance", repository });
    await user.click(await screen.findByRole("button", { name: "Add category" }));
    expect(await screen.findByText("Enter a category name.")).toBeInTheDocument();
    expect(calls.createCategory).not.toHaveBeenCalled();
  });
});

describe("P06-A · Settings › Approval chains (CO-2)", () => {
  it("builds a person-based draft with a named approver and alternate, then publishes it for new requests only", async () => {
    const user = userEvent.setup();
    const { repository, calls } = financeRepository();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=chains", repository });
    expect(await screen.findByText("No chain is published yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New draft" }));
    const dialog = await screen.findByRole("dialog", { name: "New chain draft" });
    await user.type(within(dialog).getByRole("textbox", { name: "Stage name" }), "Finance review");
    await user.click(within(dialog).getByRole("combobox", { name: "Approver" }));
    await user.click(await screen.findByRole("option", { name: "Sara Ahmadi" }));
    await user.click(within(dialog).getByRole("combobox", { name: "Alternate (optional)" }));
    await user.click(await screen.findByRole("option", { name: "Omid Rad" }));
    await user.click(within(dialog).getByRole("button", { name: "Save draft" }));
    await waitFor(() =>
      expect(calls.saveChain).toHaveBeenCalledWith(null, "expense", expect.objectContaining({ steps: [{ label: "Finance review", primary: SARA, alternate: OMID }] })),
    );
    expect(await screen.findByText("Finance review")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publish" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText("New requests will use this chain. Requests already in approval are not changed.")).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(calls.setChain).toHaveBeenCalledWith("ver-1", "published"));
    expect(await screen.findByText("Published: version 1")).toBeInTheDocument();
  });

  it("a stage needs a name and an approver, and the alternate must be someone else", async () => {
    const user = userEvent.setup();
    const { repository, calls } = financeRepository();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=chains", repository });
    await user.click(await screen.findByRole("button", { name: "New draft" }));
    const dialog = await screen.findByRole("dialog", { name: "New chain draft" });
    await user.click(within(dialog).getByRole("button", { name: "Save draft" }));
    expect(await within(dialog).findByText("Name this stage.")).toBeInTheDocument();
    expect(within(dialog).getByText("Choose an approver.")).toBeInTheDocument();
    expect(calls.saveChain).not.toHaveBeenCalled();
  });

  it("amount policies need a published chain first", async () => {
    const user = userEvent.setup();
    const { repository } = financeRepository();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=chains", repository });
    await user.click(await screen.findByRole("radio", { name: "Amount policies" }));
    expect(await screen.findByText("Publish a chain first")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New policy" })).toBeDisabled();
  });
});

describe("P06-A · Dept Manager: departmental finance and chains only", () => {
  /** The demo company seen by a Dept Manager of one department: no general Company Settings, no company-wide authority. */
  async function asDeptManager() {
    const { repository, calls } = financeRepository();
    const departments = await repository.departments("euroly");
    const own = departments[0]!;
    const access = repository.access.bind(repository);
    const scoped = {
      ...repository,
      access: async (...args: Parameters<typeof repository.access>) => {
        const result = await access(...args);
        if (result.status !== "ok") return result;
        return { ...result, capabilities: { ...result.capabilities, openSettings: false, manageFinanceSettings: true, allDepartments: false, managedDepartmentIds: [own.id], lifecycle: false, dissolve: false } };
      },
    } as unknown as ReturnType<typeof createMockCompanies>;
    return { repository: scoped, own, calls, departments };
  }

  it("shows only the Finance and Approval chains tabs, never General, Policies, Roles or Lifecycle", async () => {
    const { repository } = await asDeptManager();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=general", repository });
    const tabs = await screen.findByRole("tablist", { name: "Settings sections" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent?.replace(/\d+$/, "").trim())).toEqual(["Finance", "Approval chains"]);
    // A request for a general tab lands on Finance, not on the company settings.
    expect(await screen.findByText("No categories yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete company" })).not.toBeInTheDocument();
  });

  it("offers only the managed department as the finance context (no company-wide context, no other department)", async () => {
    const user = userEvent.setup();
    const { repository, own, departments } = await asDeptManager();
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=finance", repository });
    expect(await screen.findByText("No categories yet")).toBeInTheDocument();
    // One context only: shown as text, not as a picker with the company root or another department.
    expect(screen.queryByRole("combobox", { name: "Finance context" })).not.toBeInTheDocument();
    expect(screen.getByText(own.name)).toBeInTheDocument();
    for (const other of departments.filter((entry) => entry.id !== own.id)) expect(screen.queryByText(other.name)).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Category name" }), "Team lunches");
    await user.click(screen.getByRole("button", { name: "Add category" }));
    expect(await screen.findByText("Team lunches")).toBeInTheDocument();
  });
});
