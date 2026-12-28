import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bill, RepeatRule } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { csvText } from "./reports-repo";
import { createFinanceSlots } from "./index";

const TODAY = "2026-09-25"; // inside Mehr 1405 (starts 2026-09-23)
const MEHR = "2026-09-23";

let counter = 0;
let ids = 0;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function slots(connection: LocalDb = db, extra: { clock?: () => number } = {}) {
  return createFinanceSlots(connection, makeRepoContext({ today: () => TODAY, newId: () => `id-${++ids}`, clock: extra.clock ?? (() => 1_000), now: () => `${TODAY}T10:00:00+03:30` }));
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-finance-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

/** An existing live IRR ledger account, so an add does not create "Personal" (keeps ids/op counts of the chain tests). */
const seedAccount = () => db.table("financeAccounts").put({ id: "acc-seed", name: "Wallet", currency: "IRR", scale: 2, archived: false, createdAt: 1, rev: 1, updatedAt: 1 });

const expense = (over: Partial<{ amountToman: number; day: string; title: string; time: string | null; category: "food" | "work" | null }> = {}) => ({
  kind: "expense" as const,
  amountToman: 250_000,
  category: "food" as const,
  title: "Lunch",
  day: TODAY,
  time: null,
  ...over,
});
const income = (amountToman: number, day = TODAY) => ({ kind: "income" as const, amountToman, category: null, title: "Salary", day, time: null });

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function counts(): Promise<Record<string, number>> {
  const names = ["financeTransactions", "financeBudgetDefs", "financeBudgetPeriods", "financeBills", "financeBillVersions", "financeBillPayments", "tombstones"];
  const out: Record<string, number> = { outbox: await db.outbox.count() };
  for (const name of names) out[name] = await db.table(name).count();
  return out;
}

describe("transactions (ported from mock-finance.test.ts)", () => {
  it("the first add creates the \"Personal\" IRR ledger account in the same transaction: ops [finance-account:create, finance-transaction:create]", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction({ ...expense(), title: " Lunch ", note: "  " });
    expect(added).toEqual({ id: "id-1", kind: "expense", amountToman: 250_000, category: "food", title: "Lunch", day: TODAY, time: null });
    expect(added).not.toHaveProperty("rev");
    expect(await db.table("financeTransactions").get("id-1")).toMatchObject({ rev: 1, amountRial: "2500000.00", updatedAt: 1_000, accountId: "id-2" });
    expect(await db.table("financeAccounts").toArray()).toEqual([{ id: "id-2", name: "Personal", currency: "IRR", scale: 2, archived: false, createdAt: 1_000, rev: 1, updatedAt: 1_000 }]);
    const outbox = await listOutbox(db);
    expect(outbox.map((o) => [o.entityType, o.op, o.entityId])).toEqual([["finance-account", "create", "id-2"], ["finance-transaction", "create", "id-1"]]);
    expect(outbox[1]).toMatchObject({ status: "pending", payload: { ...added, currency: "IRR", amountRial: "2500000.00" } });
    // The second add reuses it: one op.
    await finance.addTransaction(expense());
    expect(await db.table("financeAccounts").count()).toBe(1);
    expect(await db.outbox.count()).toBe(3);
    expect(await db.table("financeTransactions").get("id-3")).toMatchObject({ accountId: "id-2" });
  });

  it("attaches the OLDEST active IRR account; an archived or non-IRR one is skipped (a new Personal when none is usable); legacy rows stay account-less", async () => {
    const acct = (id: string, createdAt: number, over: object = {}) => ({ id, name: id, currency: "IRR", scale: 2, archived: false, createdAt, rev: 1, updatedAt: 1, ...over });
    await db.table("financeAccounts").bulkPut([acct("z-old", 5, { archived: true }), acct("usd", 1, { currency: "USD" }), acct("b", 9), acct("a", 9)]);
    await db.table("financeTransactions").put({ id: "legacy", kind: "expense", amountToman: 1, amountRial: "10.00", category: "food", title: "l", day: TODAY, time: null, rev: 1, updatedAt: 1 });
    const { finance } = slots();
    await finance.addTransaction(expense());
    expect(await db.table("financeTransactions").get("id-1")).toMatchObject({ accountId: "a" });
    expect(await db.table("financeTransactions").get("legacy")).not.toHaveProperty("accountId");
    await db.table("financeAccounts").bulkPut([acct("a", 9, { archived: true }), acct("b", 9, { archived: true })]);
    await finance.addTransaction(expense());
    expect((await db.table("financeAccounts").toArray()).filter((a) => a.name === "Personal")).toHaveLength(1);
    // Edit of a legacy account-less row keeps it account-less.
    const edited = await finance.updateTransaction("legacy", { title: "l2" });
    expect(await db.table("financeTransactions").get(edited.id)).not.toHaveProperty("accountId");
  });

  it("two concurrent first expenses from two connections create exactly ONE Personal account", async () => {
    const db2 = new Dexie(dbNameFor(`acct-finance-${counter}`));
    applyMigrations(db2);
    await db2.open();
    const a = slots();
    const b = slots(db2 as unknown as LocalDb);
    await Promise.all([a.finance.addTransaction(expense()), b.finance.addTransaction(expense({ title: "other" }))]);
    const accounts = await db.table("financeAccounts").toArray();
    expect(accounts).toHaveLength(1);
    expect((await db.table("financeTransactions").toArray()).map((t) => t.accountId)).toEqual([accounts[0]!.id, accounts[0]!.id]);
    expect((await listOutbox(db)).filter((o) => o.entityType === "finance-account")).toHaveLength(1);
    db2.close();
  });

  it("derives the month, categories, summary and balance from the transactions", async () => {
    const { finance } = slots();
    await finance.addTransaction(income(48_000_000, MEHR));
    const added = await finance.addTransaction(expense());
    await finance.setBudget(TODAY, 40_000_000);
    expect((await finance.monthSummary(TODAY))!).toMatchObject({ monthStart: MEHR, spentToman: 250_000, budgetToman: 40_000_000, dayOfMonth: 3, daysInMonth: 30, nextBill: null });
    await finance.updateTransaction(added.id, { amountToman: 300_000, category: "work" });
    const month = await finance.month(MEHR);
    expect(month).toMatchObject({ start: MEHR, daysInMonth: 30, budgetToman: 40_000_000, incomeToman: 48_000_000, spentToman: 300_000, balanceToman: 47_700_000, transactionCount: 2, savedToman: 0, savingsGoalToman: null });
    expect(month.categories.find((item) => item.category === "work")!.spentToman).toBe(300_000);
    expect(month.categories.map((item) => item.category)).toHaveLength(7);
  });

  it("removes = reverse, restores = a new posting (chain, see chain.test.ts); a live id refuses a restore", async () => {
    await seedAccount();
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    const edited = await finance.updateTransaction(added.id, { title: "Dinner" }); // correct: new id
    expect(edited).toMatchObject({ title: "Dinner" });
    expect(edited.id).not.toBe(added.id);
    const removed = await finance.removeTransaction(edited.id);
    expect(removed).toEqual(edited);
    expect(await db.table("financeTransactions").count()).toBe(0);
    expect(await db.table("tombstones").count()).toBe(0); // nothing is erased: the entry stays in history
    await rejection(finance.transaction(edited.id)).then((error) => expect(error).toMatchObject({ code: "not-found" }));
    const back = await finance.restoreTransaction(removed);
    expect(back).toMatchObject({ title: "Dinner", amountToman: 250_000 });
    expect(back.id).not.toBe(removed.id);
    expect((await listOutbox(db)).map((o) => [o.op, o.baseRev])).toEqual([
      ["create", undefined],
      ["update", 1],
      ["create", undefined],
      ["create", undefined],
      ["update", 1],
      ["create", undefined],
      ["create", undefined],
    ]);
    // Restoring a live transaction refuses and writes nothing.
    const before = await counts();
    await rejection(finance.restoreTransaction(back)).then((error) => expect(error).toMatchObject({ code: "invalid" }));
    expect(await counts()).toEqual(before);
  });

  it("validates like the mock and writes nothing", async () => {
    const { finance } = slots();
    for (const bad of [expense({ amountToman: 0 }), expense({ amountToman: -5 }), expense({ amountToman: Number.NaN }), expense({ category: null }), expense({ title: "  " }), expense({ day: "2026-13-40" }), expense({ time: "25:00" }), expense({ amountToman: 0.00004 })]) {
      expect(await rejection(finance.addTransaction(bad))).toMatchObject({ code: "invalid" });
    }
    expect(await rejection(finance.addTransaction({ ...income(5), category: "food" }))).toMatchObject({ code: "invalid" });
    expect(await rejection(finance.removeTransaction("nope"))).toMatchObject({ code: "not-found" });
    expect(await rejection(finance.updateTransaction("nope", { title: "x" }))).toMatchObject({ code: "not-found" });
    expect(await rejection(finance.setBudget(TODAY, 0))).toMatchObject({ code: "invalid" });
    expect(await rejection(finance.month("nope"))).toMatchObject({ code: "invalid" });
    const added = await finance.addTransaction(expense());
    const before = await counts();
    expect(await rejection(finance.updateTransaction(added.id, { amountToman: 0 }))).toMatchObject({ code: "invalid" });
    expect(await rejection(finance.updateTransaction(added.id, { category: null }))).toMatchObject({ code: "invalid" });
    expect(await counts()).toEqual(before);
    expect(await finance.monthSummary("2026-12-01")).toBeNull();
  });

  it("serves an empty month honestly and lists newest first", async () => {
    const { finance } = slots();
    expect(await finance.month(TODAY)).toMatchObject({ budgetToman: null, spentToman: 0, transactionCount: 0, balanceToman: 0 });
    const a = await finance.addTransaction(expense({ day: "2026-09-24", time: "09:00", title: "a" }));
    const b = await finance.addTransaction(expense({ day: "2026-09-25", time: null, title: "b" }));
    const c = await finance.addTransaction(expense({ day: "2026-09-25", time: "12:30", title: "c" }));
    expect((await finance.transactions("2026-09-24", "2026-09-25")).map((tx) => tx.id)).toEqual([c.id, b.id, a.id]);
    expect(await finance.transactions("2026-09-25", "2026-09-24")).toEqual([]);
  });

  it("an edit reverses the original (update with baseRev, rev + 1) and posts a replacement; an untouched amount is not re-rounded", async () => {
    await seedAccount();
    const { finance } = slots();
    const added = await finance.addTransaction(expense({ amountToman: 12.345 })); // 123.45 Rial: exact
    const edited = await finance.updateTransaction(added.id, { title: "renamed" });
    expect(await db.table("financeTransactions").get(edited.id)).toMatchObject({ rev: 1, amountRial: "123.45", title: "renamed", replacesId: added.id });
    expect(await db.table("financeTxHistory").get(added.id)).toMatchObject({ rev: 2, state: "REVERSED" });
    const ops = await listOutbox(db);
    expect(ops[1]).toMatchObject({ op: "update", baseRev: 1, entityId: added.id });
  });
});

describe("money boundaries", () => {
  it("rounds Toman -> Rial half up at the scale-2 boundary, and sums exactly", async () => {
    const { finance } = slots();
    const a = await finance.addTransaction(expense({ amountToman: 0.0005 })); // 0.005 Rial -> 0.01
    expect(await db.table("financeTransactions").get(a.id)).toMatchObject({ amountRial: "0.01" });
    expect(a.amountToman).toBe(0.001);
    await rejection(finance.addTransaction(expense({ amountToman: 0.00049 }))).then((error) => expect(error).toMatchObject({ code: "invalid" }));
    // 0.1 + 0.2 never drifts: the month is the exact sum of exact units.
    await finance.addTransaction(expense({ amountToman: 0.1 }));
    await finance.addTransaction(expense({ amountToman: 0.2 }));
    expect((await finance.month(TODAY)).spentToman).toBe(0.301);
  });

  it("keeps large values exact and refuses ones a number cannot hold", async () => {
    const { finance } = slots();
    const big = await finance.addTransaction(income(9_000_000_000_000));
    expect(big.amountToman).toBe(9_000_000_000_000);
    expect((await finance.month(TODAY)).balanceToman).toBe(9_000_000_000_000);
    expect(await rejection(finance.addTransaction(income(9_100_000_000_000)))).toMatchObject({ code: "invalid" });
    expect(await rejection(finance.addTransaction(income(1e22)))).toMatchObject({ code: "invalid" });
    const { financeReports } = slots();
    await finance.addTransaction(income(9_000_000_000_000));
    // Past the safe range of a JS number the report string is still exact.
    expect((await financeReports.report(TODAY, TODAY)).currencies[0]).toMatchObject({ income: "180000000000000", net: "180000000000000" });
  });

  it("a negative net (more spent than earned) stays exact", async () => {
    const { finance, financeReports } = slots();
    await finance.addTransaction(income(100));
    await finance.addTransaction(expense({ amountToman: 100.005 })); // 1000.05 Rial
    expect((await financeReports.report(TODAY, TODAY)).currencies[0]).toMatchObject({ income: "1000", expense: "1000.05", net: "-0.05" });
    expect((await finance.month(TODAY)).balanceToman).toBe(-0.005);
  });

  it("assigns a transaction on the first/last day of a Jalali month to the right month", async () => {
    const { finance } = slots();
    // Esfand 1404 (29 days) starts 2026-02-20 and ends 2026-03-20; Farvardin 1405 starts 2026-03-21.
    const last = await finance.addTransaction(expense({ day: "2026-03-20", title: "last" }));
    const first = await finance.addTransaction(expense({ day: "2026-03-21", title: "first" }));
    const esfand = await finance.month("2026-03-20");
    const farvardin = await finance.month("2026-03-21");
    expect(esfand).toMatchObject({ start: "2026-02-20", daysInMonth: 29, transactionCount: 1 });
    expect(farvardin).toMatchObject({ start: "2026-03-21", daysInMonth: 31, transactionCount: 1 });
    expect((await finance.transactions("2026-03-21", "2026-03-21")).map((tx) => tx.id)).toEqual([first.id]);
    expect((await finance.transactions("2026-02-20", "2026-03-20")).map((tx) => tx.id)).toEqual([last.id]);
    // A budget set mid-month lands on the month's first day.
    await finance.setBudget("2026-04-10", 1_000_000);
    expect(await finance.monthSummary("2026-04-20")).toMatchObject({ monthStart: "2026-03-21", budgetToman: 1_000_000, spentToman: 250_000 });
    expect(await finance.monthSummary("2026-03-20")).toBeNull();
  });

  it("the last day of a 31-day month is day 31; the next day starts the next month", async () => {
    const { finance } = slots();
    await finance.setBudget("2026-03-21", 5);
    expect(await finance.monthSummary("2026-04-20")).toMatchObject({ monthStart: "2026-03-21", dayOfMonth: 31, daysInMonth: 31 });
    expect(await finance.monthSummary("2026-04-21")).toBeNull();
  });
});

describe("budget", () => {
  it("creates the month budget once, then a period per Jalali month, each row with one op", async () => {
    const { finance } = slots();
    const month = await finance.setBudget("2026-10-23", 40_000_000);
    expect(month).toMatchObject({ start: "2026-10-23", budgetToman: 40_000_000, spentToman: 0, transactionCount: 0 });
    await finance.setBudget("2026-10-30", 45_000_000.5);
    expect(await db.table("financeBudgetDefs").count()).toBe(1);
    expect(await db.table("financeBudgetPeriods").count()).toBe(1);
    expect((await db.table("financeBudgetPeriods").toArray())[0]).toMatchObject({ startDate: "2026-10-23", endDate: "2026-11-22", rev: 2, limit: "450000005.00" });
    const ops = await listOutbox(db);
    expect(ops.map((o) => [o.entityType, o.op, o.baseRev])).toEqual([
      ["finance-budget", "create", undefined],
      ["finance-budget-period", "create", undefined],
      ["finance-budget-period", "update", 1],
    ]);
  });
});

describe("rollback", () => {
  it("a throw after the first write leaves rows and outbox unchanged", async () => {
    const { bills } = slots();
    const bill = await bills.create({ name: "Rent", kind: "expense", amountRial: "1000", dueDay: TODAY, repeat: null });
    const before = await counts();
    // The bill row is written first; the version row throws.
    const spy = vi.spyOn(db.table("financeBillVersions"), "put").mockRejectedValue(new Error("boom"));
    await rejection(bills.update(bill, { name: "Rent 2" }, TODAY));
    spy.mockRestore();
    expect(await counts()).toEqual(before);
    expect((await bills.list(false))[0]).toMatchObject({ name: "Rent", revision: 1 });
  });

  it("an outbox failure rolls the entity write back", async () => {
    await seedAccount();
    const { finance } = slots();
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await rejection(finance.addTransaction(expense()));
    await rejection(finance.setBudget(TODAY, 5));
    spy.mockRestore();
    expect(await db.table("financeAccounts").count()).toBe(1); // only the seeded one
    expect(await counts()).toEqual(expect.objectContaining({ outbox: 0, financeTransactions: 0, financeBudgetDefs: 0, financeBudgetPeriods: 0 }));
    const added = await finance.addTransaction(expense());
    const spyDel = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    await rejection(finance.removeTransaction(added.id));
    spyDel.mockRestore();
    expect(await db.table("financeTransactions").count()).toBe(1);
    expect(await db.table("financeTxHistory").count()).toBe(0);
    expect(await db.table("tombstones").count()).toBe(0);
    expect(await db.outbox.count()).toBe(1);
  });
});

describe("two connections", () => {
  async function second(): Promise<LocalDb> {
    const db2 = new Dexie(dbNameFor(`acct-finance-${counter}`));
    applyMigrations(db2);
    await db2.open();
    return db2 as unknown as LocalDb;
  }

  it("an Undo racing a concurrent Undo posts once (the second returns the same row, no second op)", async () => {
    await seedAccount();
    const db2 = await second();
    const a = slots();
    const b = slots(db2);
    const added = await a.finance.addTransaction(expense());
    const removed = await a.finance.removeTransaction(added.id);
    const results = await Promise.allSettled([a.finance.restoreTransaction(removed), b.finance.restoreTransaction(removed)]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect((results[0] as PromiseFulfilledResult<{ id: string }>).value.id).toBe((results[1] as PromiseFulfilledResult<{ id: string }>).value.id);
    expect(await db.table("financeTransactions").count()).toBe(1);
    expect((await listOutbox(db)).map((o) => o.op)).toEqual(["create", "update", "create", "create"]);
    db2.close();
  });

  it("a tombstoned legacy row restored from two connections writes the row once and continues the rev", async () => {
    const db2 = await second();
    await db.table("tombstones").put({ id: "old", entityType: "finance-transaction", deletedAt: 1, updatedAt: 1, rev: 2 });
    const a = slots();
    const b = slots(db2);
    const legacy = { id: "old", ...expense() };
    const results = await Promise.allSettled([a.finance.restoreTransaction(legacy), b.finance.restoreTransaction(legacy)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as RepositoryError).code).toBe("invalid");
    expect(await db.table("financeTransactions").get("old")).toMatchObject({ rev: 3 });
    db2.close();
  });

  it("two updates of one bill from two connections each become a version (no lost revision)", async () => {
    const db2 = await second();
    const a = slots();
    const b = slots(db2);
    const bill = await a.bills.create({ name: "Rent", kind: "expense", amountRial: "1000", dueDay: TODAY, repeat: null });
    await Promise.all([a.bills.update(bill, { name: "A" }, TODAY), b.bills.update(bill, { amountRial: "2000" }, TODAY)]);
    const [stored] = await a.bills.list(false);
    expect(stored!.revision).toBe(3);
    expect((await a.bills.history(bill.id)).length).toBe(3);
    db2.close();
  });
});

const monthly: RepeatRule = { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null };

describe("bills", () => {
  async function rent(): Promise<Bill> {
    return slots().bills.create({ name: " Rent ", kind: "expense", amountRial: "12000000", dueDay: "2026-09-27", repeat: monthly });
  }

  it("creates a bill and one version with one create op", async () => {
    const bill = await rent();
    expect(bill).toEqual({ id: "id-1", revision: 1, name: "Rent", kind: "expense", amount: "12000000", currency: "IRR", dueDay: "2026-09-27", repeat: monthly, archived: false, effectiveFrom: "2026-09-27" });
    expect(await db.table("financeBillVersions").count()).toBe(1);
    expect((await listOutbox(db)).map((o) => [o.entityType, o.op, o.entityId, o.payload])).toEqual([["finance-bill", "create", "id-1", bill]]);
  });

  it("validates amounts by the currency scale (exact, never rounded)", async () => {
    const { bills } = slots();
    const base = { name: "x", kind: "expense" as const, dueDay: TODAY, repeat: null };
    for (const amountRial of ["0", "0.00", "-1", "1.234", "01", "abc", "1.00001"]) {
      expect(await rejection(bills.create({ ...base, amountRial }))).toMatchObject({ code: "invalid" });
    }
    expect(await rejection(bills.create({ ...base, name: "  ", amountRial: "1" }))).toMatchObject({ code: "invalid" });
    expect(await rejection(bills.create({ ...base, dueDay: "x", amountRial: "1" }))).toMatchObject({ code: "invalid" });
    expect(await db.table("financeBills").count()).toBe(0);
    expect((await bills.create({ ...base, amountRial: "1.25" })).amount).toBe("1.25");
  });

  it("an edit or archive is a new version from effectiveFrom; history lists them", async () => {
    const { bills } = slots();
    const bill = await rent();
    const edited = await bills.update(bill, { amountRial: "15000000" }, "2026-10-27");
    expect(edited).toMatchObject({ revision: 2, amount: "15000000", effectiveFrom: "2026-10-27" });
    expect(await rejection(bills.update(edited, { kind: "income" }, "2026-10-27"))).toMatchObject({ code: "invalid" });
    const archived = await bills.setArchived(edited, true, "2026-11-27");
    expect(archived).toMatchObject({ revision: 3, archived: true });
    expect((await bills.list(false)).length).toBe(0);
    expect((await bills.list(true)).map((b) => b.id)).toEqual([bill.id]);
    const history = await bills.history(bill.id);
    expect(history.map((v) => [v.effectiveFrom, v.amount, v.archived, v.current])).toEqual([
      ["2026-11-27", "15000000", true, true],
      ["2026-10-27", "15000000", false, false],
      ["2026-09-27", "12000000", false, false],
    ]);
    expect((await listOutbox(db)).map((o) => [o.op, o.baseRev])).toEqual([["create", undefined], ["update", 1], ["update", 2]]);
  });

  it("previews occurrences per version: the old amount before the edit, none after archiving", async () => {
    const { bills } = slots();
    const bill = await rent();
    const edited = await bills.update(bill, { amountRial: "15000000" }, "2026-10-27");
    await bills.setArchived(edited, true, "2026-12-27");
    const preview = await bills.preview(bill.id, "2026-09-01", "2027-02-28");
    expect(preview.map((o) => [o.key, o.amount, o.state])).toEqual([
      ["2026-09-27", "12000000", "unpaid"],
      ["2026-10-27", "15000000", "unpaid"],
      ["2026-11-27", "15000000", "unpaid"],
    ]);
    expect(await rejection(bills.preview(bill.id, "2026-09-01", "2028-09-01"))).toMatchObject({ code: "invalid" });
    expect(await rejection(bills.preview("nope", "2026-09-01", "2026-09-30"))).toMatchObject({ code: "not-found" });
  });

  it("records a payment once, posts its expense in the same write, and the upcoming list drops it", async () => {
    const { bills, finance } = slots();
    const bill = await rent();
    expect((await finance.upcomingBills(TODAY)).map((b) => [b.title, b.amountToman, b.dueDay]).slice(0, 2)).toEqual([
      ["Rent", 1_200_000, "2026-09-27"],
      ["Rent", 1_200_000, "2026-10-27"],
    ]);
    await bills.recordPayment(bill, "2026-09-27");
    expect((await bills.preview(bill.id, "2026-09-27", "2026-10-27")).map((o) => o.state)).toEqual(["paid", "unpaid"]);
    expect((await finance.upcomingBills(TODAY))[0]!.dueDay).toBe("2026-10-27");
    expect(await rejection(bills.recordPayment(bill, "2026-09-27"))).toMatchObject({ code: "conflict" });
    expect(await rejection(bills.recordPayment(bill, "2026-09-28"))).toMatchObject({ code: "invalid" });
    expect(await db.table("financeTransactions").count()).toBe(1);
    const ops = await listOutbox(db);
    expect(ops.at(-1)).toMatchObject({ entityType: "finance-bill-payment", entityId: `${bill.id}:2026-09-27`, op: "create" });
    // bill create, then the payment's one write: the wallet account, the expense and the mark.
    expect(ops.map((o) => o.entityType)).toEqual(["finance-bill", "finance-account", "finance-transaction", "finance-bill-payment"]);
    // monthSummary shows the next unpaid bill once a budget exists.
    await finance.setBudget(TODAY, 1_000_000);
    expect((await finance.monthSummary(TODAY))!.nextBill).toMatchObject({ title: "Rent", dueDay: "2026-10-27" });
  });

  it("upcoming bills are unpaid, live, expense bills in the next 90 days", async () => {
    const { bills, finance } = slots();
    await bills.create({ name: "Pay", kind: "income", amountRial: "5", dueDay: TODAY, repeat: null });
    const old = await bills.create({ name: "Old", kind: "expense", amountRial: "5", dueDay: "2026-09-26", repeat: null });
    await bills.setArchived(old, true, "2026-09-26");
    await bills.create({ name: "Far", kind: "expense", amountRial: "5", dueDay: "2027-02-01", repeat: null });
    await bills.create({ name: "Soon", kind: "expense", amountRial: "50", dueDay: "2026-10-01", repeat: null });
    expect((await finance.upcomingBills(TODAY)).map((b) => b.title)).toEqual(["Soon"]);
  });
});

describe("reports and export", () => {
  it("totals in exact IRR text, one currency row, empty range has none", async () => {
    const { finance, financeReports } = slots();
    expect(await financeReports.report("2026-09-01", "2026-09-30")).toEqual({ from: "2026-09-01", to: "2026-09-30", postingCount: 0, currencies: [] });
    await finance.addTransaction(income(48_000_000));
    await finance.addTransaction(expense({ amountToman: 31_200_000.5 }));
    expect(await financeReports.report(TODAY, TODAY)).toEqual({
      from: TODAY,
      to: TODAY,
      postingCount: 2,
      currencies: [{ currency: "IRR", income: "480000000", expense: "312000005", fees: "0", transferIn: "0", transferOut: "0", adjustments: "0", net: "167999995" }],
    });
    expect(await rejection(financeReports.report("2026-01-01", "2027-12-31"))).toMatchObject({ code: "invalid" });
    expect(await rejection(financeReports.report("2026-09-30", "2026-09-01"))).toMatchObject({ code: "invalid" });
  });

  it("CSV export guards spreadsheet formulas and quotes every cell", async () => {
    const { finance, financeReports } = slots();
    await finance.addTransaction(expense({ title: "=HYPERLINK(\"x\")" }));
    await finance.addTransaction({ ...expense({ title: "plain" }), note: "-2+3, \"quoted\"\nline" });
    await finance.addTransaction(expense({ title: "  @SUM(A1)" }));
    const { blob, filename } = await financeReports.exportFile(TODAY, TODAY, "csv");
    expect(filename).toBe("personal-finance.csv");
    const text = await blob.text();
    const lines = text.split("\r\n");
    expect(lines[0]).toBe("transactionId,type,effect,occurredAt,localDate,timezone,accountId,currency,amount,role,note");
    expect(text).toContain('"\'=HYPERLINK(""x"")"');
    expect(text).toContain('"\'@SUM(A1)"'); // the title is trimmed on save, so the guard sees "@SUM(A1)"
    // The note starts with the title ("plain"), so it is not a formula; embedded quotes and newlines stay inside the quotes.
    expect(text).toContain('"plain\n-2+3, ""quoted""\nline"');
    expect(text).toContain('"2500000.00"');
    expect(text.endsWith("\r\n")).toBe(true);
    const json = JSON.parse(await (await financeReports.exportFile(TODAY, TODAY, "json")).blob.text());
    expect(json).toMatchObject({ version: 1, from: TODAY, to: TODAY });
    expect(json.transactions).toHaveLength(3);
    expect(json.transactions[0]).not.toHaveProperty("rev");
  });

  it("csvText prefixes = + - @ tab CR (after whitespace) only", () => {
    for (const lead of ["=", "+", "-", "@", "\t", "\r", "  ="]) expect(csvText(`${lead}x`)).toBe(`"'${lead}x"`);
    expect(csvText("safe")).toBe('"safe"');
    expect(csvText("a=b")).toBe('"a=b"');
  });
});

describe("slots", () => {
  it("implements exactly finance, bills and financeReports", () => {
    expect(Object.keys(slots()).sort()).toEqual(["bills", "finance", "financeReports"]);
  });
});

describe("Personal account creation rolls back with the add", () => {
  it("an outbox failure on the transaction op leaves no Personal account, row or op", async () => {
    const { finance } = slots();
    let calls = 0;
    const real = db.outbox.add.bind(db.outbox);
    const spy = vi.spyOn(db.outbox, "add").mockImplementation(((...args: Parameters<typeof real>) => (++calls === 2 ? Promise.reject(new Error("outbox failed")) : real(...args))) as typeof db.outbox.add);
    await rejection(finance.addTransaction(expense()));
    spy.mockRestore();
    expect(await db.table("financeAccounts").count()).toBe(0);
    expect(await db.table("financeTransactions").count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});
