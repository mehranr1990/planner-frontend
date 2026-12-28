import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock, getPlannerToday } from "@/data/clock";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { billMark, recordMarkedExpense } from "@/local/sync/bill-marks";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createAccount, createDevice, rest, type Account, type Device } from "./device";

/* "Ticked as paid" against the real server: exactly one expense and the right balance, whatever happens in between. */

enableRealPlannerClock();
const today = getPlannerToday();
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
const monthly = { frequency: "monthly" as const, interval: 1, weekdays: [], until: null, count: null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gap = (d: Device) => createLocalFinancePersonalGap(d.db, makeRepoContext()).finance as any;
const rows = async (d: Device, table: string) => (await d.db.table(table).toArray()) as Record<string, never>[];
const entries = (d: Device) => rows(d, "financeTransactions") as unknown as Promise<{ id: string; title: string; kind: string; amountRial: string; billId?: string }[]>;
const theBill = async (d: Device) => (await d.repos.bills.list(false))[0]!;
const pay = async (d: Device) => d.repos.bills.recordPayment(await theBill(d), today);
const stateOf = async (d: Device) => (await d.repos.bills.preview((await theBill(d)).id, today, today))[0]!.state;
const rent = (d: Device, over: { name?: string; kind?: "expense" | "income"; dueDay?: string } = {}) => d.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: monthly, ...over });

async function settle(...devices: Device[]) {
  for (let round = 0; round < 4; round++) for (const d of devices) await d.run();
}

async function balances(d: Device) {
  const all = [...(await gap(d).getAccounts({ query: {} })).items] as { name: string; balance: string }[];
  return all.map((a) => `${a.name}=${a.balance}`).sort();
}

type ServerTx = { id: string; type: string; effect: string; state: string; billId: string | null; note: string | null; postings: { amount: string }[] };
async function server(user: Account) {
  const list = async (path: string) => ((await rest(user, "GET", path)) as unknown as { items: never[] }).items;
  const accounts = (await list("finance/accounts?limit=100")) as unknown as { name: string; balance: string }[];
  const txs = (await list("finance/transactions?limit=100")) as unknown as ServerTx[];
  // The Bank's opening balance is an ADJUSTMENT: counted in `txs`, not among the live income/expense entries.
  return { balances: accounts.map((a) => `${a.name}=${a.balance}`).sort(), txs, live: txs.filter((t) => t.effect === "POSTED" && t.state === "POSTED" && t.type !== "ADJUSTMENT") };
}

/**
 * The end state of a scenario: the server holds `total` entries of which the live ones have `amounts`; every device
 * shows the same live entries and balances; nothing is unsent; further cycles change nothing.
 */
async function expectLedger(user: Account, devices: Device[], expected: { total: number; amounts: string[]; balance: string; account?: string }) {
  await settle(...devices);
  for (let extra = 0; extra < 2; extra++) {
    const cloud = await server(user);
    expect(cloud.txs.map((t) => `${t.effect}/${t.state}`)).toHaveLength(expected.total);
    expect(cloud.live.map((t) => t.postings[0]!.amount).sort()).toEqual([...expected.amounts].sort());
    const balance = [`${expected.account ?? "Bank"}=${expected.balance}`];
    expect(cloud.balances).toEqual(balance);
    for (const d of devices) {
      expect(await balances(d)).toEqual(balance);
      expect((await entries(d)).map((e) => `${e.kind === "expense" ? "-" : ""}${e.amountRial}`).sort()).toEqual([...expected.amounts].sort());
      const status = await d.engine.status();
      expect({ held: status.held, refused: status.refused, conflicts: status.conflicts, waiting: status.waiting }).toEqual({ held: [], refused: [], conflicts: 0, waiting: [] });
      // "synced" is reported only when nothing is pending (rows written while Sync was off stay in the outbox unused).
      expect((await d.run()).state).toBe("synced");
    }
    await settle(...devices);
  }
}

/** A and B linked; both have a Bank account holding 10000 and the Rent bill. */
async function pair(bill: Parameters<typeof rent>[1] = {}) {
  const user = await createAccount();
  const a = await createDevice(user);
  const b = await createDevice(user);
  await a.turnOn();
  await a.run();
  await gap(a).createAccounts({ header: key(), body: { name: "Bank", currency: "IRR", opening: { amount: "10000", direction: "IN" } } });
  await rent(a, bill);
  await settle(a);
  await b.turnOn();
  await settle(b, a);
  expect(await balances(b)).toEqual(["Bank=10000.00"]);
  return { user, a, b };
}
const serverPayments = async (user: Account) => (await server(user)).txs.filter((t) => t.billId);

describe("bill payments against the real server", () => {
  it("offline, no account: one expense at once; after Sync it exists once, linked to the bill, also on a second device", async () => {
    const user = await createAccount();
    const a = await createDevice(user);
    a.state.fault = "offline";
    await rent(a);
    await pay(a);
    expect((await entries(a)).map((e) => [e.title, e.amountRial])).toEqual([["Rent", "700.00"]]);
    expect(await balances(a)).toEqual(["Personal=-700.00"]);
    a.state.fault = "none";
    await a.turnOn();
    const b = await createDevice(user);
    await settle(a);
    await b.turnOn();
    await expectLedger(user, [a, b], { total: 1, amounts: ["-700.00"], balance: "-700.00", account: "Personal" });
    expect((await serverPayments(user)).map((t) => [t.id, t.note])).toEqual([[(await entries(a))[0]!.id, null]]);
    expect((await entries(b))[0]).toMatchObject({ id: (await entries(a))[0]!.id, title: "Rent" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["paid", "paid"]);
    await expect(pay(b)).rejects.toMatchObject({ code: "conflict" });
    // The payment left the client only as BILL_PAY.
    expect(a.pushes.join("")).toContain("FINANCE_BILL_PAY");
    expect(a.pushes.join("")).not.toContain("FINANCE_TX_POST");
  });

  it("lost response and a killed send: the retry posts nothing twice", async () => {
    for (const fault of ["drop-push-response", "fail-before-push"] as const) {
      const { user, a, b } = await pair();
      await pay(a);
      a.state.fault = fault;
      expect((await a.run()).state).toBe("offline");
      a.restart();
      await expectLedger(user, [a, b], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    }
  });

  it("both devices tick the same occurrence offline: one expense", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    expect([await balances(a), await balances(b)]).toEqual([["Bank=9300.00"], ["Bank=9300.00"]]);
    await expectLedger(user, [a, b], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    expect(await serverPayments(user)).toHaveLength(1);
    expect([await stateOf(a), await stateOf(b)]).toEqual(["paid", "paid"]);
  });

  it("the second device's payment is already queued when the first one's lands: refused, then merged", async () => {
    const { user, a, b } = await pair();
    await pay(b);
    b.state.fault = "fail-before-push";
    await b.run();
    expect(await b.db.table("syncOps").count()).toBe(1);
    await pay(a);
    await settle(a);
    b.restart();
    await expectLedger(user, [b, a], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["paid", "paid"]);
  });

  it("the second device ticked and deleted its expense offline: the first device's payment stands, once", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    await b.repos.finance.removeTransaction((await entries(b))[0]!.id);
    await expectLedger(user, [a, b], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["paid", "paid"]);
  });

  it("the second device corrected its own expense offline: it becomes a correction of the one payment", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    await b.repos.finance.updateTransaction((await entries(b))[0]!.id, { amountToman: 65 });
    // opening + payment + reversal + replacement
    await expectLedger(user, [a, b], { total: 4, amounts: ["-650.00"], balance: "9350.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["reversed", "reversed"]);
  });

  for (const undone of [false, true])
    it(`the first device paid${undone ? ", deleted and undid it" : " and deleted it"}, before the second (not yet told) ticked: ${undone ? "still one expense" : "the second one's expense stays"}`, async () => {
      const { user, a, b } = await pair();
      await pay(a);
      await settle(a);
      const removed = await a.repos.finance.removeTransaction((await entries(a))[0]!.id);
      if (undone) await a.repos.finance.restoreTransaction(removed);
      await settle(a);
      await pay(b);
      // opening, payment, reversal, then either the undo's copy or B's own entry
      await expectLedger(user, [b, a], { total: 4, amounts: ["-700.00"], balance: "9300.00" });
      expect([await stateOf(a), await stateOf(b)]).toEqual(undone ? ["paid", "paid"] : ["reversed", "reversed"]);
    });

  it("the amount was changed and sent by the first device before the second paid the old one: the server's amount wins", async () => {
    const { user, a, b } = await pair();
    await a.repos.bills.update(await theBill(a), { amountRial: "900" }, today);
    await settle(a);
    await pay(b);
    expect(await balances(b)).toEqual(["Bank=9300.00"]);
    await expectLedger(user, [b, a], { total: 2, amounts: ["-900.00"], balance: "9100.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["paid", "paid"]);
  });

  it("paid and deleted before it was ever sent: posted and reversed once", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await a.repos.finance.removeTransaction((await entries(a))[0]!.id);
    await expectLedger(user, [a, b], { total: 3, amounts: [], balance: "10000.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["reversed", "reversed"]);
    await expect(pay(b)).rejects.toMatchObject({ code: "conflict" });
  });

  it("reversed after Sync, then undone on the other device", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await settle(a, b);
    const removed = await b.repos.finance.removeTransaction((await entries(b))[0]!.id);
    await expectLedger(user, [b, a], { total: 3, amounts: [], balance: "10000.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["reversed", "reversed"]);
    await b.repos.finance.restoreTransaction(removed);
    await expectLedger(user, [b, a], { total: 4, amounts: ["-700.00"], balance: "9300.00" });
    expect([await stateOf(a), await stateOf(b)]).toEqual(["paid", "paid"]);
    expect((await entries(a))[0]!.title).toBe("Rent");
  });

  it("paid, then the bill is changed and archived before Sync: the payment goes first, with the amount paid", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    const changed = await a.repos.bills.update(await theBill(a), { amountRial: "900" }, today);
    await a.repos.bills.setArchived(changed, true, addDaysToDay(today, 1));
    await expectLedger(user, [a, b], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    expect(await serverPayments(user)).toHaveLength(1);
    const cloudBill = ((await rest(user, "GET", "finance/bills?limit=100&archived=true")) as unknown as { items: { archived: boolean }[] }).items;
    expect(cloudBill).toEqual([expect.objectContaining({ archived: true })]);
  });

  it("a payment of a version the server refuses (dated before today) stays here and is never called synced", async () => {
    // Due monthly since a month ago, so a version dated yesterday rules today's occurrence.
    const { user, a } = await pair({ dueDay: addDaysToDay(today, -31) });
    const due = (await a.repos.bills.preview((await theBill(a)).id, addDaysToDay(today, -1), addDaysToDay(today, 31)))[0]!.key;
    await a.repos.bills.update(await theBill(a), { amountRial: "800" }, addDaysToDay(today, -1));
    await a.repos.bills.recordPayment(await theBill(a), due);
    for (let round = 0; round < 3; round++) await a.run();
    expect(await serverPayments(user)).toHaveLength(0);
    expect((await entries(a)).map((e) => e.amountRial)).toEqual(["800.00"]);
    expect(await balances(a)).toEqual(["Bank=9200.00"]);
    const status = await a.engine.status();
    expect(status.refused.length).toBeGreaterThan(0);
    expect((await a.run()).state).not.toBe("synced");
  });

  it("an income bill records income once", async () => {
    const { user, a, b } = await pair({ name: "Salary", kind: "income" });
    await pay(a);
    await pay(b);
    await expectLedger(user, [a, b], { total: 2, amounts: ["700.00"], balance: "10700.00" });
  });

  it("a bill made online in another currency, with a category: paid offline, posted once on its own account", async () => {
    const user = await createAccount();
    const post = async (path: string, body: unknown) => (await rest(user, "POST", path, body, key())) as unknown as { id: string };
    const usd = await post("finance/accounts", { name: "Dollar", currency: "USD" });
    const food = await post("finance/categories", { name: "Food", kind: "EXPENSE", position: 0 });
    await post("finance/bills", { name: "Hosting", accountId: usd.id, type: "EXPENSE", amount: "5.50", categoryId: food.id, dueDate: today, timezone: "Asia/Tehran" });
    const a = await createDevice(user);
    const b = await createDevice(user);
    await a.turnOn();
    await settle(a);
    a.state.fault = "offline";
    await pay(a);
    expect(await balances(a)).toEqual(["Dollar=-5.50"]);
    a.state.fault = "none";
    await settle(a);
    await b.turnOn();
    for (let extra = 0; extra < 2; extra++) {
      await settle(a, b);
      const cloud = await server(user);
      expect(cloud.txs.map((t) => [t.billId !== null, t.postings[0]!.amount, t.effect, t.state])).toEqual([[true, "-5.50", "POSTED", "POSTED"]]);
      for (const d of [a, b]) {
        expect(await balances(d)).toEqual(["Dollar=-5.50"]);
        expect(await rows(d, "financeLedger")).toHaveLength(1);
        expect(await rows(d, "financeTransactions")).toHaveLength(0);
        expect((await d.run()).state).toBe("synced");
        expect(await stateOf(d)).toBe("paid");
      }
    }
  });

  it("a paid mark without an expense is never posted and is reported; another device's payment links to it", async () => {
    const { user, a, b } = await pair();
    // As an earlier version left it: the mark alone.
    const bill = await theBill(a);
    await a.db.table("financeBillPayments").add({ id: `${bill.id}:${today}`, billId: bill.id, key: today, paidAt: Date.now(), rev: 1, updatedAt: 1 });
    await a.db.outbox.add({ opId: crypto.randomUUID(), entityType: "finance-bill-payment", entityId: `${bill.id}:${today}`, op: "create", payload: { billId: bill.id }, status: "pending", createdAt: Date.now(), attempts: 0 });
    await settle(a, b);
    expect((await server(user)).txs).toHaveLength(1); // the opening balance only
    expect(await balances(a)).toEqual(["Bank=10000.00"]);
    expect((await a.engine.status()).waiting.map((w) => w.reason)).toEqual(["bill-mark-only"]);
    await pay(b);
    await expectLedger(user, [b, a], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
  });

  /** As an earlier version left it: the mark alone. */
  async function oldMark(d: Device) {
    const bill = await theBill(d);
    const id = `${bill.id}:${today}`;
    await d.db.table("financeBillPayments").add({ id, billId: bill.id, key: today, paidAt: Date.now(), rev: 1, updatedAt: 1 });
    await d.db.outbox.add({ opId: crypto.randomUUID(), entityType: "finance-bill-payment", entityId: id, op: "create", payload: { billId: bill.id }, status: "pending", createdAt: Date.now(), attempts: 0 });
    return id;
  }

  it("an old mark the person chooses to record: one expense on both devices, once, and nothing left to ask", async () => {
    const { user, a, b } = await pair();
    const id = await oldMark(a);
    await settle(a);
    const [waiting] = (await a.engine.status()).waiting;
    expect(waiting!.reason).toBe("bill-mark-only");
    expect(await billMark(a.db, id)).toMatchObject({ name: "Rent", amount: "700", currency: "IRR", paidDay: today });
    await recordMarkedExpense(a.db, id);
    await expect(recordMarkedExpense(a.db, id)).rejects.toMatchObject({ code: "conflict" });
    await expectLedger(user, [a, b], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    expect(await serverPayments(user)).toHaveLength(1);
    expect((await a.engine.status()).acknowledged).toEqual([]);
  });

  it("a tick from last month, the bill's amount changed and synced since: the amount of that month is recorded", async () => {
    const before = addDaysToDay(today, -31);
    const { user, a, b } = await pair({ dueDay: before });
    const bill = await theBill(a);
    const id = `${bill.id}:${before}`;
    const paidAt = Date.now() - 31 * 86_400_000;
    await a.db.table("financeBillPayments").add({ id, billId: bill.id, key: before, paidAt, rev: 1, updatedAt: 1 });
    await a.db.outbox.add({ opId: crypto.randomUUID(), entityType: "finance-bill-payment", entityId: id, op: "create", payload: { billId: bill.id }, status: "pending", createdAt: paidAt, attempts: 0 });
    await a.repos.bills.update(await theBill(a), { amountRial: "900" }, today);
    await settle(a, b);
    await recordMarkedExpense(a.db, id);
    await expectLedger(user, [a, b], { total: 2, amounts: ["-700.00"], balance: "9300.00" });
    expect((await entries(a))[0]).toMatchObject({ day: before });
  });

  it("an old mark the person keeps here: nothing is posted, it stays named, and can be asked about again", async () => {
    const { user, a } = await pair();
    await oldMark(a);
    await settle(a);
    const [waiting] = (await a.engine.status()).waiting;
    await a.engine.leaveHere(waiting!.record);
    for (let round = 0; round < 2; round++) expect((await a.run()).state).toBe("synced");
    const status = await a.engine.status();
    expect(status.waiting).toEqual([]);
    expect(status.acknowledged).toEqual([{ record: waiting!.record, reason: "bill-mark-only" }]);
    expect((await server(user)).txs).toHaveLength(1);
    await a.engine.leaveHere(waiting!.record, false);
    expect((await a.engine.status()).waiting).toHaveLength(1);
  });
});
