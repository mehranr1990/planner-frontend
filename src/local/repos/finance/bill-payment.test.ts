import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillInput } from "@/data/personal-services";
import { createBackup, executeRestore, inspectBackup, planRestore } from "../../backup";
import { closeLocalDb, dbNameFor, listOutbox, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { createFinanceSlots } from "./index";

/* "Ticked as paid" records the expense at that moment, on this device alone: no account, no network. */

const TODAY = "2026-09-25";
const DUE = "2026-09-27";

const profiles: string[] = [];
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

async function open(): Promise<LocalDb> {
  const profile = `acct-billpay-${crypto.randomUUID()}`;
  profiles.push(profile);
  return openLocalDb(profile);
}
const slots = (on: LocalDb = db) => createFinanceSlots(on, makeRepoContext({ today: () => TODAY, now: () => `${TODAY}T10:30:00+03:30`, clock: () => 1_000 }));
const rows = async (name: string, on: LocalDb = db) => (await on.table(name).toArray()) as Record<string, unknown>[];
const bill = (over: Partial<BillInput> = {}) =>
  slots().bills.create({ name: "Rent", kind: "expense", amountRial: "12000000", dueDay: DUE, repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null }, ...over });
const stateOf = async (billId: string, on: LocalDb = db) => (await slots(on).bills.preview(billId, DUE, DUE))[0]!.state;

beforeEach(async () => {
  db = await open();
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(async () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  for (const profile of profiles.splice(0)) {
    closeLocalDb(profile);
    await Dexie.delete(dbNameFor(profile));
  }
});

describe("recording a bill payment", () => {
  it("writes the expense, the link and the balance with no account on the device", async () => {
    const { bills, finance } = slots();
    const rent = await bill();
    await bills.recordPayment(rent, DUE);
    const [entry] = await rows("financeTransactions");
    const [mark] = await rows("financeBillPayments");
    const [account] = await rows("financeAccounts");
    expect(account).toMatchObject({ name: "Personal", currency: "IRR" });
    expect(entry).toMatchObject({ kind: "expense", amountRial: "12000000.00", amountToman: 1_200_000, category: "other", title: "Rent", day: TODAY, accountId: account!.id, billId: rent.id, occurrenceKey: DUE });
    expect(entry!.note).toBeUndefined();
    expect(mark).toMatchObject({ id: `${rent.id}:${DUE}`, transactionId: entry!.id });
    const month = await finance.month("2026-09-23");
    expect([month.spentToman, month.balanceToman, month.transactionCount]).toEqual([1_200_000, -1_200_000, 1]);
    // The UI's Transaction carries none of the bookkeeping.
    expect(Object.keys(await finance.transaction(entry!.id as string)).sort()).toEqual(["amountToman", "category", "day", "id", "kind", "time", "title"]);
  });

  it("an income bill records income", async () => {
    const { bills, finance } = slots();
    const salary = await bill({ name: "Salary", kind: "income", amountRial: "5000" });
    await bills.recordPayment(salary, DUE);
    expect(await rows("financeTransactions")).toEqual([expect.objectContaining({ kind: "income", category: null, amountRial: "5000.00" })]);
    expect((await finance.month("2026-09-23")).balanceToman).toBe(500);
  });

  it("uses the amount of the version that rules the occurrence, not the caller's copy", async () => {
    const { bills } = slots();
    const rent = await bill();
    await bills.update(rent, { amountRial: "15000000" }, "2026-10-27");
    await bills.recordPayment(rent, "2026-10-27");
    expect((await rows("financeTransactions"))[0]!.amountRial).toBe("15000000.00");
  });

  it("uses the oldest live IRR account and, when the bill has one, the bill's own", async () => {
    const { bills } = slots();
    for (const [id, createdAt] of [["acc-old", 1], ["acc-new", 2]] as const)
      await db.table("financeAccounts").put({ id, name: id, currency: "IRR", scale: 2, archived: false, createdAt, rev: 1, updatedAt: 1 });
    const rent = await bill();
    await bills.recordPayment(rent, DUE);
    await db.table("financeBills").update(rent.id, { accountId: "acc-new" });
    await bills.recordPayment(rent, "2026-10-27");
    expect((await rows("financeTransactions")).map((r) => r.accountId).sort()).toEqual(["acc-new", "acc-old"]);
    await db.table("financeAccounts").update("acc-new", { archived: true });
    await expect(bills.recordPayment(rent, "2026-11-27")).rejects.toMatchObject({ code: "conflict" });
    expect(await rows("financeBillPayments")).toHaveLength(2);
  });

  it("a double tick, even concurrent, posts once", async () => {
    const { bills } = slots();
    const rent = await bill();
    const results = await Promise.allSettled([bills.recordPayment(rent, DUE), bills.recordPayment(rent, DUE)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(bills.recordPayment(rent, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect(await rows("financeTransactions")).toHaveLength(1);
    expect(await rows("financeBillPayments")).toHaveLength(1);
    expect((await listOutbox(db)).filter((o) => o.entityType === "finance-transaction")).toHaveLength(1);
  });

  it("a failed write leaves nothing: no mark without its expense", async () => {
    const { bills } = slots();
    const rent = await bill();
    const before = await db.outbox.count();
    const fail = () => {
      throw new Error("disk full");
    };
    db.table("financeBillPayments").hook("creating", fail);
    await expect(bills.recordPayment(rent, DUE)).rejects.toThrow();
    db.table("financeBillPayments").hook("creating").unsubscribe(fail);
    for (const name of ["financeTransactions", "financeBillPayments", "financeAccounts"]) expect(await rows(name)).toEqual([]);
    expect(await db.outbox.count()).toBe(before);
  });

  it("reversed: shown as reversed, cannot be paid again; Undo makes it paid again, with one live expense", async () => {
    const { bills, finance } = slots();
    const rent = await bill();
    await bills.recordPayment(rent, DUE);
    const removed = await finance.removeTransaction((await rows("financeTransactions"))[0]!.id as string);
    expect(await stateOf(rent.id)).toBe("reversed");
    await expect(bills.recordPayment(rent, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect((await finance.month("2026-09-23")).balanceToman).toBe(0);
    const restored = await finance.restoreTransaction(removed);
    expect(await stateOf(rent.id)).toBe("paid");
    await expect(bills.recordPayment(rent, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect((await finance.month("2026-09-23")).balanceToman).toBe(-1_200_000);
    // Deleted and restored once more: still followed.
    const again = await finance.removeTransaction(restored.id);
    expect(await stateOf(rent.id)).toBe("reversed");
    await finance.restoreTransaction(again);
    expect(await stateOf(rent.id)).toBe("paid");
  });

  it("a corrected payment reads as reversed, as on the server, and its replacement is a plain entry", async () => {
    const { bills, finance } = slots();
    const rent = await bill();
    await bills.recordPayment(rent, DUE);
    await finance.updateTransaction((await rows("financeTransactions"))[0]!.id as string, { amountToman: 1_000_000 });
    const [entry] = await rows("financeTransactions");
    expect(entry).not.toHaveProperty("billId");
    expect(entry).not.toHaveProperty("occurrenceKey");
    expect(await stateOf(rent.id)).toBe("reversed");
    await expect(bills.recordPayment(rent, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect((await finance.month("2026-09-23")).spentToman).toBe(1_000_000);
  });

  it("a mark made before payments were posted stays paid and gets no expense", async () => {
    const { bills, finance } = slots();
    const rent = await bill();
    await db.table("financeBillPayments").add({ id: `${rent.id}:${DUE}`, billId: rent.id, key: DUE, paidAt: 1, rev: 1, updatedAt: 1 });
    expect(await stateOf(rent.id)).toBe("paid");
    await expect(bills.recordPayment(rent, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect((await finance.month("2026-09-23")).transactionCount).toBe(0);
    expect(await rows("financeTransactions")).toEqual([]);
  });

  it("a bill in another currency (made online) posts a ledger entry on its account, never converted", async () => {
    const { bills, finance } = slots();
    await db.table("financeAccounts").put({ id: "usd", name: "Dollar", currency: "USD", scale: 2, archived: false, createdAt: 1, rev: 1, updatedAt: 1 });
    const hosting = await bill({ name: "Hosting", amountRial: "5.5" });
    await db.table("financeBills").update(hosting.id, { currency: "USD" });
    for (const version of await rows("financeBillVersions")) await db.table("financeBillVersions").update(version.id as string, { currency: "USD" });
    // Without its account nothing is written.
    await expect(bills.recordPayment(hosting, DUE)).rejects.toMatchObject({ code: "invalid" });
    expect(await rows("financeBillPayments")).toEqual([]);
    await db.table("financeBills").update(hosting.id, { accountId: "usd" });
    await bills.recordPayment(hosting, DUE);
    const [entry] = await rows("financeLedger");
    expect(entry).toMatchObject({ type: "EXPENSE", billId: hosting.id, note: null, postings: [expect.objectContaining({ accountId: "usd", currency: "USD", amount: "-5.50" })] });
    expect(await rows("financeTransactions")).toEqual([]);
    expect((await finance.month("2026-09-23")).balanceToman).toBe(0);
    expect(await stateOf(hosting.id)).toBe("paid");
  });

  it("survives losing the rows and restoring the same profile: both come back, linked, not payable again", async () => {
    const { bills } = slots();
    const rent = await bill();
    await bills.recordPayment(rent, DUE);
    const { blob } = await createBackup(db, { id: db.name.replace(/^planexa-local-/, ""), mode: "no-account" });
    const inspection = await inspectBackup(blob);
    const [before] = await rows("financeTransactions");
    for (const name of ["financeTransactions", "financeBillPayments"]) await db.table(name).clear();
    const plan = await planRestore(db, inspection, "merge");
    expect(plan.blockers).toEqual([]);
    await executeRestore(db, plan);
    expect(await rows("financeTransactions")).toEqual([before]);
    expect((await rows("financeBillPayments"))[0]!.transactionId).toBe(before!.id);
    expect(await stateOf(rent.id)).toBe("paid");
    await expect(slots().bills.recordPayment(rent, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect((await slots().finance.month("2026-09-23")).spentToman).toBe(1_200_000);
  });

  it("survives a backup imported (with new ids) into another profile: one expense, still linked, not payable again", async () => {
    const { bills } = slots();
    const rent = await bill();
    await bills.recordPayment(rent, DUE);
    const { blob } = await createBackup(db, { id: db.name.replace(/^planexa-local-/, ""), mode: "no-account" });
    const inspection = await inspectBackup(blob);
    const target = await open();
    const plan = await planRestore(target, inspection, "import-as-new");
    expect(plan.blockers).toEqual([]);
    await executeRestore(target, plan);
    // A second import of the same file adds nothing.
    await executeRestore(target, await planRestore(target, inspection, "import-as-new"));
    const entries = await rows("financeTransactions", target);
    const marks = await rows("financeBillPayments", target);
    expect(entries).toHaveLength(1);
    expect(marks).toHaveLength(1);
    expect(marks[0]!.transactionId).toBe(entries[0]!.id);
    const restoredBill = (await slots(target).bills.list(false))[0]!;
    expect(entries[0]!.billId).toBe(restoredBill.id);
    expect(await stateOf(restoredBill.id, target)).toBe("paid");
    await expect(slots(target).bills.recordPayment(restoredBill, DUE)).rejects.toMatchObject({ code: "conflict" });
    expect((await slots(target).finance.month("2026-09-23")).spentToman).toBe(1_200_000);
  });

  for (const mode of ["merge", "import-as-new"] as const)
    for (const old of [false, true])
      it(`${mode} of a Backup whose ${old ? "recorded old tick" : "tick"} of an occurrence was made again since adds no second expense`, async () => {
        const rent = await bill();
        const profile = db.name.replace(/^planexa-local-/, "");
        const backup = async () => inspectBackup((await createBackup(db, { id: profile, mode: "no-account" })).blob);
        const unpaid = await backup();
        await slots().bills.recordPayment(rent, DUE);
        // As a recorded old tick leaves it: the mark one revision further.
        if (old) await db.table("financeBillPayments").toCollection().modify({ rev: 2 });
        const paid = await backup();
        // Back to before the tick, which is then made again: another entry for the same occurrence.
        await executeRestore(db, await planRestore(db, unpaid, "replace"), { confirmDestructive: "REPLACE" });
        await slots().bills.recordPayment(rent, DUE);
        const [mine] = await rows("financeTransactions");
        const [mark] = await rows("financeBillPayments");
        // As after Sync: nothing of the new tick is waiting to be sent any more.
        await db.table("outbox").clear();
        const plan = await planRestore(db, paid, mode);
        expect(plan.blockers).toEqual([]);
        await executeRestore(db, plan);
        expect(await rows("financeTransactions")).toEqual([mine]);
        expect(await rows("financeBillPayments")).toEqual([mark]);
        expect((await slots().finance.month("2026-09-23")).spentToman).toBe(1_200_000);
      });
});
