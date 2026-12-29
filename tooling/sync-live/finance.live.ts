import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock, getPlannerToday } from "@/data/clock";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { fromUnits, toUnits } from "@/local/repos/finance/money";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createAccount, createDevice, rest, type Account, type Device } from "./device";

enableRealPlannerClock(); // as the local app does at boot
const today = getPlannerToday();
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
const match = (rev: number) => ({ "If-Match": `"${rev}"` });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gap = (d: Device) => createLocalFinancePersonalGap(d.db, makeRepoContext()).finance as any;
const rows = async (d: Device, table: string) => (await d.db.table(table).toArray()) as Record<string, never>[];
const account = async (d: Device, name: string, extra: Record<string, unknown> = {}) => gap(d).createAccounts({ header: key(), body: { name, currency: "IRR", ...extra } });
const category = async (d: Device, name: string) => gap(d).createCategories({ header: key(), body: { name, kind: "EXPENSE", position: 0 } });
const transfer = (d: Device, from: string, to: string, amount: string, extra: Record<string, unknown> = {}) =>
  gap(d).createTransfers({ header: key(), body: { sourceAccountId: from, destinationAccountId: to, sourceAmount: amount, destinationAmount: amount, ...extra } });
const spend = (d: Device, title: string, amountToman = 100) => d.repos.finance.addTransaction({ kind: "expense", amountToman, category: "food", title, day: today, time: null });

/** Runs both devices until neither has anything left to do (a blocked record stays "pending"). */
async function settle(...devices: Device[]) {
  for (let round = 0; round < 3; round++) for (const d of devices) await d.run();
}

/*
 * Every local field of every finance row, without what sync does not carry:
 * createdAt / updatedAt / rev / revision bookkeeping of the device, idem (local replay keys), posting ids,
 * earlier savings versions (compared separately), the bill row's server-only timezone. Ids are compared as server ids:
 * where two devices did the same thing (same month's period, same reversal) each keeps its own local id.
 */
const UNCARRIED = ["createdAt", "updatedAt", "rev", "idem"];
const TABLES = ["financeAccounts", "financeCategories", "financeTransactions", "financeTxHistory", "financeLedger", "financeBudgetDefs", "financeBudgetPeriods", "financeBills", "financeBillVersions", "financeBillPayments", "financeSavings"];
async function state(d: Device) {
  const out: Record<string, unknown[]> = {};
  const ids = new Map((await rows(d, "syncIds")).map((r) => [String(r.key).split("|")[1]!, String(r.server).split("|")[1]!]));
  const shared = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(shared)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shared(v)]))
        : typeof value === "string"
          ? (ids.get(value) ?? value)
          : value;
  for (const table of TABLES) {
    out[table] = (await rows(d, table))
      .map((row) => {
        const copy: Record<string, unknown> = { ...row };
        for (const field of UNCARRIED) delete copy[field];
        if (table === "financeBills") delete copy.timezone;
        if (table === "financeSavings") delete copy.revisionId; // the server names each version itself
        if (table === "financeBills" || table === "financeBillVersions") copy.amount = fromUnits(toUnits(String(copy.amount), 2), 2);
        if (table === "financeBillPayments") {
          delete copy.paidAt;
          delete copy.transactionId;
          delete copy.versionSeq; // which version this device paid: not carried
          delete copy.id; // billId + key is the identity
        }
        if (copy.postings) copy.postings = (copy.postings as Record<string, unknown>[]).map(({ id: _id, ...p }) => p).sort((a, b) => String(a.role).localeCompare(String(b.role)));
        return shared(Object.fromEntries(Object.entries(copy).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)))) as Record<string, unknown>;
      })
      .sort((a, b) => String((a as { id: string }).id).localeCompare(String((b as { id: string }).id)));
  }
  return out;
}

/** name -> balance; a second account of the same name is "name#2". */
function byName(accounts: { name: string; balance: string }[]) {
  const out: Record<string, string> = {};
  for (const a of [...accounts].sort((x, y) => x.name.localeCompare(y.name) || x.balance.localeCompare(y.balance))) out[out[a.name] === undefined ? a.name : `${a.name}#2`] = a.balance;
  return out;
}
const localBalances = async (d: Device) => {
  const all = [...(await gap(d).getAccounts({ query: {} })).items, ...(await gap(d).getAccounts({ query: { archived: "true" } })).items];
  return byName(all);
};
type ServerTx = { id: string; type: string; effect: string; state: string; postings: { amount: string }[]; billId: string | null };
async function server(user: Account) {
  const list = async (path: string) => ((await rest(user, "GET", path)) as unknown as { items: never[] }).items;
  const accounts = [...(await list("finance/accounts?limit=100")), ...(await list("finance/accounts?limit=100&archived=true"))] as { name: string; balance: string }[];
  const txs = (await list("finance/transactions?limit=100")) as unknown as ServerTx[];
  return { balances: byName(accounts), txs, live: txs.filter((t) => t.effect === "POSTED" && t.state === "POSTED"), list };
}

/** Both devices and the server agree on every account balance, every local field, and nothing is left unsent. */
async function converged(user: Account, a: Device, b: Device) {
  const cloud = await server(user);
  expect(await localBalances(a)).toEqual(cloud.balances);
  expect(await localBalances(b)).toEqual(cloud.balances);
  expect(await state(b)).toEqual(await state(a));
  for (const d of [a, b]) {
    const status = await d.engine.status();
    expect({ held: status.held, refused: status.refused, conflicts: status.conflicts, waiting: status.waiting }).toEqual({ held: [], refused: [], conflicts: 0, waiting: [] });
    expect((await d.run()).state).toBe("synced");
  }
  return cloud;
}

async function pair() {
  const user = await createAccount();
  const a = await createDevice(user);
  const b = await createDevice(user);
  return { user, a, b };
}
async function linked(before?: (a: Device) => Promise<unknown>) {
  const set = await pair();
  await set.a.turnOn();
  await set.a.run();
  await before?.(set.a);
  await set.a.run();
  await set.b.turnOn();
  await set.b.run();
  return set;
}
const byTitle = async (d: Device, title: string) => (await rows(d, "financeTransactions")).find((r) => String(r.title) === title) as unknown as { id: string };

describe("finance against the real server", () => {
  it("uploads everything that existed before Sync was on, and a second device receives every field", async () => {
    const { user, a, b } = await pair();
    const bank = await account(a, "Bank", { opening: { amount: "5000", direction: "IN" } });
    const cash = await account(a, "Cash");
    const old = await account(a, "Old");
    const fees = await category(a, "Bank fees");
    await transfer(a, bank.id, cash.id, "1200", { fee: { amount: "5", categoryId: fees.id }, note: "atm\nwithdrawal" });
    await transfer(a, bank.id, old.id, "10");
    await gap(a).removeAccountsById({ path: { id: old.id }, header: match(1) });

    // A three-step edit chain, a delete, a delete + undo, a note and a time.
    const first = await a.repos.finance.addTransaction({ kind: "expense", amountToman: 100, category: "food", title: "lunch", day: today, time: null, note: "with Sam\nsecond line" });
    const second = await a.repos.finance.updateTransaction(first.id, { amountToman: 120 });
    await a.repos.finance.updateTransaction(second.id, { amountToman: 150, category: "housing" });
    const gone = await spend(a, "gone", 7);
    await a.repos.finance.removeTransaction(gone.id);
    const undone = await spend(a, "undone", 9);
    const removed = await a.repos.finance.removeTransaction(undone.id);
    await a.repos.finance.restoreTransaction(removed);
    await a.repos.finance.addTransaction({ kind: "income", amountToman: 1000.55, category: null, title: "salary", day: today, time: "00:01" });
    // A row from before the ledger: no account.
    await a.db.table("financeTransactions").add({ id: crypto.randomUUID(), kind: "expense", amountToman: 3, amountRial: "30.00", category: "health", title: "legacy", day: today, time: null, rev: 1, updatedAt: 1 });

    await a.repos.finance.setBudget(today, 900);
    const budget = await gap(a).createBudgets({ header: key(), body: { name: "Fees", currency: "IRR", limit: "50", categoryId: fees.id, period: "WEEKLY" } });
    await gap(a).createBudgetsByIdPeriods({ path: { id: budget.id }, header: match(1), body: { date: today } });
    const old2 = await gap(a).createBudgets({ header: key(), body: { name: "Closed", currency: "IRR", limit: "5", period: "MONTHLY" } });
    await gap(a).createBudgetsByIdPeriods({ path: { id: old2.id }, header: match(1), body: { date: today } });
    await gap(a).removeBudgetsById({ path: { id: old2.id }, header: match(1) });
    const goal = await gap(a).createSavingsGoals({ header: key(), body: { name: "Car", currency: "IRR", target: "100000", mode: "ACCOUNT", accountId: bank.id } });
    await gap(a).createSavingsGoals({ header: key(), body: { name: "Trip", currency: "IRR", target: "500", mode: "MANUAL", manualAmount: "20" } });
    await gap(a).updateSavingsGoalsById({ path: { id: goal.id }, header: match(1), body: { target: "200000" } });
    const bill = await a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null } });
    await a.repos.bills.update(bill, { amountRial: "800" }, addDaysToDay(today, 1));
    const water = await a.repos.bills.create({ name: "Water", kind: "expense", amountRial: "40", dueDay: today, repeat: null });
    await a.repos.bills.recordPayment(water, today);

    await a.turnOn();
    await settle(a);
    await b.turnOn();
    await settle(b, a);
    const cloud = await converged(user, a, b);
    expect(cloud.live.filter((t) => t.billId)).toHaveLength(1); // the payment is posted once
    expect((await rows(b, "financeTransactions")).map((r) => String(r.title)).sort()).toEqual(["Water", "legacy", "lunch", "salary", "undone"]);
    expect(Object.keys(await localBalances(b)).sort()).toEqual(["Bank", "Cash", "Old"]);
    // The history travels too: the same versions on both devices, none twice.
    const history = async (d: Device) => (await rows(d, "financeSavingsVersions")).map((v) => JSON.stringify([v.name, v.target, v.mode, v.manualAmount, v.archived])).sort();
    expect(await history(b)).toHaveLength(3);
    expect(await history(b)).toEqual(await history(a));
    const monthA = await a.repos.finance.month(today);
    expect(await b.repos.finance.month(today)).toEqual(monthA);
    // Nothing is created twice by further cycles.
    await settle(a, b);
    expect((await server(user)).txs.length).toBe(cloud.txs.length);
  });

  it("keeps double entry equal on both devices after offline edits on both, and never doubles after lost responses", async () => {
    let bank = "";
    let cash = "";
    const { user, a, b } = await linked(async (a) => {
      bank = (await account(a, "Bank", { opening: { amount: "10000", direction: "IN" } })).id;
      cash = (await account(a, "Cash")).id;
      await spend(a, "base");
    });
    await transfer(a, bank, cash, "300");
    await spend(a, "from A", 11);
    await transfer(b, cash, bank, "50");
    await transfer(b, bank, cash, "1");
    await spend(b, "from B", 22);
    await b.repos.finance.updateTransaction((await byTitle(b, "base")).id, { amountToman: 90 });
    await settle(a, b);
    await converged(user, a, b);

    for (const change of [
      () => transfer(a, bank, cash, "7"),
      async () => a.repos.finance.updateTransaction((await byTitle(a, "from A")).id, { amountToman: 12 }),
      async () => a.repos.finance.removeTransaction((await byTitle(a, "from B")).id),
    ]) {
      const before = (await server(user)).txs.length;
      await change();
      a.state.fault = "drop-push-response";
      expect((await a.run()).state).toBe("offline");
      a.restart();
      await settle(a, b);
      const after = (await converged(user, a, b)).txs.length;
      expect(after - before).toBeLessThanOrEqual(2);
      expect(after).toBeGreaterThan(before);
    }
    // Killed before the send: the same bytes go out later, once.
    const before = (await server(user)).txs.length;
    await transfer(a, bank, cash, "2");
    a.state.fault = "fail-before-push";
    await a.run();
    a.restart();
    await settle(a, b);
    expect((await converged(user, a, b)).txs.length).toBe(before + 1);
  });

  it("two devices acting on the same entry: same action converges, different corrections wait for the person", async () => {
    const titles = ["del-del", "fix-fix-mine", "fix-fix-theirs", "del-fix", "fix-del", "undo-undo", "same-fix"];
    const { user, a, b } = await linked(async (a) => {
      for (const title of titles) await spend(a, title);
    });
    const act = async (d: Device, title: string, amount: number | "delete") => {
      const id = (await byTitle(d, title)).id;
      return amount === "delete" ? d.repos.finance.removeTransaction(id) : d.repos.finance.updateTransaction(id, { amountToman: amount });
    };
    await act(a, "del-del", "delete");
    await act(b, "del-del", "delete");
    await act(a, "del-fix", "delete");
    await act(b, "del-fix", 130);
    await act(a, "fix-del", 140);
    await act(b, "fix-del", "delete");
    for (const d of [a, b]) await d.repos.finance.restoreTransaction(await act(d, "undo-undo", "delete"));
    await settle(a, b);
    await converged(user, a, b);
    const amounts = async (d: Device) => Object.fromEntries((await rows(d, "financeTransactions")).map((r) => [String(r.title), Number(r.amountToman)]));
    expect(await amounts(a)).toEqual({ "fix-fix-mine": 100, "fix-fix-theirs": 100, "same-fix": 100, "del-fix": 130, "fix-del": 140, "undo-undo": 100 });

    await act(a, "same-fix", 101);
    await act(b, "same-fix", 101);
    await act(a, "fix-fix-mine", 200);
    await act(b, "fix-fix-mine", 300);
    await act(a, "fix-fix-theirs", 210);
    await act(b, "fix-fix-theirs", 310);
    await settle(a, b);
    // B keeps its own corrections, counted once, until the person decides.
    expect((await amounts(b))["fix-fix-mine"]).toBe(300);
    expect((await rows(b, "financeTransactions")).filter((r) => String(r.title).startsWith("fix-fix"))).toHaveLength(2);
    const open = await b.engine.listRecovery();
    expect(open.map((e) => e.kind)).toEqual(["conflict", "conflict"]);
    for (const entry of open) {
      const mine = JSON.stringify(entry.local).includes("-3000.00");
      await b.engine.resolve(entry.id, mine ? "mine" : "theirs");
    }
    await settle(b, a, b);
    await converged(user, a, b);
    expect(await amounts(a)).toMatchObject({ "same-fix": 101, "fix-fix-mine": 300, "fix-fix-theirs": 210 });
    expect(await rows(a, "financeTransactions")).toHaveLength(7 - 1);
  });

  it("accounts, categories, budgets, periods, savings and bills: edit, archive, conflicts, payments on two devices", async () => {
    const ids = { bank: "", cat: "", budget: "", period: "", goal: "", bill: "" };
    const { user, a, b } = await linked(async (a) => {
      ids.bank = (await account(a, "Bank", { opening: { amount: "10000", direction: "IN" } })).id;
      ids.cat = (await category(a, "Home")).id;
      ids.budget = (await gap(a).createBudgets({ header: key(), body: { name: "Home", currency: "IRR", limit: "50", categoryId: ids.cat, period: "MONTHLY" } })).id;
      ids.goal = (await gap(a).createSavingsGoals({ header: key(), body: { name: "Trip", currency: "IRR", target: "500", mode: "MANUAL", manualAmount: "20" } })).id;
      ids.bill = (await a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: { frequency: "weekly", interval: 1, weekdays: [], until: null, count: null } })).id;
    });
    // Both devices offline make the same month's period.
    const period = async (d: Device) => gap(d).createBudgetsByIdPeriods({ path: { id: ids.budget }, header: match((await d.db.table("financeBudgetDefs").get(ids.budget)).rev), body: { date: today } });
    await period(a);
    await period(b);
    const rev = async (d: Device, table: string, id: string) => match((await d.db.table(table).get(id)).rev);
    const bill = async (d: Device) => (await d.repos.bills.list(false)).find((x) => x.id === ids.bill)!;
    await gap(a).updateAccountsById({ path: { id: ids.bank }, header: await rev(a, "financeAccounts", ids.bank), body: { name: "Main bank" } });
    await gap(b).updateCategoriesById({ path: { id: ids.cat }, header: await rev(b, "financeCategories", ids.cat), body: { position: 3 } });
    await gap(a).updateCategoriesById({ path: { id: ids.cat }, header: await rev(a, "financeCategories", ids.cat), body: { name: "House" } });
    await gap(a).updateBudgetsById({ path: { id: ids.budget }, header: await rev(a, "financeBudgetDefs", ids.budget), body: { limit: "60" } });
    await gap(b).updateSavingsGoalsById({ path: { id: ids.goal }, header: await rev(b, "financeSavings", ids.goal), body: { manualAmount: "33" } });
    await a.repos.bills.update(await bill(a), { amountRial: "900" }, today);
    await settle(a, b, a);
    await converged(user, a, b);
    expect(await rows(a, "financeBudgetPeriods")).toHaveLength(1);

    // Payments: lost response, and both devices paying one occurrence.
    const pay = async (d: Device, day: string) => d.repos.bills.recordPayment(await bill(d), day);
    await pay(a, today);
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await settle(a, b);
    expect((await converged(user, a, b)).live.filter((t) => t.billId)).toHaveLength(1);
    await a.repos.bills.update(await bill(a), { repeat: { frequency: "daily", interval: 1, weekdays: [], until: null, count: null } }, addDaysToDay(today, 1));
    await settle(a, b);
    // Two-sided important field: the person decides.
    const goalTarget = async (d: Device, target: string) => gap(d).updateSavingsGoalsById({ path: { id: ids.goal }, header: await rev(d, "financeSavings", ids.goal), body: { target } });
    const budgetLimit = async (d: Device, limit: string) => gap(d).updateBudgetsById({ path: { id: ids.budget }, header: await rev(d, "financeBudgetDefs", ids.budget), body: { limit } });
    const rename = async (d: Device, table: string, id: string, call: string, name: string) => gap(d)[call]({ path: { id }, header: await rev(d, table, id), body: { name } });
    const limit = async (d: Device, value: string) => {
      const periodId = String((await rows(d, "financeBudgetPeriods"))[0]!.id); // each device keeps its own local id
      return gap(d).updateBudgetsByIdPeriodsByPeriodId({ path: { id: ids.budget, periodId }, header: await rev(d, "financeBudgetPeriods", periodId), body: { limit: value } });
    };
    for (const [d, n] of [[a, "1"], [b, "2"]] as const) {
      await rename(d, "financeAccounts", ids.bank, "updateAccountsById", `Bank ${n}`);
      await rename(d, "financeCategories", ids.cat, "updateCategoriesById", `Cat ${n}`);
      await goalTarget(d, `${n}000`);
      await budgetLimit(d, `${n}00`);
      await limit(d, `${n}5`);
      await d.repos.bills.update(await bill(d), { name: `Rent ${n}` }, addDaysToDay(today, 2));
    }
    await settle(a, b);
    const open = await b.engine.listRecovery();
    expect(open.map((e) => e.type).sort()).toEqual(["FINANCE_ACCOUNT", "FINANCE_BILL", "FINANCE_BUDGET", "FINANCE_BUDGET_PERIOD", "FINANCE_CATEGORY", "FINANCE_SAVINGS_GOAL"]);
    for (const entry of open) await b.engine.resolve(entry.id, "mine");
    await settle(b, a, b);
    await converged(user, a, b);
    expect(Object.keys(await localBalances(a))).toEqual(["Bank 2"]);

    // Lost responses on creates, and archive (there is no delete) after offline use.
    const spare = await account(a, "Spare");
    await transfer(a, ids.bank, spare.id, "4");
    await gap(a).removeAccountsById({ path: { id: spare.id }, header: match(1) });
    const temp = await category(a, "Temp");
    a.state.fault = "drop-push-response";
    await a.run();
    a.restart();
    await gap(a).removeCategoriesById({ path: { id: temp.id }, header: match((await a.db.table("financeCategories").get(temp.id)).rev) });
    await gap(a).removeSavingsGoalsById({ path: { id: ids.goal }, header: await rev(a, "financeSavings", ids.goal) });
    await gap(a).removeBudgetsById({ path: { id: ids.budget }, header: await rev(a, "financeBudgetDefs", ids.budget) });
    await a.repos.bills.setArchived(await bill(a), true, addDaysToDay(today, 3));
    await settle(a, b);
    await converged(user, a, b);
    const cloud = await server(user);
    expect(await cloud.list("finance/categories?limit=100&archived=true")).toHaveLength(1);
    expect(await cloud.list("finance/bills?limit=100&archived=true")).toHaveLength(1);
  });

  it("sends a bill version dated before today", async () => {
    const { a } = await pair();
    const past = addDaysToDay(today, -40);
    const bill = await a.repos.bills.create({ name: "Old rent", kind: "expense", amountRial: "1", dueDay: past, repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null } });
    await a.repos.bills.update(bill, { amountRial: "2" }, addDaysToDay(today, -10));
    await a.turnOn();
    await settle(a);
    expect((await a.engine.status()).refused).toEqual([]);
    expect((await a.run()).state).toBe("synced");
    expect((await rows(a, "financeBillVersions")).length).toBe(2);
  });

  it("resends a lost create and a lost edit of every catalog type exactly once", async () => {
    const { user, a, b } = await linked();
    const lost = async (change: () => Promise<unknown>) => {
      await change();
      a.state.fault = "drop-push-response";
      expect((await a.run()).state).toBe("offline");
      a.restart();
      await settle(a, b);
      await converged(user, a, b);
    };
    const first = async (table: string) => (await rows(a, table))[0] as unknown as { id: string; rev: number };
    const patch = async (call: string, table: string, body: Record<string, unknown>) => {
      const row = await first(table);
      await gap(a)[call]({ path: { id: row.id }, header: match(row.rev), body });
    };
    await lost(() => account(a, "Bank"));
    await lost(() => patch("updateAccountsById", "financeAccounts", { name: "Bank 2" }));
    await lost(() => category(a, "Home"));
    await lost(() => patch("updateCategoriesById", "financeCategories", { name: "House" }));
    await lost(() => gap(a).createBudgets({ header: key(), body: { name: "B", currency: "IRR", limit: "5", period: "MONTHLY" } }));
    await lost(() => patch("updateBudgetsById", "financeBudgetDefs", { limit: "6" }));
    await lost(async () => {
      const budget = await first("financeBudgetDefs");
      await gap(a).createBudgetsByIdPeriods({ path: { id: budget.id }, header: match(budget.rev), body: { date: today } });
    });
    await lost(async () => {
      const period = await first("financeBudgetPeriods");
      await gap(a).updateBudgetsByIdPeriodsByPeriodId({ path: { id: (await first("financeBudgetDefs")).id, periodId: period.id }, header: match(period.rev), body: { limit: "8" } });
    });
    await lost(() => gap(a).createSavingsGoals({ header: key(), body: { name: "Trip", currency: "IRR", target: "500", mode: "MANUAL", manualAmount: "0" } }));
    await lost(() => patch("updateSavingsGoalsById", "financeSavings", { manualAmount: "3" }));
    await lost(() => a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "7", dueDay: today, repeat: null }));
    await lost(async () => a.repos.bills.update((await a.repos.bills.list(false))[0]!, { amountRial: "8" }, today));
    const cloud = await server(user);
    for (const path of ["accounts", "categories", "budgets", "bills", "savings-goals"]) expect(await cloud.list(`finance/${path}?limit=100`)).toHaveLength(1);
  });

  it("applies what was done online: a reversed transfer, a paid bill, a categorised bill", async () => {
    let bank = "";
    const { user, a, b } = await linked(async (a) => {
      bank = (await account(a, "Bank", { opening: { amount: "1000", direction: "IN" } })).id;
      const cash = (await account(a, "Cash")).id;
      await transfer(a, bank, cash, "100");
    });
    const transferred = (await server(user)).txs.find((t) => t.type === "TRANSFER")!;
    await rest(user, "POST", `finance/transactions/${transferred.id}/reverse`, {}, { ...key(), ...match(1) });
    const cat = (await rest(user, "POST", "finance/categories", { name: "Utilities", kind: "EXPENSE", position: 0 }, key())) as unknown as { id: string };
    const bill = (await rest(user, "POST", "finance/bills", { name: "Power", accountId: bank, amount: "30", categoryId: cat.id, dueDate: today, schedule: null }, key())) as unknown as { id: string; revision: number };
    await rest(user, "POST", `finance/bills/${bill.id}/pay`, { occurrenceKey: today }, { ...key(), ...match(bill.revision) });
    await settle(a, b);
    await converged(user, a, b);
    expect(await localBalances(a)).toEqual({ Bank: "970.00", Cash: "0.00" });
    expect((await a.repos.bills.preview(bill.id, today, today))[0]!.state).toBe("paid");
    // A local edit of the bill keeps the category the server holds.
    await a.repos.bills.update((await a.repos.bills.list(false))[0]!, { name: "Electricity" }, today);
    await settle(a, b);
    await converged(user, a, b);
    const bills = (await (await server(user)).list("finance/bills?limit=100")) as unknown as { name: string; categoryId: string }[];
    expect(bills[0]).toMatchObject({ name: "Electricity", categoryId: cat.id });
  });

  it("plans edits made while Sync was off when it is turned on again", async () => {
    const { user, a, b } = await linked((a) => spend(a, "kept"));
    await a.engine.disable();
    await a.repos.finance.updateTransaction((await byTitle(a, "kept")).id, { amountToman: 55 });
    await spend(a, "offline", 5);
    await a.turnOn();
    await settle(a, b);
    await converged(user, a, b);
    expect((await server(user)).live).toHaveLength(2);
  });

  /* A command queued before the network failed is refused: the server then names the entry acted on. */
  it.each([
    ["correct", "correct", -2000, -3000],
    ["correct", "delete", -3000, -3000],
    ["delete", "correct", -2000, -2000],
    ["delete", "delete", 0, 0],
  ] as const)("a queued %s that raced another device's %s", async (queuedAction, other, beforeDecision, final) => {
    const { user, a, b } = await linked((a) => spend(a, "race"));
    const act = async (d: Device, action: string, amount: number) => {
      const id = (await byTitle(d, "race")).id;
      return action === "delete" ? d.repos.finance.removeTransaction(id) : d.repos.finance.updateTransaction(id, { amountToman: amount });
    };
    await act(b, queuedAction, 300);
    b.state.fault = "fail-before-push";
    await b.run();
    b.restart();
    await act(a, other, 200);
    await settle(a, b);
    if (queuedAction === "correct" && other === "correct") {
      // Two corrections: B keeps its own, counted once, until the person decides.
      expect(Object.values(await localBalances(b))).toEqual(["-3000.00"]);
      expect(Object.values((await server(user)).balances)).toEqual([`${beforeDecision}.00`]);
      const [entry, ...rest] = await b.engine.listRecovery();
      expect({ kind: entry?.kind, rest }).toEqual({ kind: "conflict", rest: [] });
      await b.engine.resolve(entry!.id, "mine");
      await settle(b, a, b);
    }
    const cloud = await converged(user, a, b);
    expect(Object.values(cloud.balances)).toEqual([final === 0 ? "0.00" : `${final}.00`]);
  });

  it("sends nothing about an entry nobody touched when Sync is turned on again", async () => {
    const { user, a, b } = await linked(async (a) => {
      await a.repos.finance.addTransaction({ kind: "expense", amountToman: 5, category: "other", title: "misc", day: today, time: null });
      const bill = await a.repos.bills.create({ name: "Water", kind: "expense", amountRial: "40", dueDay: today, repeat: null });
      await a.repos.bills.recordPayment(bill, today); // posted by the server without a category
    });
    await settle(a, b);
    const before = (await converged(user, a, b)).txs.length;
    for (const d of [a, b]) {
      await d.engine.disable();
      await d.turnOn();
    }
    await settle(a, b);
    await settle(a, b);
    expect((await converged(user, a, b)).txs.length).toBe(before);
  });

  it("'keep mine' survives a lost response: one amount, and the replaced entries stay in history", async () => {
    const { user, a, b } = await linked((a) => spend(a, "race"));
    const fix = async (d: Device, amount: number) => d.repos.finance.updateTransaction((await byTitle(d, "race")).id, { amountToman: amount });
    await fix(b, 300);
    await fix(a, 200);
    await settle(a, b);
    const [entry] = await b.engine.listRecovery();
    await b.engine.resolve(entry!.id, "mine");
    b.state.fault = "drop-push-response";
    expect((await b.run()).state).toBe("offline");
    b.restart();
    await settle(b, a, b);
    const cloud = await converged(user, a, b);
    expect(Object.values(cloud.balances)).toEqual(["-3000.00"]);
    expect(cloud.live).toHaveLength(1);
    // Original, A's correction: both reversed, both still listed on B.
    expect((await rows(b, "financeTxHistory")).filter((r) => String(r.state) === "REVERSED")).toHaveLength(2);
  });

  it.each([false, true])("a refused queued correction is not forgotten (made while Sync was off: %s)", async (whileOff) => {
    const { user, a, b } = await linked((a) => spend(a, "race"));
    if (whileOff) await b.engine.disable();
    await b.repos.finance.updateTransaction((await byTitle(b, "race")).id, { amountToman: 300 });
    if (whileOff) await b.turnOn();
    b.state.fault = "fail-before-push";
    await b.run();
    b.restart();
    await a.repos.finance.removeTransaction((await byTitle(a, "race")).id);
    await settle(a, b);
    await settle(a, b);
    expect(Object.values((await converged(user, a, b)).balances)).toEqual(["-3000.00"]);
  });

  it("queued undo and queued bill payment that raced the other device's", async () => {
    const { user, a, b } = await linked(async (a) => {
      await spend(a, "undo");
      await a.repos.bills.create({ name: "Water", kind: "expense", amountRial: "40", dueDay: today, repeat: null });
    });
    const removed = await a.repos.finance.removeTransaction((await byTitle(a, "undo")).id);
    await settle(a, b);
    const pay = async (d: Device) => d.repos.bills.recordPayment((await d.repos.bills.list(false))[0]!, today);
    await b.repos.finance.restoreTransaction(removed);
    await pay(b);
    b.state.fault = "fail-before-push";
    await b.run();
    b.restart();
    await a.repos.finance.restoreTransaction(removed);
    await pay(a);
    await settle(a, b);
    await settle(a, b);
    const cloud = await converged(user, a, b);
    expect(cloud.live).toHaveLength(2);
    expect(Object.values(cloud.balances)).toEqual(["-1040.00"]);
  });

  it("posts a queued payment before archiving its account", async () => {
    let bank = "";
    const { user, a, b } = await linked(async (a) => {
      bank = (await account(a, "Bank", { opening: { amount: "100", direction: "IN" } })).id;
      await a.repos.bills.create({ name: "Water", kind: "expense", amountRial: "40", dueDay: today, repeat: null });
    });
    await settle(a);
    await a.repos.bills.recordPayment((await a.repos.bills.list(false))[0]!, today);
    await gap(a).removeAccountsById({ path: { id: bank }, header: match((await a.db.table("financeAccounts").get(bank)).rev) });
    await settle(a, b);
    await settle(a, b);
    expect((await converged(user, a, b)).balances).toEqual({ Bank: "60.00" });
  });

  it("enables a second device that already has its own money and month budget", async () => {
    const { user, a, b } = await pair();
    await spend(a, "theirs", 4);
    await a.repos.finance.setBudget(today, 900);
    await a.turnOn();
    await settle(a);
    await spend(b, "mine", 2);
    await b.repos.finance.setBudget(today, 500);
    await b.turnOn();
    await settle(b, a);
    await settle(b, a);
    const cloud = await converged(user, a, b);
    // Each device made its own "Personal" and month budget before they met: both are kept, nothing is merged.
    expect(cloud.balances).toEqual({ Personal: "-20.00", "Personal#2": "-40.00" });
    expect((await rows(a, "financeBudgetDefs")).length).toBe(2);
    console.log("month budget shown", (await a.repos.finance.month(today)).budgetToman, (await b.repos.finance.month(today)).budgetToman);
  });
});
