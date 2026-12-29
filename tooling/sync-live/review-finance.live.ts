import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock, getPlannerToday } from "@/data/clock";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { recordMarkedExpense } from "@/local/sync/bill-marks";
import { createBackup, executeRestore, inspectBackup, planRestore, type RestoreMode } from "@/local/backup";
import { profileOf } from "@/local/backup/test-fixtures";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createAccount, createDevice, rest, type Account, type Device } from "./device";

/* Independent finance review: bill payments and money across conflicts, restores and first uploads. */

enableRealPlannerClock();
const today = getPlannerToday();
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
const monthly = { frequency: "monthly" as const, interval: 1, weekdays: [], until: null, count: null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gap = (d: Device) => createLocalFinancePersonalGap(d.db, makeRepoContext()).finance as any;
const rows = async (d: Device, table: string) => (await d.db.table(table).toArray()) as Record<string, never>[];
const theBill = async (d: Device) => (await d.repos.bills.list(false))[0]!;
const pay = async (d: Device, k = today) => d.repos.bills.recordPayment(await theBill(d), k);
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const d of devices) await d.run();
};
const balances = async (d: Device) => ([...(await gap(d).getAccounts({ query: {} })).items] as { name: string; balance: string }[]).map((a) => `${a.name}=${a.balance}`).sort();
type ServerTx = { id: string; type: string; effect: string; state: string; billId: string | null; postings: { amount: string }[] };
async function server(user: Account) {
  const list = async (path: string) => ((await rest(user, "GET", path)) as unknown as { items: never[] }).items;
  const accounts = (await list("finance/accounts?limit=100")) as unknown as { name: string; balance: string }[];
  const txs = (await list("finance/transactions?limit=100")) as unknown as ServerTx[];
  const live = txs.filter((t) => t.effect === "POSTED" && t.state === "POSTED" && t.type !== "ADJUSTMENT");
  return { balances: accounts.map((a) => `${a.name}=${a.balance}`).sort(), txs, amounts: live.map((t) => t.postings[0]!.amount).sort() };
}
async function serverVersions(user: Account) {
  const [bill] = ((await rest(user, "GET", "finance/bills?limit=100")) as unknown as { items: { id: string }[] }).items;
  return ((await rest(user, "GET", `finance/bills/${bill!.id}/history`)) as unknown as { items: { amount: string }[] }).items.map((v) => v.amount).sort();
}

/** Both devices and the server hold the same money, nothing is left to decide, and "synced" is true. */
async function agreed(user: Account, devices: Device[], amounts: string[], balance: string) {
  await settle(...devices);
  const cloud = await server(user);
  expect(cloud.amounts).toEqual([...amounts].sort());
  expect(cloud.balances).toEqual([`Bank=${balance}`]);
  for (const d of devices) {
    expect(await balances(d)).toEqual([`Bank=${balance}`]);
    const status = await d.engine.status();
    expect({ held: status.held, refused: status.refused, conflicts: status.conflicts, waiting: status.waiting }).toEqual({ held: [], refused: [], conflicts: 0, waiting: [] });
    expect((await d.run()).state).toBe("synced");
  }
}

async function pair(dueDay = today) {
  const user = await createAccount();
  const a = await createDevice(user);
  const b = await createDevice(user);
  await a.turnOn();
  await a.run();
  await gap(a).createAccounts({ header: key(), body: { name: "Bank", currency: "IRR", opening: { amount: "10000", direction: "IN" } } });
  await a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay, repeat: monthly });
  await settle(a);
  await b.turnOn();
  await settle(b, a);
  return { user, a, b };
}

async function resolveAll(d: Device, choice: "mine" | "theirs") {
  for (const entry of await d.engine.listRecovery()) await d.engine.resolve(entry.id, choice);
}

describe("review: bill payments across bill conflicts", () => {
  for (const choice of ["mine", "theirs"] as const)
    it(`two amounts for one bill, the second device paid its own, then keeps ${choice}`, async () => {
      const { user, a, b } = await pair();
      await a.repos.bills.update(await theBill(a), { amountRial: "900" }, today);
      await b.repos.bills.update(await theBill(b), { amountRial: "800" }, today);
      await pay(b);
      await settle(a, b);
      expect((await b.engine.status()).conflicts).toBe(1);
      expect((await b.run()).state).not.toBe("synced"); // the payment has not left yet
      await resolveAll(b, choice);
      // Keeping one's own amount posts what was paid; taking the cloud's posts the cloud's amount.
      const amount = choice === "mine" ? "800" : "900";
      await agreed(user, [b, a], [`-${amount}.00`], `${10000 - Number(amount)}.00`);
      expect(await serverVersions(user)).toEqual(choice === "mine" ? ["700.00", "800.00", "900.00"] : ["700.00", "900.00"]);
    });

  it("a backdated change the server refuses, then taken back: the payment made under it is still sent", async () => {
    const { user, a, b } = await pair(addDaysToDay(today, -93));
    const keys = (await a.repos.bills.preview((await theBill(a)).id, addDaysToDay(today, -93), today)).map((o) => o.key);
    await pay(a, keys[2]);
    await settle(a);
    await b.repos.bills.update(await theBill(b), { amountRial: "800" }, keys[1]!);
    await pay(b, keys[1]);
    await settle(b);
    expect((await b.run()).state).not.toBe("synced");
    await resolveAll(b, "theirs");
    await agreed(user, [b, a], ["-700.00", "-700.00"], "8600.00");
  });

  for (const change of ["archived", "moved to another day"] as const)
    it(`the bill was ${change} on the first device before the second one's payment arrived: the money still reaches the cloud`, async () => {
      const { user, a, b } = await pair();
      const bill = await theBill(a);
      if (change === "archived") await a.repos.bills.setArchived(bill, true, today);
      else await a.repos.bills.update(bill, { dueDay: addDaysToDay(today, 3) }, today);
      await settle(a);
      await pay(b);
      await agreed(user, [b, a], ["-700.00"], "9300.00");
      for (const d of [a, b]) expect((await rows(d, "financeTransactions")).map((r) => r.title)).toContain("Rent");
    });
});

describe("review: corrections, deletes and old ticks", () => {
  it("B's payment is queued; A paid and deleted the same occurrence: exactly B's expense remains", async () => {
    const { user, a, b } = await pair();
    await pay(b);
    b.state.fault = "fail-before-push";
    await b.run();
    await pay(a);
    await settle(a);
    await a.repos.finance.removeTransaction(String((await rows(a, "financeTransactions"))[0]!.id));
    await settle(a);
    b.restart();
    await agreed(user, [b, a], ["-700.00"], "9300.00");
  });

  it("B corrected its unsent payment twice while A paid: one amount", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    const first = await b.repos.finance.updateTransaction(String((await rows(b, "financeTransactions"))[0]!.id), { amountToman: 65 });
    await b.repos.finance.updateTransaction(first.id, { amountToman: 60 });
    await settle(a);
    await agreed(user, [b, a], ["-600.00"], "9400.00");
  });

  it("both devices hold the same old tick and both record it: one expense", async () => {
    const { user, a, b } = await pair();
    const bill = await theBill(a);
    const id = `${bill.id}:${today}`;
    for (const d of [a, b]) {
      await d.db.table("financeBillPayments").add({ id, billId: bill.id, key: today, paidAt: Date.now(), rev: 1, updatedAt: 1 });
      await d.db.outbox.add({ opId: crypto.randomUUID(), entityType: "finance-bill-payment", entityId: id, op: "create", payload: { billId: bill.id }, status: "pending", createdAt: Date.now(), attempts: 0 });
    }
    await recordMarkedExpense(a.db, id);
    await recordMarkedExpense(b.db, id);
    await agreed(user, [a, b], ["-700.00"], "9300.00");
  });

  it("a USD payment reversed and undone online shows the same state and balance here", async () => {
    const user = await createAccount();
    const post = async (path: string, body: unknown, headers = key()) => (await rest(user, "POST", path, body, headers)) as unknown as { id: string; revision: number };
    const usd = await post("finance/accounts", { name: "Dollar", currency: "USD" });
    await post("finance/bills", { name: "Hosting", accountId: usd.id, type: "EXPENSE", amount: "5.50", dueDate: today, timezone: "Asia/Tehran" });
    const a = await createDevice(user);
    await a.turnOn();
    await settle(a);
    await pay(a);
    await settle(a);
    const [tx] = (await server(user)).txs;
    const full = (await rest(user, "GET", `finance/transactions/${tx!.id}`)) as unknown as { revision: number };
    await rest(user, "POST", `finance/transactions/${tx!.id}/reverse`, {}, { ...key(), "If-Match": `"${full.revision}"` });
    await settle(a);
    const state = async () => (await a.repos.bills.preview((await theBill(a)).id, today, today))[0]!.state;
    expect(await balances(a)).toEqual(["Dollar=0.00"]);
    expect(await state()).toBe("reversed");
  });
});

describe("review: restore, then Sync", () => {
  const backupOf = async (d: Device) => (await createBackup(d.db, { id: profileOf(d.db), mode: "no-account" })).blob;
  async function restore(d: Device, blob: Blob, mode: RestoreMode) {
    const plan = await planRestore(d.db, await inspectBackup(blob), mode);
    expect(plan.blockers).toEqual([]);
    await executeRestore(d.db, plan, mode === "replace" ? { confirmDestructive: "REPLACE" } : {});
  }

  for (const mode of ["replace", "merge"] as const)
    for (const when of ["before the first Sync", "after Sync"] as const)
      it(`a Backup taken ${when}, restored (${mode}) after a delete, a correction and another payment: no money twice`, async () => {
        const user = await createAccount();
        const a = await createDevice(user);
        await gap(a).createAccounts({ header: key(), body: { name: "Bank", currency: "IRR", opening: { amount: "10000", direction: "IN" } } });
        await a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: monthly });
        const spend = (title: string, amountToman: number) => a.repos.finance.addTransaction({ kind: "expense", amountToman, category: "food", title, day: today, time: null });
        const gone = await spend("gone", 10);
        const fixed = await spend("fixed", 20);
        await pay(a);
        if (when === "after Sync") {
          await a.turnOn();
          await settle(a);
        }
        const blob = await backupOf(a);
        if (when === "before the first Sync") {
          await a.turnOn();
          await settle(a);
        }
        await a.repos.finance.removeTransaction(gone.id);
        await a.repos.finance.updateTransaction(fixed.id, { amountToman: 30 });
        await settle(a);
        await restore(a, blob, mode);
        await a.turnOn();
        await settle(a);
        // The server's history is append-only: what was deleted or corrected stays so.
        await agreed(user, [a], ["-300.00", "-700.00"], "9000.00");
      });
});

describe("review: first upload into a cloud that already has money", () => {
  it("each side's accounts, entries, budgets and payments are all there once, with a lost response on the way", async () => {
    const user = await createAccount();
    const a = await createDevice(user);
    const b = await createDevice(user);
    for (const [d, spent] of [[a, 40], [b, 20]] as const) {
      await d.repos.finance.addTransaction({ kind: "expense", amountToman: spent, category: "food", title: "lunch", day: today, time: null });
      await gap(d).createCategories({ header: key(), body: { name: "Food", kind: "EXPENSE", position: 0 } }).catch(() => {});
      await d.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: monthly });
      await pay(d);
    }
    await a.turnOn();
    await settle(a);
    await b.turnOn();
    b.state.fault = "drop-push-response";
    await b.run();
    b.restart();
    await settle(b, a);
    const cloud = await server(user);
    expect(cloud.amounts).toEqual(["-200.00", "-400.00", "-700.00", "-700.00"]);
    for (const d of [a, b]) {
      expect((await balances(d)).sort()).toEqual(cloud.balances);
      expect((await d.run()).state).toBe("synced");
    }
  });
});
