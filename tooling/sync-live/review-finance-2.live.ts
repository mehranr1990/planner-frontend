import "fake-indexeddb/auto"; // before Dexie is loaded
import { describe, expect, it } from "vitest";
import { enableRealPlannerClock, getPlannerToday } from "@/data/clock";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { createBackup, executeRestore, inspectBackup, planRestore } from "@/local/backup";
import { profileOf } from "@/local/backup/test-fixtures";
import { createAccount, createDevice, rest, type Account, type Device } from "./device";

/* Independent finance review, second round: detached payments, bill conflicts, restores of ledger entries. */

enableRealPlannerClock();
const today = getPlannerToday();
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
const match = (rev: number) => ({ "If-Match": `"${rev}"` });
const monthly = { frequency: "monthly" as const, interval: 1, weekdays: [], until: null, count: null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gap = (d: Device) => createLocalFinancePersonalGap(d.db, makeRepoContext()).finance as any;
const rows = async (d: Device, table: string) => (await d.db.table(table).toArray()) as Record<string, never>[];
const theBill = async (d: Device) => (await d.repos.bills.list(false))[0]!;
const pay = async (d: Device) => d.repos.bills.recordPayment(await theBill(d), today);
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
async function pair() {
  const user = await createAccount();
  const a = await createDevice(user);
  const b = await createDevice(user);
  await a.turnOn();
  await a.run();
  await gap(a).createAccounts({ header: key(), body: { name: "Bank", currency: "IRR", opening: { amount: "10000", direction: "IN" } } });
  await a.repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: monthly });
  await settle(a);
  await b.turnOn();
  await settle(b, a);
  return { user, a, b };
}
const archive = async (d: Device) => d.repos.bills.setArchived(await theBill(d), true, today);

describe("review: a payment whose bill was archived elsewhere", () => {
  it("B's payment is queued; A pays the same occurrence and archives the bill: one expense", async () => {
    const { user, a, b } = await pair();
    await pay(b);
    b.state.fault = "fail-before-push";
    await b.run();
    await pay(a);
    await settle(a);
    await archive(a);
    await settle(a);
    b.restart();
    await agreed(user, [b, a], ["-700.00"], "9300.00");
  });

  it("both devices paid offline, then the bill was archived online: one expense", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    const [bill] = ((await rest(user, "GET", "finance/bills?limit=100")) as unknown as { items: { id: string; revision: number }[] }).items;
    await rest(user, "PATCH", `finance/bills/${bill!.id}`, { effectiveFrom: today, archived: true }, { ...key(), ...match(bill!.revision) });
    await agreed(user, [a, b], ["-700.00"], "9300.00");
  });

  it("the same, the second device having queued its ordinary entry before the first one's arrived: one expense", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    await archive(a);
    await settle(a);
    await a.db.table("syncState").get("link");
    b.state.fault = "fail-before-push";
    await b.run();
    b.restart();
    await agreed(user, [b, a], ["-700.00"], "9300.00");
  });
});

describe("review: two ordinary entries for one orphaned occurrence", () => {
  const archiveOnline = async (user: Account) => {
    const [bill] = ((await rest(user, "GET", "finance/bills?limit=100")) as unknown as { items: { id: string; revision: number }[] }).items;
    await rest(user, "PATCH", `finance/bills/${bill!.id}`, { effectiveFrom: today, archived: true }, { ...key(), ...match(bill!.revision) });
  };

  it("a queued payment whose bill was archived unpaid in the meantime is not stranded", async () => {
    const { user, a, b } = await pair();
    await pay(b);
    b.state.fault = "fail-before-push";
    await b.run();
    await archive(a);
    await settle(a);
    b.restart();
    await agreed(user, [b, a], ["-700.00"], "9300.00");
  });

  it("a refused payment the person keeps here is never posted afterwards", async () => {
    const { user, a, b } = await pair();
    await pay(b);
    b.state.fault = "fail-before-push";
    await b.run();
    await archive(a);
    await settle(a);
    b.restart();
    await b.run();
    const refused = (await b.engine.listRecovery()).filter((entry) => entry.kind === "refused");
    for (const entry of refused) await b.engine.resolve(entry.id, "theirs");
    const posted = (await server(user)).amounts.length;
    await settle(b, a);
    expect((await server(user)).amounts.length).toBe(posted);
    if (refused.length) expect(posted).toBe(0);
  });

  for (const first of ["the correcting device", "the other device"] as const)
    it(`both paid, one corrected, the bill archived online, ${first} syncs first: only the corrected amount`, async () => {
      const { user, a, b } = await pair();
      await pay(a);
      await pay(b);
      await b.repos.finance.updateTransaction(String((await rows(b, "financeTransactions"))[0]!.id), { amountToman: 65 });
      await archiveOnline(user);
      await agreed(user, first === "the correcting device" ? [b, a] : [a, b], ["-650.00"], "9350.00");
    });

  it("both detached, the second one's send queued before the first one's landed: one expense", async () => {
    const { user, a, b } = await pair();
    await pay(a);
    await pay(b);
    const [bill] = ((await rest(user, "GET", "finance/bills?limit=100")) as unknown as { items: { id: string; revision: number }[] }).items;
    await rest(user, "PATCH", `finance/bills/${bill!.id}`, { effectiveFrom: today, archived: true }, { ...key(), ...match(bill!.revision) });
    b.state.fault = "fail-before-push";
    await b.run();
    await settle(a);
    b.restart();
    await agreed(user, [b, a], ["-700.00"], "9300.00");
  });
});

describe("review: two versions made here after a bill conflict", () => {
  it("changed, paid, changed again, then 'keep mine': the paid amount once, the last change kept, nothing stuck", async () => {
    const { user, a, b } = await pair();
    await a.repos.bills.update(await theBill(a), { amountRial: "900" }, today);
    await b.repos.bills.update(await theBill(b), { amountRial: "800" }, today);
    await pay(b);
    await b.repos.bills.update(await theBill(b), { amountRial: "850" }, today);
    await settle(a, b);
    for (const entry of await b.engine.listRecovery()) await b.engine.resolve(entry.id, "mine");
    await agreed(user, [b, a], ["-800.00"], "9200.00");
    const [bill] = ((await rest(user, "GET", "finance/bills?limit=100")) as unknown as { items: { id: string }[] }).items;
    const versions = ((await rest(user, "GET", `finance/bills/${bill!.id}/history`)) as unknown as { items: { amount: string }[] }).items.map((v) => v.amount).sort();
    expect(versions).toEqual(["700.00", "800.00", "850.00", "900.00"]);
    for (const d of [a, b]) expect(Number((await theBill(d)).amount)).toBe(850);
  });
});

describe("review: other currencies and ledger entries", () => {
  it("a USD bill paid offline on two devices: one payment; reversed online, both follow", async () => {
    const user = await createAccount();
    const post = async (path: string, body: unknown) => (await rest(user, "POST", path, body, key())) as unknown as { id: string };
    const usd = await post("finance/accounts", { name: "Dollar", currency: "USD" });
    await post("finance/bills", { name: "Hosting", accountId: usd.id, type: "EXPENSE", amount: "5.50", dueDate: today, timezone: "Asia/Tehran" });
    const a = await createDevice(user);
    const b = await createDevice(user);
    for (const d of [a, b]) {
      await d.turnOn();
      await settle(d);
    }
    await pay(a);
    await pay(b);
    await settle(a, b);
    const state = async (d: Device) => (await d.repos.bills.preview((await theBill(d)).id, today, today))[0]!.state;
    const both = async (balance: string, expected: string) => {
      await settle(a, b);
      expect((await server(user)).balances).toEqual([`Dollar=${balance}`]);
      for (const d of [a, b]) {
        expect(await balances(d)).toEqual([`Dollar=${balance}`]);
        expect(await state(d)).toBe(expected);
        expect((await d.run()).state).toBe("synced");
      }
    };
    await both("-5.50", "paid");
    const [tx] = (await server(user)).txs;
    const full = (await rest(user, "GET", `finance/transactions/${tx!.id}`)) as unknown as { revision: number };
    await rest(user, "POST", `finance/transactions/${tx!.id}/reverse`, {}, { ...key(), ...match(full.revision) });
    await both("0.00", "reversed");
  });

  it("a Backup restored (replace) after a transfer with a fee was reversed online: not counted twice", async () => {
    const user = await createAccount();
    const a = await createDevice(user);
    const account = async (name: string, extra = {}) => gap(a).createAccounts({ header: key(), body: { name, currency: "IRR", ...extra } });
    const bank = await account("Bank", { opening: { amount: "1000", direction: "IN" } });
    const cash = await account("Cash");
    const fees = await gap(a).createCategories({ header: key(), body: { name: "Bank fees", kind: "EXPENSE", position: 0 } });
    await gap(a).createTransfers({ header: key(), body: { sourceAccountId: bank.id, destinationAccountId: cash.id, sourceAmount: "100", destinationAmount: "100", fee: { amount: "5", categoryId: fees.id }, note: "atm" } });
    await a.turnOn();
    await settle(a);
    const { blob } = await createBackup(a.db, { id: profileOf(a.db), mode: "no-account" });
    const transfer = (await server(user)).txs.find((t) => t.type === "TRANSFER")!;
    const full = (await rest(user, "GET", `finance/transactions/${transfer.id}`)) as unknown as { revision: number };
    await rest(user, "POST", `finance/transactions/${transfer.id}/reverse`, {}, { ...key(), ...match(full.revision) });
    await settle(a);
    const plan = await planRestore(a.db, await inspectBackup(blob), "replace");
    await executeRestore(a.db, plan, { confirmDestructive: "REPLACE" });
    await a.turnOn();
    await settle(a);
    const cloud = await server(user);
    expect(cloud.balances).toEqual(["Bank=1000.00", "Cash=0.00"]);
    expect(await balances(a)).toEqual(cloud.balances);
    expect((await a.engine.status()).conflicts).toBe(0);
    expect((await a.run()).state).toBe("synced");
  });
});
