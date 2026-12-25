import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { occurrencesOf } from "@/data/mock/mock-personal-services";
import type { RepeatRule } from "@/data/personal-services";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { createCaptureSlots } from "../capture";
import { makeRepoContext } from "../shared/context";
import { occurrencesBetween } from "./bills-core";
import { createLocalFinancePersonalGap } from "./gap";
import { createFinanceSlots } from "./index";

const TODAY = "2026-09-25"; // Mehr 1405 starts 2026-09-23
const MEHR = "2026-09-23";

let counter = 0;
let ids = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const ctxOf = () => makeRepoContext({ today: () => TODAY, newId: () => `id-${++ids}`, clock: () => 1_000 + ids, now: () => `${TODAY}T10:00:00+03:30` });
const gapOf = (connection: LocalDb = db) => createLocalFinancePersonalGap(connection, ctxOf());
const slots = (connection: LocalDb = db) => createFinanceSlots(connection, ctxOf());
const key = (name: string) => ({ "Idempotency-Key": name });
const tag = (rev: number) => ({ "If-Match": `"${rev}"` });

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-finance-gap-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

async function status(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiHttpError) return error.status;
    throw error;
  }
  throw new Error("expected a rejection");
}

async function outbox() {
  return (await listOutbox(db)).map((o) => [o.entityType, o.op, o.baseRev]);
}

const account = (gap: ReturnType<typeof gapOf>, name: string, currency: string, k = `k-${name}`, opening?: { amount: string; direction: "IN" | "OUT" }) =>
  gap.finance.createAccounts({ header: key(k), body: { name, currency, ...(opening ? { opening } : {}) } as never });

describe("accounts", () => {
  it("creates, lists, edits with If-Match, archives; each write is one row and one op", async () => {
    const gap = gapOf();
    const cash = await account(gap, "Cash", "IRR");
    expect(cash).toMatchObject({ name: "Cash", currency: "IRR", scale: 2, archived: false, balance: "0.00", revision: 1 });
    expect((await gap.finance.getAccounts({ query: { archived: "false" } })).items.map((a) => a.id)).toEqual([cash.id]);
    const renamed = await gap.finance.updateAccountsById({ path: { id: cash.id }, header: tag(1), body: { name: "Wallet" } });
    expect(renamed).toMatchObject({ name: "Wallet", revision: 2 });
    expect(await status(gap.finance.updateAccountsById({ path: { id: cash.id }, header: tag(1), body: { name: "Stale" } }))).toBe(409);
    await gap.finance.removeAccountsById({ path: { id: cash.id }, header: tag(2), body: {} });
    expect((await gap.finance.getAccounts({ query: { archived: "false" } })).items).toEqual([]);
    expect((await gap.finance.getAccounts({ query: { archived: "true" } })).items.map((a) => a.id)).toEqual([cash.id]);
    expect(await outbox()).toEqual([
      ["finance-account", "create", undefined],
      ["finance-account", "update", 1],
      ["finance-account", "update", 2],
    ]);
  });

  it("an Idempotency-Key replay returns the same account and writes nothing", async () => {
    const gap = gapOf();
    const a = await account(gap, "Cash", "IRR", "same");
    const b = await account(gap, "Cash", "IRR", "same");
    expect(b.id).toBe(a.id);
    expect(await db.table("financeAccounts").count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });

  it("an opening balance is one transaction: the account and its adjustment, two ops", async () => {
    const gap = gapOf();
    const usd = await account(gap, "Dollars", "USD", "k", { amount: "12.50", direction: "IN" });
    expect(usd.balance).toBe("12.50");
    expect(await outbox()).toEqual([
      ["finance-account", "create", undefined],
      ["finance-ledger-entry", "create", undefined],
    ]);
    const out = await account(gap, "Debt", "IRR", "k2", { amount: "5", direction: "OUT" });
    expect(out.balance).toBe("-5.00");
    // The wallet balance follows live IRR accounts only; USD never mixes in.
    expect((await slots().finance.month(MEHR)).balanceToman).toBeCloseTo(-0.5);
  });

  it("refuses bad input without writing (unknown currency, extra decimals, future opening)", async () => {
    const gap = gapOf();
    expect(await status(account(gap, "X", "ZZZ"))).toBe(400);
    expect(await status(account(gap, "  ", "IRR"))).toBe(400);
    expect(await status(account(gap, "X", "IRR", "k", { amount: "1.234", direction: "IN" }))).toBe(400);
    expect(await status(gap.finance.createAccounts({ header: key("f"), body: { name: "X", currency: "IRR", opening: { amount: "1", direction: "IN", occurredAt: "2027-01-01T00:00:00.000Z" } } }))).toBe(400);
    expect(await db.table("financeAccounts").count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("an outbox failure rolls the account and its opening back", async () => {
    const gap = gapOf();
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(account(gap, "Cash", "IRR", "k", { amount: "1", direction: "IN" })).rejects.toBeDefined();
    spy.mockRestore();
    expect(await db.table("financeAccounts").count()).toBe(0);
    expect(await db.table("financeLedger").count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it("two connections editing one account with the same revision: one wins, one gets 409", async () => {
    const db2 = new Dexie(dbNameFor(`acct-finance-gap-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const gap = gapOf();
    const cash = await account(gap, "Cash", "IRR");
    const results = await Promise.allSettled([
      gap.finance.updateAccountsById({ path: { id: cash.id }, header: tag(1), body: { name: "A" } }),
      gapOf(db2 as unknown as LocalDb).finance.updateAccountsById({ path: { id: cash.id }, header: tag(1), body: { name: "B" } }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as ApiHttpError).status).toBe(409);
    expect(await db.table("financeAccounts").get(cash.id)).toMatchObject({ rev: 2 });
    db2.close();
  });
});

describe("categories", () => {
  it("orders by position, edits, archives", async () => {
    const gap = gapOf();
    const b = await gap.finance.createCategories({ header: key("b"), body: { name: "Books", kind: "EXPENSE", position: 5 } });
    const a = await gap.finance.createCategories({ header: key("a"), body: { name: "Salary", kind: "INCOME", position: 1 } });
    expect((await gap.finance.getCategories({ query: {} })).items.map((c) => c.name)).toEqual(["Salary", "Books"]);
    await gap.finance.updateCategoriesById({ path: { id: b.id }, header: tag(1), body: { position: 0 } });
    expect((await gap.finance.getCategories({ query: {} })).items.map((c) => c.name)).toEqual(["Books", "Salary"]);
    await gap.finance.removeCategoriesById({ path: { id: a.id }, header: tag(1), body: {} });
    expect((await gap.finance.getCategories({ query: {} })).items.map((c) => c.name)).toEqual(["Books"]);
    expect(await outbox()).toEqual([
      ["finance-category", "create", undefined],
      ["finance-category", "create", undefined],
      ["finance-category", "update", 1],
      ["finance-category", "update", 1],
    ]);
  });
});

describe("budgets and the month", () => {
  it("a category budget reaches the month's category row; the period reports spending incl. plain expenses", async () => {
    const gap = gapOf();
    const { finance } = slots();
    const food = await gap.finance.createCategories({ header: key("c"), body: { name: "Food", kind: "EXPENSE", position: 0 } });
    const budget = await gap.finance.createBudgets({
      header: key("b"),
      body: { name: "Food budget", currency: "IRR", limit: "5000000", categoryId: food.id, period: "MONTHLY", calendar: "JALALI", timezone: "Asia/Tehran" },
    });
    await finance.addTransaction({ kind: "expense", amountToman: 120_000, category: "food", title: "Lunch", day: TODAY, time: null });
    await finance.addTransaction({ kind: "expense", amountToman: 30_000, category: "work", title: "Pens", day: TODAY, time: null });
    const period = await gap.finance.createBudgetsByIdPeriods({ path: { id: budget.id }, header: { ...tag(1), ...key("p") }, body: { date: TODAY } });
    expect(period).toMatchObject({ startDate: MEHR, endDate: "2026-10-23", limit: "5000000.00", spent: "1200000.00", remaining: "3800000.00", overspent: false });
    const month = await finance.month(TODAY);
    expect(month.categories.find((c) => c.category === "food")).toMatchObject({ budgetToman: 500_000, spentToman: 120_000 });
    expect(month.categories.find((c) => c.category === "work")?.budgetToman).toBeNull();
    // A limit edit moves the period only through the period's own patch.
    const edited = await gap.finance.updateBudgetsByIdPeriodsByPeriodId({ path: { id: budget.id, periodId: period.id }, header: tag(1), body: { limit: "1000000" } });
    expect(edited).toMatchObject({ revision: 2, overspent: true });
    expect((await finance.month(TODAY)).categories.find((c) => c.category === "food")?.budgetToman).toBe(100_000);
    expect(await status(gap.finance.createBudgetsByIdPeriods({ path: { id: budget.id }, header: { ...tag(1), ...key("p2") }, body: { date: TODAY } }))).toBe(409);
  });

  it("the month budget set from the Budget panel is a catalog budget the management panel lists", async () => {
    const gap = gapOf();
    await slots().finance.setBudget(TODAY, 40_000_000);
    const [budget] = (await gap.finance.getBudgets({ query: {} })).items;
    expect(budget).toMatchObject({ name: "Monthly budget", currency: "IRR", period: "MONTHLY", calendar: "JALALI", categoryId: null, limit: "400000000.00" });
    const periods = await gap.finance.getBudgetsByIdPeriods({ path: { id: budget!.id }, query: {} });
    expect(periods.items.map((p) => [p.startDate, p.limit])).toEqual([[MEHR, "400000000.00"]]);
  });
});

describe("savings goals", () => {
  it("no goal is 0 / null (the online value); a goal fills savedToman and the target; edits are versions", async () => {
    const gap = gapOf();
    const { finance } = slots();
    expect(await finance.month(TODAY)).toMatchObject({ savedToman: 0, savingsGoalToman: null });
    const goal = await gap.finance.createSavingsGoals({ header: key("g"), body: { name: "Trip", currency: "IRR", target: "8000000", mode: "MANUAL", accountId: null, manualAmount: "2000000" } });
    expect(goal).toMatchObject({ progress: "2000000.00", percent: "25.00", exceeded: false, revision: 1, current: true });
    expect(await finance.month(TODAY)).toMatchObject({ savedToman: 200_000, savingsGoalToman: 800_000 });
    // "Contribute" = raise the typed amount: a new version.
    const more = await gap.finance.updateSavingsGoalsById({ path: { id: goal.id }, header: tag(1), body: { manualAmount: "9000000" } });
    expect(more).toMatchObject({ revision: 2, exceeded: true, percent: "112.50" });
    expect(more.revisionId).not.toBe(goal.revisionId);
    const history = await gap.finance.getSavingsGoalsByIdHistory({ path: { id: goal.id }, query: {} });
    expect(history.items.map((v) => [v.revision, v.manualAmount, v.current])).toEqual([
      [1, "2000000.00", false],
      [2, "9000000.00", true],
    ]);
    await gap.finance.removeSavingsGoalsById({ path: { id: goal.id }, header: tag(2), body: {} });
    expect(await finance.month(TODAY)).toMatchObject({ savedToman: 0, savingsGoalToman: null });
    expect(await outbox()).toEqual([
      ["finance-savings-goal", "create", undefined],
      ["finance-savings-goal", "update", 1],
      ["finance-savings-goal", "update", 2],
    ]);
  });

  it("an account goal follows the account's balance; mode and fields must agree", async () => {
    const gap = gapOf();
    const cash = await account(gap, "Cash", "IRR", "a", { amount: "500000", direction: "IN" });
    const goal = await gap.finance.createSavingsGoals({ header: key("g"), body: { name: "Fund", currency: "IRR", target: "1000000", mode: "ACCOUNT", accountId: cash.id, manualAmount: null } });
    expect(goal).toMatchObject({ progress: "500000.00", percent: "50.00" });
    expect(await status(gap.finance.createSavingsGoals({ header: key("g2"), body: { name: "Bad", currency: "IRR", target: "1", mode: "MANUAL", accountId: cash.id, manualAmount: "1" } }))).toBe(400);
    expect(await status(gap.finance.updateSavingsGoalsById({ path: { id: goal.id }, header: tag(1), body: { manualAmount: "5" } }))).toBe(400);
    const usd = await account(gap, "USD", "USD", "u");
    expect(await status(gap.finance.createSavingsGoals({ header: key("g3"), body: { name: "Bad", currency: "IRR", target: "1", mode: "ACCOUNT", accountId: usd.id, manualAmount: null } }))).toBe(400);
  });
});

describe("transfers", () => {
  it("moves money between accounts of one currency (with a fee), reports it, and is idempotent", async () => {
    const gap = gapOf();
    const a = await account(gap, "A", "IRR", "a", { amount: "1000", direction: "IN" });
    const b = await account(gap, "B", "IRR", "b");
    const body = { type: "TRANSFER" as const, sourceAccountId: a.id, destinationAccountId: b.id, sourceAmount: "300", destinationAmount: "300", fee: { amount: "5", categoryId: null }, note: "move", occurredAt: "2026-09-25T06:00:00.000Z", localDate: TODAY, timezone: "Asia/Tehran" };
    const tx = await gap.finance.createTransfers({ header: key("t"), body });
    expect(tx.postings.map((p) => [p.role, p.amount])).toEqual([["TRANSFER_OUT", "-300.00"], ["TRANSFER_IN", "300.00"], ["FEE", "-5.00"]]);
    expect((await gap.finance.createTransfers({ header: key("t"), body })).id).toBe(tx.id);
    expect((await gap.finance.getAccountsById({ path: { id: a.id } })).balance).toBe("695.00");
    expect((await gap.finance.getAccountsById({ path: { id: b.id } })).balance).toBe("300.00");
    // The wallet loses only the fee; the rest stays inside it.
    expect((await slots().finance.month(TODAY)).balanceToman).toBeCloseTo(99.5);
    const report = await createFinanceSlots(db, ctxOf()).financeReports.report(TODAY, TODAY);
    expect(report.currencies).toEqual([{ currency: "IRR", income: "0", expense: "5", fees: "5", transferIn: "300", transferOut: "300", adjustments: "1000", net: "995" }]);
    expect(await outbox()).toEqual([
      ["finance-account", "create", undefined],
      ["finance-ledger-entry", "create", undefined],
      ["finance-account", "create", undefined],
      ["finance-ledger-entry", "create", undefined],
    ]);
    const detail = await gap.finance.getTransactionsById({ path: { id: tx.id } });
    expect(detail.type).toBe("TRANSFER");
    expect((await gap.finance.getTransactionsByIdHistory({ path: { id: tx.id }, query: {} })).items).toHaveLength(1);
  });

  it("verifies a cross-currency rate with HALF_UP and never derives anything", async () => {
    const gap = gapOf();
    const irr = await account(gap, "Rial", "IRR", "a", { amount: "1000", direction: "IN" });
    const usd = await account(gap, "Dollar", "USD", "b");
    const base = { type: "TRANSFER" as const, sourceAccountId: irr.id, destinationAccountId: usd.id, sourceAmount: "100", localDate: TODAY, timezone: "Asia/Tehran", occurredAt: "2026-09-25T06:00:00.000Z" };
    // 100 IRR x 0.025 = 2.5 USD
    const ok = await gap.finance.createTransfers({ header: key("t"), body: { ...base, destinationAmount: "2.50", rate: "0.025", conversionDate: TODAY } });
    expect(ok.exchangeRate).toMatchObject({ sourceCurrency: "IRR", destinationCurrency: "USD", rate: "0.025", rounding: "HALF_UP" });
    expect(await status(gap.finance.createTransfers({ header: key("t2"), body: { ...base, destinationAmount: "2.51", rate: "0.025", conversionDate: TODAY } }))).toBe(400);
    expect(await status(gap.finance.createTransfers({ header: key("t3"), body: { ...base, destinationAmount: "2.50" } }))).toBe(400);
    // Totals stay per currency: the wallet is IRR only.
    expect((await slots().finance.month(TODAY)).balanceToman).toBeCloseTo(90);
    expect((await gap.finance.getAccountsById({ path: { id: usd.id } })).balance).toBe("2.50");
  });

  it("refuses the same account, an archived account, a future instant and a stale date; writes nothing", async () => {
    const gap = gapOf();
    const a = await account(gap, "A", "IRR", "a");
    const b = await account(gap, "B", "IRR", "b");
    const before = await db.outbox.count();
    const body = { type: "TRANSFER" as const, sourceAccountId: a.id, destinationAccountId: b.id, sourceAmount: "1", destinationAmount: "1", localDate: TODAY, timezone: "Asia/Tehran", occurredAt: "2026-09-25T06:00:00.000Z" };
    expect(await status(gap.finance.createTransfers({ header: key("1"), body: { ...body, destinationAccountId: a.id } }))).toBe(400);
    expect(await status(gap.finance.createTransfers({ header: key("2"), body: { ...body, occurredAt: "2027-01-01T00:00:00.000Z", localDate: "2027-01-01" } }))).toBe(400);
    expect(await status(gap.finance.createTransfers({ header: key("3"), body: { ...body, localDate: "2026-09-24" } }))).toBe(400);
    await gap.finance.removeAccountsById({ path: { id: b.id }, header: tag(1), body: {} });
    expect(await status(gap.finance.createTransfers({ header: key("4"), body }))).toBe(409);
    expect(await db.table("financeLedger").count()).toBe(0);
    expect(await db.outbox.count()).toBe(before + 1);
  });

  it("the ledger lists plain and ledger rows by date range (end exclusive, 366 days at most)", async () => {
    const gap = gapOf();
    const { finance } = slots();
    await finance.addTransaction({ kind: "expense", amountToman: 10, category: "food", title: "Tea", day: TODAY, time: null });
    await account(gap, "A", "IRR", "a", { amount: "7", direction: "IN" });
    const list = await gap.finance.getTransactions({ query: { from: TODAY, to: "2026-09-26", limit: "25" } });
    expect(list.items.map((t) => [t.type, t.postings[0]!.amount])).toEqual([["EXPENSE", "-100.00"], ["ADJUSTMENT", "7.00"]]);
    expect((await gap.finance.getTransactions({ query: { from: "2026-09-24", to: TODAY } })).items).toEqual([]);
    expect(await status(gap.finance.getTransactions({ query: { from: TODAY, to: TODAY } }))).toBe(400);
    expect(await status(gap.finance.getTransactions({ query: { from: "2025-01-01", to: "2026-09-26" } }))).toBe(400);
    expect(await status(gap.finance.getTransactionsById({ path: { id: "nope" } }))).toBe(404);
  });
});

describe("expense from a capture", () => {
  async function capture(text = "Lunch 120") {
    return createCaptureSlots(db, ctxOf()).inbox.capture({ text, source: "quick-add" });
  }
  const expenseBody = (accountId: string, captureId: string, captureRevision: number, over: object = {}) => ({
    captureId,
    captureRevision,
    expense: { type: "EXPENSE" as const, accountId, amount: "120", categoryId: null, note: "Lunch", localDate: TODAY, occurredAt: "2026-09-25T06:00:00.000Z", timezone: "Asia/Tehran", ...over },
  });

  it("an IRR account expense is a real transaction: month, balance and the capture move together", async () => {
    const gap = gapOf();
    const cash = await account(gap, "Cash", "IRR", "a", { amount: "1000", direction: "IN" });
    const item = await capture();
    const [listed] = (await gap.captures.getAll({ query: { state: "INBOX", limit: "100" } })).items;
    expect(listed).toMatchObject({ id: item.id, state: "INBOX", text: "Lunch 120" });
    const before = await db.outbox.count();
    const result = await gap.finance.createTransactionsFromCapture({ header: key("c"), body: expenseBody(cash.id, item.id, listed!.revision) });
    expect(result.transaction).toMatchObject({ type: "EXPENSE", sourceCaptureId: item.id });
    expect(result.transaction.postings[0]).toMatchObject({ accountId: cash.id, amount: "-120.00" });
    expect((await gap.finance.getAccountsById({ path: { id: cash.id } })).balance).toBe("880.00");
    const month = await slots().finance.month(TODAY);
    expect(month).toMatchObject({ spentToman: 12, transactionCount: 1 });
    expect((await slots().finance.transactions(TODAY, TODAY))[0]).toMatchObject({ title: "Lunch", kind: "expense", category: "other" });
    expect((await gap.captures.getById({ path: { id: item.id } })).state).toBe("TRIAGED");
    expect((await gap.captures.getAll({ query: { state: "INBOX" } })).items).toEqual([]);
    expect((await listOutbox(db)).slice(before).map((o) => [o.entityType, o.op])).toEqual([["finance-transaction", "create"], ["inboxItem", "update"]]);
    // Replaying the same command, or a second expense from the same capture, is refused.
    expect((await gap.finance.createTransactionsFromCapture({ header: key("c"), body: expenseBody(cash.id, item.id, listed!.revision) })).id).toBe(result.id);
    expect(await status(gap.finance.createTransactionsFromCapture({ header: key("c2"), body: expenseBody(cash.id, item.id, listed!.revision + 1) }))).toBe(409);
    // Deleting it in the Transactions panel and undoing keeps the account link.
    const removed = await slots().finance.removeTransaction(result.id);
    expect((await gap.finance.getAccountsById({ path: { id: cash.id } })).balance).toBe("1000.00");
    await slots().finance.restoreTransaction(removed);
    expect((await gap.finance.getAccountsById({ path: { id: cash.id } })).balance).toBe("880.00");
  });

  it("a stale capture revision, an archived account or a dropped capture refuse and write nothing", async () => {
    const gap = gapOf();
    const cash = await account(gap, "Cash", "IRR", "a");
    const item = await capture();
    const before = await counts();
    expect(await status(gap.finance.createTransactionsFromCapture({ header: key("1"), body: expenseBody(cash.id, item.id, 9) }))).toBe(409);
    expect(await status(gap.finance.createTransactionsFromCapture({ header: key("2"), body: expenseBody("missing", item.id, 1) }))).toBe(404);
    expect(await status(gap.finance.createTransactionsFromCapture({ header: key("3"), body: expenseBody(cash.id, item.id, 1, { amount: "0" }) }))).toBe(400);
    await createCaptureSlots(db, ctxOf()).inbox.drop(item.id);
    const dropped = (await gap.captures.getById({ path: { id: item.id } })).revision;
    expect(await status(gap.finance.createTransactionsFromCapture({ header: key("4"), body: expenseBody(cash.id, item.id, dropped) }))).toBe(409);
    expect((await counts()).financeTransactions).toBe(before.financeTransactions);
  });

  it("a non-IRR account expense stays a ledger row (never in the IRR month)", async () => {
    const gap = gapOf();
    const usd = await account(gap, "USD", "USD", "u", { amount: "50", direction: "IN" });
    const item = await capture();
    await gap.finance.createTransactionsFromCapture({ header: key("c"), body: expenseBody(usd.id, item.id, 1, { amount: "20.5" }) });
    expect((await gap.finance.getAccountsById({ path: { id: usd.id } })).balance).toBe("29.50");
    expect(await slots().finance.month(TODAY)).toMatchObject({ spentToman: 0, transactionCount: 0 });
    expect((await slots().financeReports.report(TODAY, TODAY)).currencies.map((c) => [c.currency, c.expense])).toEqual([["USD", "20.5"]]);
  });

  it("a failure after the expense rolls the capture marker back too", async () => {
    const gap = gapOf();
    const cash = await account(gap, "Cash", "IRR", "a");
    const item = await capture();
    const before = await counts();
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await expect(gap.finance.createTransactionsFromCapture({ header: key("c"), body: expenseBody(cash.id, item.id, 1) })).rejects.toBeDefined();
    spy.mockRestore();
    expect(await counts()).toEqual(before);
    expect((await gap.captures.getById({ path: { id: item.id } })).state).toBe("INBOX");
  });
});

async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = { outbox: await db.outbox.count() };
  for (const name of ["financeTransactions", "financeLedger", "financeAccounts", "captureInbox", "tombstones"]) out[name] = await db.table(name).count();
  return out;
}

describe("scope", () => {
  it("every member outside the Finance panels refuses instead of faking data", async () => {
    const gap = gapOf();
    await expect(gap.finance.getBills({ query: {} })).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect(gap.finance.createTransactions({ header: key("x"), body: {} as never })).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect(gap.notes.getAll({ query: {} })).rejects.toBeInstanceOf(LocalUnavailableError);
    await expect(gap.captures.createParse({ body: {} as never })).rejects.toBeInstanceOf(LocalUnavailableError);
  });
});

describe("bill occurrences without the mock's 4000-day scan cap", () => {
  const rule = (over: Partial<RepeatRule>): RepeatRule => ({ frequency: "daily", interval: 1, weekdays: [], until: null, count: null, ...over });

  it("matches the mock inside its cap", () => {
    const cases: [string, RepeatRule | null, string, string][] = [
      ["2026-01-01", null, "2026-01-01", "2026-02-01"],
      ["2026-01-01", rule({}), "2026-01-10", "2026-02-10"],
      ["2026-01-01", rule({ frequency: "interval", interval: 3 }), "2026-01-01", "2026-03-01"],
      ["2026-01-01", rule({ frequency: "weekly", interval: 2 }), "2026-01-01", "2026-06-01"],
      ["2026-01-01", rule({ frequency: "weekdays", weekdays: [1, 3], interval: 2 }), "2026-01-01", "2026-06-01"],
      ["2026-01-31", rule({ frequency: "monthly" }), "2026-01-01", "2026-12-31"],
      ["2024-02-29", rule({ frequency: "yearly" }), "2024-01-01", "2032-12-31"],
      ["2026-01-01", rule({ count: 5 }), "2026-01-03", "2026-03-01"],
      ["2026-01-01", rule({ until: "2026-01-20", frequency: "interval", interval: 4 }), "2026-01-01", "2026-03-01"],
    ];
    for (const [start, repeat, from, to] of cases) expect(occurrencesBetween(start, repeat, from, to)).toEqual(occurrencesOf(start, repeat, from, to));
  });

  it("an old daily bill still has occurrences today (the mock scans 4000 days from the start and returns none)", () => {
    expect(occurrencesOf("2011-01-01", rule({}), "2026-09-20", "2026-09-25")).toEqual([]);
    expect(occurrencesBetween("2011-01-01", rule({}), "2026-09-20", "2026-09-25")).toEqual(["2026-09-20", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25"]);
    // A count is honoured from the real start, however far back.
    expect(occurrencesBetween("2011-01-01", rule({ count: 3 }), "2026-09-20", "2026-09-25")).toEqual([]);
    expect(occurrencesBetween("2011-01-01", rule({ frequency: "monthly" }), "2026-08-01", "2026-10-31")).toEqual(["2026-08-01", "2026-09-01", "2026-10-01"]);
  });
});
