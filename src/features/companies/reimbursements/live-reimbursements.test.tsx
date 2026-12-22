import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type {
  PaymentAcknowledgement,
  PaymentRunRecord,
  ReimbursableExpense,
  ReimbursementBalance,
  ReimbursementRequest,
} from "@/data/company-reimbursement-repo";
import { RepositoryError } from "@/data/repositories";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { renderCompanyScreen } from "../test-utils";
import { ReimbursementsScreen } from "./reimbursements-screen";

vi.mock("@/api/runtime", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/api/runtime")>()), isLiveApi: () => true }));

beforeAll(() => {
  // jsdom has no layout: Radix Select scrolls the highlighted option into view.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => resetToasts());

const PATH = "/companies/euroly/expenses/reimbursements";

const request = (over: Partial<ReimbursementRequest> = {}): ReimbursementRequest => ({
  id: "r1", departmentId: null, contextName: "Euroly", revision: 1, state: "draft", settlement: "unacknowledged", beneficiary: { accessId: "me", name: "Mehran" }, mine: true,
  amount: "120.50", reserved: "0.00", acknowledged: "0.00", pending: "0.00", currency: "IRR", scale: 2, expenseVersionId: "ev1", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...over,
});
const expense: ReimbursableExpense = { id: "x1", departmentId: null, title: "Taxi to client", amount: "980.1234", currency: "IRR", scale: 4, date: "2026-11-01", effectiveVersionId: "ev1" };
const balance: ReimbursementBalance = { beneficiaryName: "Mehran", currency: "IRR", scale: 4, entitlement: "980.1234", reserved: "120.5000", acknowledged: "0", pending: "0", available: "859.6234", excess: "0", reconciliationRequired: false };
const payment = (over: Partial<PaymentAcknowledgement> = {}): PaymentAcknowledgement => ({
  id: "p1", requestId: "r1", revision: 1, state: "proposed", amount: "50.25", reference: "TRX-1", author: { accessId: "sara", name: "Sara" }, authorIsMe: false, createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z", ...over,
});
const run = (over: Partial<PaymentRunRecord> = {}): PaymentRunRecord => ({
  id: "run1", departmentId: null, label: "December", state: "open", currency: "IRR", total: "50.25", reference: null, items: [{ reimbursementId: "r2", amount: "50.25", acknowledgementId: null }], closedAt: null, revision: 1, createdAt: "2026-12-05T00:00:00.000Z", can: { confirm: true, cancel: true }, ...over,
});

/** The demo repository plus in-memory CO-3 methods (the demo data models none of them). */
function flowRepository(seed: { requests?: ReimbursementRequest[]; payments?: PaymentAcknowledgement[]; runs?: PaymentRunRecord[]; balances?: ReimbursementBalance[] | null } = {}) {
  const state = {
    requests: seed.requests ?? [request()],
    payments: seed.payments ?? [],
    runs: seed.runs ?? [],
    balances: seed.balances === undefined ? [balance] : seed.balances,
  };
  const calls = {
    create: vi.fn(),
    submit: vi.fn(),
    update: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
    decide: vi.fn(),
    propose: vi.fn(),
    createRun: vi.fn(),
    confirmRun: vi.fn(),
    cancelRun: vi.fn(),
  };
  const fail: { next: unknown } = { next: null };
  const maybeFail = () => {
    if (fail.next) {
      const error = fail.next;
      fail.next = null;
      throw error;
    }
  };
  const repository = {
    ...createMockCompanies(),
    async reimbursementRequests() {
      return structuredClone(state.requests);
    },
    async reimbursableExpenses() {
      return [expense];
    },
    async reimbursementBalances() {
      return state.balances;
    },
    async createReimbursement(_id: string, _dept: string | null, input: { expenseId: string; amount: string; actionKey: string }) {
      calls.create(input);
      maybeFail();
      const created = request({ id: input.actionKey, amount: input.amount });
      state.requests.push(created);
      return created;
    },
    async updateReimbursementAmount(_id: string, _dept: string | null, requestId: string, amount: string) {
      calls.update(requestId, amount);
      state.requests = state.requests.map((row) => (row.id === requestId ? { ...row, amount } : row));
      return state.requests[0]!;
    },
    async submitReimbursement(_id: string, _dept: string | null, requestId: string, route: unknown) {
      calls.submit(requestId, route);
      maybeFail();
      state.requests = state.requests.map((row) => (row.id === requestId ? { ...row, state: "submitted" as const } : row));
      return state.requests[0]!;
    },
    async cancelReimbursement(_id: string, _dept: string | null, requestId: string) {
      calls.cancel(requestId);
      state.requests = state.requests.map((row) => (row.id === requestId ? { ...row, state: "canceled" as const } : row));
      return state.requests[0]!;
    },
    async closeReimbursement(_id: string, _dept: string | null, requestId: string) {
      calls.close(requestId);
      return state.requests[0]!;
    },
    async reimbursementHistory() {
      return [{ id: "e1", kind: "approval" as const, createdAt: "2026-12-02T00:00:00.000Z", by: "Sara", entitlement: "0", reserved: "120.50", acknowledged: "0", pending: "0" }];
    },
    async paymentAcknowledgements() {
      return structuredClone(state.payments);
    },
    async proposePaymentAcknowledgement(_id: string, _dept: string | null, requestId: string, input: { amount: string; reference: string; actionKey: string }) {
      calls.propose(requestId, input);
      const created = payment({ id: input.actionKey, amount: input.amount, reference: input.reference, authorIsMe: true });
      state.payments.push(created);
      return created;
    },
    async decidePaymentAcknowledgement(_id: string, _dept: string | null, paymentId: string, decision: string) {
      calls.decide(paymentId, decision);
      state.payments = state.payments.map((row) => (row.id === paymentId ? { ...row, state: decision === "dispute" ? ("disputed" as const) : ("acknowledged" as const) } : row));
      return state.payments[0]!;
    },
    async acknowledgementCorrections() {
      return [];
    },
    async eligiblePaymentItems() {
      return [{ reimbursementId: "r2", beneficiaryName: "Omid", amount: "50.25", currency: "IRR" }];
    },
    async listPaymentRuns() {
      return structuredClone(state.runs);
    },
    async createPaymentRun(_id: string, _dept: string | null, input: { label: string; reimbursementIds: string[]; actionKey: string }) {
      calls.createRun(input);
      const created = run({ id: input.actionKey, label: input.label });
      state.runs.push(created);
      return created;
    },
    async confirmPaymentRun(_id: string, _dept: string | null, runId: string, reference: string) {
      calls.confirmRun(runId, reference);
      state.runs = state.runs.map((row) => (row.id === runId ? { ...row, state: "confirmed" as const, reference } : row));
      return state.runs[0]!;
    },
    async cancelPaymentRun(_id: string, _dept: string | null, runId: string) {
      calls.cancelRun(runId);
      state.runs = state.runs.map((row) => (row.id === runId ? { ...row, state: "canceled" as const } : row));
      return state.runs[0]!;
    },
    async submissionOptions() {
      return { chains: [{ id: "wv1", workflowId: "wf1", kind: "reimbursement", title: "Reimbursement approval", version: 2, status: "published", steps: [], departmentId: null, revision: 1 }], reviewers: [{ accessId: "acc-sara", generation: 1, name: "Sara" }] };
    },
  };
  return { repository: repository as unknown as ReturnType<typeof createMockCompanies>, calls, state, fail };
}

describe("P06-B · CO-3 live reimbursements", () => {
  it("lists requests with state and settlement chips and the server's exact balances; no demo data", async () => {
    const { repository } = flowRepository({ requests: [request({ state: "approved", settlement: "partial", amount: "123456789012345678.1234", reserved: "70.25", pending: "20.00", acknowledged: "30.00" })] });
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("article", { name: /IRR/ });
    expect(card).toHaveTextContent("123,456,789,012,345,678.1234");
    expect(within(card).getByText("Approved")).toBeInTheDocument();
    expect(within(card).getByText("Partly acknowledged")).toBeInTheDocument();
    const figures = within(card).getByLabelText("Amounts");
    expect(figures).toHaveTextContent("70.25");
    expect(figures).toHaveTextContent("20.00");
    expect(figures).toHaveTextContent("30.00");
    // Wording: a record, never a transfer.
    expect(screen.getByText(/The app has no bank link/)).toBeInTheDocument();
    expect(screen.queryByText("15,050,000")).not.toBeInTheDocument();
  });

  it("shows an empty state, and an error state with retry when the read fails", async () => {
    const empty = flowRepository({ requests: [] });
    const first = renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository: empty.repository });
    expect(await screen.findByText("No reimbursement requests yet")).toBeInTheDocument();
    first.unmount();
    const failing = flowRepository();
    failing.repository.reimbursementRequests = (async () => {
      throw new RepositoryError("forbidden", "x");
    }) as never;
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository: failing.repository });
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("creates a draft from an approved expense: the amount defaults to the server's exact available balance and a retry reuses the same key", async () => {
    const user = userEvent.setup();
    const { repository, calls, fail } = flowRepository({ requests: [] });
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "New request" }));
    const dialog = await screen.findByRole("dialog", { name: "New reimbursement request" });
    await user.click(within(dialog).getByRole("combobox", { name: "Expense" }));
    await user.click(await screen.findByRole("option", { name: /Taxi to client/ }));
    expect(await within(dialog).findByRole("textbox", { name: /Amount/ })).toHaveValue("859.6234");
    expect(within(dialog).getByLabelText("Balance of this expense")).toHaveTextContent("859.6234");

    // Above what is available: refused before any request.
    const amount = within(dialog).getByRole("textbox", { name: /Amount/ });
    await user.clear(amount);
    await user.type(amount, "900");
    await user.click(within(dialog).getByRole("button", { name: "Create draft" }));
    expect(await within(dialog).findByText(/Only .*859\.6234.* is still available/)).toBeInTheDocument();
    expect(calls.create).not.toHaveBeenCalled();

    await user.clear(amount);
    await user.type(amount, "100.5");
    fail.next = new RepositoryError("conflict", "conflict");
    await user.click(within(dialog).getByRole("button", { name: "Create draft" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("could not be done in the current state");
    await user.click(within(dialog).getByRole("button", { name: "Create draft" }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(2));
    const [first, second] = calls.create.mock.calls.map((call) => call[0] as { actionKey: string; amount: string; expenseId: string });
    expect(first).toMatchObject({ expenseId: "x1", amount: "100.5" });
    expect(second!.actionKey).toBe(first!.actionKey);
  });

  it("a person who may not read balances sees why, and the amount starts at the expense amount", async () => {
    const user = userEvent.setup();
    const { repository } = flowRepository({ requests: [], balances: null });
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("button", { name: "New request" }));
    const dialog = await screen.findByRole("dialog", { name: "New reimbursement request" });
    await user.click(within(dialog).getByRole("combobox", { name: "Expense" }));
    await user.click(await screen.findByRole("option", { name: /Taxi to client/ }));
    expect(await within(dialog).findByText(/No balance is shown for this expense yet/)).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: /Amount/ })).toHaveValue("980.1234");
  });

  it("sends a draft by policy first; when no policy applies it offers a published chain and sends with it; there is no named-reviewer choice", async () => {
    const user = userEvent.setup();
    const { repository, calls, fail } = flowRepository();
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("article", { name: /IRR/ });
    fail.next = new RepositoryError("conflict", "no-policy");
    await user.click(within(card).getByRole("button", { name: "Send for approval" }));
    await user.click(within(card).getByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(calls.submit).toHaveBeenCalledWith("r1", { kind: "policy" }));
    const chooser = await within(card).findByRole("group", { name: "Choose an approval chain" });
    expect(chooser).toHaveTextContent("No approval policy applies");
    expect(within(chooser).queryByText(/reviewer/i)).not.toBeInTheDocument();
    await user.click(within(chooser).getByRole("combobox", { name: "Approval chain" }));
    await user.click(await screen.findByRole("option", { name: /Reimbursement approval/ }));
    await user.click(within(chooser).getByRole("button", { name: "Send with this chain" }));
    await waitFor(() => expect(calls.submit).toHaveBeenLastCalledWith("r1", { kind: "chain", workflowVersionId: "wv1" }));
  });

  it("says a refusal as a refusal (own chain / self-approval), never as saved", async () => {
    const user = userEvent.setup();
    const { repository, fail } = flowRepository();
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("article", { name: /IRR/ });
    fail.next = new RepositoryError("forbidden", "self-approval");
    await user.click(within(card).getByRole("button", { name: "Send for approval" }));
    await user.click(within(card).getByRole("button", { name: "Send for approval" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent("You cannot approve your own request");
    expect(screen.queryByText("Sent for approval")).not.toBeInTheDocument();
  });

  it("edits a draft amount (exact) and cancels with a confirmation", async () => {
    const user = userEvent.setup();
    const { repository, calls } = flowRepository();
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("article", { name: /IRR/ });
    await user.click(within(card).getByRole("button", { name: "Edit amount" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit the amount" });
    const input = within(dialog).getByRole("textbox", { name: /Amount/ });
    await user.clear(input);
    await user.type(input, "99.99");
    await user.click(within(dialog).getByRole("button", { name: "Save amount" }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledWith("r1", "99.99"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        await user.click(await within(await screen.findByRole("article", { name: /IRR/ })).findByRole("button", { name: "Cancel request" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel request" }));
    await waitFor(() => expect(calls.cancel).toHaveBeenCalledWith("r1"));
  });

  it("the beneficiary Acknowledges or Disputes a recorded payment; a dispute needs no note", async () => {
    const user = userEvent.setup();
    const { repository, calls } = flowRepository({ requests: [request({ state: "approved", reserved: "50.25", pending: "50.25" })], payments: [payment(), payment({ id: "p2", amount: "10.00", reference: null })] });
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("article", { name: /IRR/ });
    await user.click(within(card).getByRole("button", { name: "Details" }));
    const rows = await within(card).findAllByText("Waiting for acknowledgement");
    expect(rows).toHaveLength(2);
    expect(within(card).getAllByRole("button", { name: "I did not receive it" })).toHaveLength(2);
    // The request cannot be closed while a payment waits for the beneficiary.
    expect(within(card).getByRole("button", { name: "Close request" })).toBeDisabled();
    await user.click(within(card).getAllByRole("button", { name: "I received this payment" })[0]!);
    await waitFor(() => expect(calls.decide).toHaveBeenCalledWith("p1", "acknowledge"));
    await user.click(within(card).getAllByRole("button", { name: "I did not receive it" })[0]!);
    const confirm = await screen.findByRole("alertdialog", { name: "Dispute this payment?" });
    expect(within(confirm).queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "I did not receive it" }));
    await waitFor(() => expect(calls.decide).toHaveBeenLastCalledWith("p2", "dispute"));
  });

  it("a manager records a payment for someone else's approved request, up to what is still to pay", async () => {
    const user = userEvent.setup();
    const { repository, calls } = flowRepository({ requests: [request({ state: "approved", mine: false, beneficiary: { accessId: "omid", name: "Omid" }, reserved: "70.25", pending: "20.00" })] });
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    const card = await screen.findByRole("article", { name: /IRR/ });
    // Not the beneficiary: no edit / cancel / close of someone else's request.
    expect(within(card).queryByRole("button", { name: "Cancel request" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Close request" })).not.toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Details" }));
    await user.click(await within(card).findByRole("button", { name: "Record a payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a payment made outside the app" });
    expect(dialog).toHaveTextContent("no money moves in the app");
    const amount = within(dialog).getByRole("textbox", { name: "Amount paid" });
    expect(amount).toHaveValue("50.25");
    await user.clear(amount);
    await user.type(amount, "50.26");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    expect(await within(dialog).findByText(/cannot be more than/)).toBeInTheDocument();
    await user.clear(amount);
    await user.type(amount, "50.25");
    await user.type(within(dialog).getByRole("textbox", { name: /Payment reference/ }), "TRX-7");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(calls.propose).toHaveBeenCalledTimes(1));
    expect(calls.propose.mock.calls[0]![1]).toMatchObject({ amount: "50.25", reference: "TRX-7" });
  });

  it("payment runs: create from eligible items (label required), a creator cannot confirm their own run, another manager confirms with a reference", async () => {
    const user = userEvent.setup();
    const { repository, calls } = flowRepository({
      requests: [request({ id: "r2", state: "approved", mine: false, beneficiary: { accessId: "omid", name: "Omid" } })],
      runs: [run({ id: "own", label: "Mine", can: { confirm: false, cancel: true } }), run({ id: "theirs", label: "Theirs" })],
    });
    renderCompanyScreen(<ReimbursementsScreen />, { path: PATH, repository });
    await user.click(await screen.findByRole("radio", { name: "Payment runs" }));
    const own = await screen.findByRole("article", { name: "Mine" });
    expect(within(own).getByRole("button", { name: "Confirm run" })).toBeDisabled();
    expect(own).toHaveTextContent("another manager must confirm it");

    await user.click(screen.getByRole("checkbox", { name: "Add Omid to the run" }));
    await user.click(screen.getByRole("button", { name: "Create payment run" }));
    expect(await screen.findByText("Name the payment run.")).toBeInTheDocument();
    expect(calls.createRun).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox", { name: "Run name" }), "January");
    await user.click(screen.getByRole("button", { name: "Create payment run" }));
    await waitFor(() => expect(calls.createRun).toHaveBeenCalledTimes(1));
    expect(calls.createRun.mock.calls[0]![0]).toMatchObject({ label: "January", reimbursementIds: ["r2"] });

    const theirs = await screen.findByRole("article", { name: "Theirs" });
    expect(theirs).toHaveTextContent("Confirming records one payment per request");
    await user.click(within(theirs).getByRole("button", { name: "Confirm run" }));
    const dialog = await screen.findByRole("dialog", { name: /Confirm Theirs/ });
    await user.click(within(dialog).getByRole("button", { name: "Confirm run" }));
    expect(await within(dialog).findByText("This is required.")).toBeInTheDocument();
    expect(calls.confirmRun).not.toHaveBeenCalled();
    await user.type(within(dialog).getByRole("textbox", { name: "Payment reference" }), "BATCH-1");
    await user.click(within(dialog).getByRole("button", { name: "Confirm run" }));
    await waitFor(() => expect(calls.confirmRun).toHaveBeenCalledWith("theirs", "BATCH-1"));

    await user.click(within(await screen.findByRole("article", { name: "Mine" })).getByRole("button", { name: "Cancel run" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(calls.cancelRun).toHaveBeenCalledWith("own"));
  });
});
