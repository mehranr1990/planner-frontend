import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryError } from "@/data/repositories";
import { applyMigrations, dbNameFor, listOutbox, MIGRATIONS, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext } from "../shared/context";
import { createFinanceSlots } from "./index";
import { createLedgerGap } from "./gap-ledger";
import type { TransactionRow } from "./rows";

/* Decision 2: the reverse/correct chain (see CHAIN_CONTRACT.md). */

const TODAY = "2026-09-25";
let counter = 0;
let ids = 0;
let tick = 1_000;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const ctxFor = () => makeRepoContext({ today: () => TODAY, newId: () => `id-${++ids}`, clock: () => (tick += 10), now: () => `${TODAY}T10:00:00+03:30` });
const slots = (connection: LocalDb = db) => createFinanceSlots(connection, ctxFor());
const gap = (connection: LocalDb = db) => createLedgerGap(connection, ctxFor());

beforeEach(async () => {
  counter += 1;
  ids = 0;
  tick = 1_000;
  db = await openLocalDb(`acct-chain-${counter}`);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
  // An existing live IRR ledger account (the add attaches it; "Personal" creation is tested in finance.test.ts).
  await db.table("financeAccounts").put({ id: "acc-seed", name: "Wallet", currency: "IRR", scale: 2, archived: false, createdAt: 1, rev: 1, updatedAt: 1 });
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const expense = (over: Partial<{ amountToman: number; day: string; title: string }> = {}) => ({ kind: "expense" as const, amountToman: 250_000, category: "food" as const, title: "Lunch", day: TODAY, time: null, ...over });
const sig = async (connection: LocalDb = db) => (await listOutbox(connection)).map((o) => `${o.entityType}:${o.op}:${o.entityId}${o.baseRev !== undefined ? `@${o.baseRev}` : ""}`);
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}
const second = async () => {
  const db2 = new Dexie(dbNameFor(`acct-chain-${counter}`));
  applyMigrations(db2);
  await db2.open();
  return db2 as unknown as LocalDb;
};
/** Every figure the screens and exports show, for the "effective postings only" assertions. */
async function figures(finance = slots().finance) {
  const month = await finance.month(TODAY);
  return { spent: month.spentToman, balance: month.balanceToman, count: month.transactionCount, listed: (await finance.transactions("2026-09-01", "2026-09-30")).map((tx) => tx.id) };
}

describe("edit = reverse + correct", () => {
  it("moves the original into history, posts a replacement with a new id, and emits update@rev + 2 creates", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense()); // id-1
    const edited = await finance.updateTransaction(added.id, { amountToman: 300_000, title: "Dinner" });
    expect(edited).toMatchObject({ id: "id-3", amountToman: 300_000, title: "Dinner" });
    expect(await sig()).toEqual(["finance-transaction:create:id-1", "finance-transaction:update:id-1@1", "finance-transaction:create:id-2", "finance-transaction:create:id-3"]);
    const [, orig, rev, repl] = await listOutbox(db);
    expect(orig!.payload).toMatchObject({ action: "correct", effect: "POSTED", state: "REVERSED", reversalId: "id-2", replacementId: "id-3", rootId: "id-1", amountRial: "2500000.00" });
    expect(rev!.payload).toMatchObject({ effect: "REVERSAL", state: "POSTED", originalId: "id-1", rootId: "id-1", amountRial: "2500000.00", kind: "expense" });
    expect(repl!.payload).toMatchObject({ effect: "POSTED", state: "POSTED", replacesId: "id-1", rootId: "id-1", amountRial: "3000000.00", title: "Dinner" });
    // Effective rows: only the replacement. Superseded rows live in history (original rev 2).
    expect((await db.table("financeTransactions").toArray()).map((r) => r.id)).toEqual(["id-3"]);
    expect(await db.table("financeTxHistory").get("id-1")).toMatchObject({ state: "REVERSED", rev: 2, reversalId: "id-2", replacementId: "id-3" });
    expect(await figures()).toEqual({ spent: 300_000, balance: -300_000, count: 1, listed: ["id-3"] });
  });


  it("the Ledger history walks the same chain the Backend does (from any entry): signed postings, a reversal has no note", async () => {
    const { finance } = slots();
    const g = gap().ledger;
    const added = await finance.addTransaction(expense());
    const edited = await finance.updateTransaction(added.id, { amountToman: 100_000 }); // id-2 reversal, id-3 replacement
    await finance.removeTransaction(edited.id); // id-4 reversal
    const want = [
      ["id-1", "POSTED", "REVERSED", "-2500000.00"],
      ["id-2", "REVERSAL", "POSTED", "2500000.00"],
      ["id-3", "POSTED", "REVERSED", "-1000000.00"],
      ["id-4", "REVERSAL", "POSTED", "1000000.00"],
    ];
    for (const from of ["id-1", "id-2", "id-3", "id-4"]) {
      const history = await g.getTransactionsByIdHistory({ path: { id: from }, query: {} });
      expect(history.items.map((i) => [i.id, i.effect, i.state, i.postings[0]!.amount])).toEqual(want);
    }
    const history = await g.getTransactionsByIdHistory({ path: { id: "id-1" }, query: {} });
    expect(history.items[0]).toMatchObject({ reversalId: "id-2", replacementId: "id-3", originalId: null, replacesId: null });
    expect(history.items[1]).toMatchObject({ originalId: "id-1", note: null });
    expect(history.items[2]).toMatchObject({ replacesId: "id-1", reversalId: "id-4" });
    expect(await g.getTransactionsById({ path: { id: "id-1" } })).toMatchObject({ state: "REVERSED" });
    expect(history.items.reduce((sum, i) => sum + Number(i.postings[0]!.amount), 0)).toBe(0);
    await rejection(finance.transaction("id-1")).then((error) => expect(error).toMatchObject({ code: "not-found" }));
  });

  it("the Ledger list shows every entry of the chain; the effective figures only the live one", async () => {
    const { finance } = slots();
    const g = gap().ledger;
    const added = await finance.addTransaction(expense());
    await finance.updateTransaction(added.id, { title: "Lunch 2" });
    const all = await g.getTransactions({ query: { from: "2026-09-01", to: "2026-10-01" } });
    expect(all.items.map((i) => i.id)).toEqual(["id-1", "id-2", "id-3"]);
    expect(await figures()).toMatchObject({ spent: 250_000, count: 1 });
  });

  it("a capture expense keeps its account on the replacement; the reversal drops the capture link", async () => {
    await db.table("financeTransactions").put({ id: "cap", kind: "expense", amountToman: 10, amountRial: "100.00", category: "food", title: "Cap", day: TODAY, time: null, accountId: "acc", sourceCaptureId: "c1", createdAt: 5, rev: 1, updatedAt: 5 });
    const { finance } = slots();
    await finance.updateTransaction("cap", { title: "Cap 2" });
    expect(await db.table("financeTransactions").toArray()).toMatchObject([{ id: "id-2", accountId: "acc", sourceCaptureId: "c1", rev: 1, replacesId: "cap", rootId: "cap" }]);
    expect(await db.table("financeTxHistory").get("id-1")).toMatchObject({ effect: "REVERSAL", accountId: "acc", originalId: "cap" });
    expect(await db.table("financeTxHistory").get("id-1")).not.toHaveProperty("sourceCaptureId");
  });
});

describe("delete = reverse; Undo = a new posting, once", () => {
  it("delete emits update@rev + create(reversal); no tombstone, nothing erased", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    const removed = await finance.removeTransaction(added.id);
    expect(removed).toMatchObject({ id: "id-1", title: "Lunch" });
    expect(await sig()).toEqual(["finance-transaction:create:id-1", "finance-transaction:update:id-1@1", "finance-transaction:create:id-2"]);
    expect((await listOutbox(db))[1]!.payload).toMatchObject({ action: "reverse", state: "REVERSED", reversalId: "id-2", replacementId: null });
    expect(await db.table("tombstones").count()).toBe(0);
    expect(await db.table("financeTransactions").count()).toBe(0);
    expect(await db.table("financeTxHistory").count()).toBe(2);
    expect(await figures()).toEqual({ spent: 0, balance: 0, count: 0, listed: [] });
  });

  it("Undo posts the amount once under a new id; a second Undo is a no-op (no op, no double effect)", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    const removed = await finance.removeTransaction(added.id);
    const back = await finance.restoreTransaction(removed);
    expect(back).toMatchObject({ id: "id-3", amountToman: 250_000, title: "Lunch" });
    expect(await sig()).toEqual(["finance-transaction:create:id-1", "finance-transaction:update:id-1@1", "finance-transaction:create:id-2", "finance-transaction:create:id-3"]);
    expect((await listOutbox(db))[3]!.payload).toMatchObject({ restoredFromId: "id-1", effect: "POSTED", state: "POSTED" });
    const before = await db.outbox.count();
    expect(await finance.restoreTransaction(removed)).toEqual(back);
    expect(await db.outbox.count()).toBe(before);
    expect(await figures()).toEqual({ spent: 250_000, balance: -250_000, count: 1, listed: ["id-3"] });
    // Deleting the restored row and undoing the OLD toast again must not post a second time either.
    await finance.removeTransaction("id-3");
    expect(await rejection(finance.restoreTransaction(removed))).toMatchObject({ code: "conflict" });
    expect(await figures()).toMatchObject({ spent: 0, count: 0 });
  });

  it("Undo of a corrected (not deleted) entry refuses; Undo of a reversal id refuses; nothing is written", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    await finance.updateTransaction(added.id, { title: "x" });
    const before = await db.outbox.count();
    expect(await rejection(finance.restoreTransaction(added))).toMatchObject({ code: "conflict" });
    expect(await rejection(finance.restoreTransaction({ ...added, id: "id-2" }))).toMatchObject({ code: "invalid" });
    expect(await db.outbox.count()).toBe(before);
    expect(await db.table("financeTransactions").count()).toBe(1);
  });

  it("a second delete or edit of an already reversed id is a conflict (409); an unknown id stays not-found", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    await finance.removeTransaction(added.id);
    expect(await rejection(finance.removeTransaction(added.id))).toMatchObject({ code: "conflict" });
    expect(await rejection(finance.updateTransaction(added.id, { title: "z" }))).toMatchObject({ code: "conflict" });
    expect(await rejection(finance.removeTransaction("nope"))).toMatchObject({ code: "not-found" });
    expect(await db.outbox.count()).toBe(3);
  });
});

describe("rollback", () => {
  const snapshot = async () => ({ live: await db.table("financeTransactions").toArray(), history: await db.table("financeTxHistory").toArray(), outbox: await db.outbox.count() });

  it("a throw after the first chain write leaves live rows, history and outbox unchanged", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    const before = await snapshot();
    const spy = vi.spyOn(db.table("financeTxHistory"), "bulkAdd").mockRejectedValue(new Error("boom"));
    await rejection(finance.updateTransaction(added.id, { title: "x" }));
    await rejection(finance.removeTransaction(added.id));
    spy.mockRestore();
    expect(await snapshot()).toEqual(before);
  });

  it("an outbox failure on any op of an edit / undo rolls every row back", async () => {
    const { finance } = slots();
    const added = await finance.addTransaction(expense());
    const before = await snapshot();
    for (const failAt of [1, 2, 3]) {
      let calls = 0;
      const real = db.outbox.add.bind(db.outbox);
      const spy = vi.spyOn(db.outbox, "add").mockImplementation(((...args: Parameters<typeof real>) => (++calls === failAt ? Promise.reject(new Error("outbox failed")) : real(...args))) as typeof db.outbox.add);
      await rejection(finance.updateTransaction(added.id, { title: "x" }));
      spy.mockRestore();
      expect(await snapshot()).toEqual(before);
    }
    const removed = await finance.removeTransaction(added.id);
    const afterDelete = await snapshot();
    const spy = vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox failed"));
    await rejection(finance.restoreTransaction(removed));
    spy.mockRestore();
    expect(await snapshot()).toEqual(afterDelete);
  });
});

describe("two connections", () => {
  it("two edits of the same id: one wins, the other gets a conflict; the chain has one reversal and one replacement", async () => {
    const db2 = await second();
    const a = slots();
    const b = slots(db2);
    const added = await a.finance.addTransaction(expense());
    const results = await Promise.allSettled([a.finance.updateTransaction(added.id, { title: "A" }), b.finance.updateTransaction(added.id, { title: "B" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as RepositoryError).code).toBe("conflict");
    expect(await db.table("financeTransactions").count()).toBe(1);
    expect(await db.table("financeTxHistory").count()).toBe(2);
    expect((await listOutbox(db)).map((o) => o.op)).toEqual(["create", "update", "create", "create"]);
    expect(await figures()).toMatchObject({ spent: 250_000, count: 1 });
    db2.close();
  });

  it("an edit racing a delete leaves one chain step; two Undos from two connections post once", async () => {
    const db2 = await second();
    const a = slots();
    const b = slots(db2);
    const added = await a.finance.addTransaction(expense());
    const r1 = await Promise.allSettled([a.finance.updateTransaction(added.id, { title: "A" }), b.finance.removeTransaction(added.id)]);
    expect(r1.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const fresh = await a.finance.addTransaction(expense({ title: "second" }));
    const removed = await a.finance.removeTransaction(fresh.id);
    const r3 = await Promise.allSettled([a.finance.restoreTransaction(removed), b.finance.restoreTransaction(removed)]);
    expect(r3.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect((await db.table("financeTransactions").toArray()).filter((r) => r.restoredFromId === fresh.id)).toHaveLength(1);
    const ops = await listOutbox(db);
    expect(ops.filter((o) => (o.payload as { restoredFromId?: string }).restoredFromId === fresh.id)).toHaveLength(1);
    db2.close();
  });
});

describe("effective totals, reports and exports", () => {
  it("month, summary, report, CSV and JSON count only effective postings after edit, delete and undo", async () => {
    const { finance, financeReports } = slots();
    await finance.setBudget(TODAY, 1_000_000);
    const a = await finance.addTransaction(expense({ amountToman: 100_000, title: "A" }));
    const b = await finance.addTransaction(expense({ amountToman: 200_000, title: "B" }));
    const edited = await finance.updateTransaction(a.id, { amountToman: 150_000 });
    const removed = await finance.removeTransaction(b.id);
    await finance.restoreTransaction(removed);
    expect(await finance.month(TODAY)).toMatchObject({ spentToman: 350_000, transactionCount: 2, balanceToman: -350_000 });
    expect(await finance.monthSummary(TODAY)).toMatchObject({ spentToman: 350_000 });
    expect(await financeReports.report(TODAY, TODAY)).toMatchObject({ postingCount: 2, currencies: [{ expense: "3500000", net: "-3500000" }] });
    const csv = await (await financeReports.exportFile(TODAY, TODAY, "csv")).blob.text();
    const lines = csv.trim().split("\r\n").slice(1);
    expect(lines).toHaveLength(2);
    expect(csv).toContain(`"${edited.id}"`);
    expect(csv).not.toContain(`"${a.id}"`);
    expect(csv).not.toContain("REVERSAL");
    const json = JSON.parse(await (await financeReports.exportFile(TODAY, TODAY, "json")).blob.text());
    expect(json.transactions).toHaveLength(2);
    expect(json.transactions.every((t: object) => !("restoredFromId" in t) && !("rootId" in t))).toBe(true);
    const sum = lines.reduce((total, line) => total + Number(line.split(",")[8]!.replaceAll('"', "")), 0);
    expect(sum).toBe(3500000); // the CSV keeps its unsigned amount + role
  });
});

describe("legacy (round 1/2) rows", () => {
  it("a single in-place row is the chain's first entry: the first edit makes it the root; nothing is rewritten at open", async () => {
    const legacy: TransactionRow = { id: "old", kind: "expense", amountToman: 500, amountRial: "5000.00", category: "food", title: "Old", day: TODAY, time: null, createdAt: 7, rev: 4, updatedAt: 8 };
    await db.table("financeTransactions").put(legacy);
    const g = gap().ledger;
    expect((await g.getTransactionsByIdHistory({ path: { id: "old" }, query: {} })).items.map((i) => i.id)).toEqual(["old"]);
    const { finance } = slots();
    expect(await db.table("financeTransactions").get("old")).toEqual(legacy);
    const edited = await finance.updateTransaction("old", { title: "New" });
    expect(edited.id).toBe("id-2");
    expect(await sig()).toEqual(["finance-transaction:update:old@4", "finance-transaction:create:id-1", "finance-transaction:create:id-2"]);
    expect(await db.table("financeTxHistory").get("old")).toMatchObject({ ...legacy, updatedAt: 1010, rev: 5, state: "REVERSED", rootId: "old" });
    expect((await g.getTransactionsByIdHistory({ path: { id: "id-2" }, query: {} })).items.map((i) => i.id)).toEqual(["old", "id-1", "id-2"]);
  });

  it("a row tombstoned before the chain existed is restored as before: same id, rev continues, tombstone removed", async () => {
    await db.table("tombstones").put({ id: "gone", entityType: "finance-transaction", deletedAt: 5, updatedAt: 5, rev: 3, extras: { createdAt: 2 } });
    const { finance } = slots();
    const back = await finance.restoreTransaction({ id: "gone", ...expense() });
    expect(back.id).toBe("gone");
    expect(await db.table("financeTransactions").get("gone")).toMatchObject({ rev: 4, createdAt: 2 });
    expect(await db.table("tombstones").count()).toBe(0);
    expect(await sig()).toEqual(["finance-transaction:create:gone"]);
  });

  it("a database installed with the round-2 schema (no financeTxHistory) opens with the new code: rows kept, new table usable", async () => {
    const profile = "acct-chain-legacy";
    const old = new Dexie(dbNameFor(profile));
    for (const m of MIGRATIONS) {
      const stores = { ...m.stores };
      if (m.version === 6) delete stores.financeTxHistory;
      old.version(m.version).stores(stores);
    }
    await old.open();
    expect(old.tables.map((t) => t.name)).not.toContain("financeTxHistory");
    const row = { id: "legacy-1", kind: "expense", amountToman: 5, amountRial: "50.00", category: "food", title: "kept", day: TODAY, time: null, rev: 2, updatedAt: 3 };
    await old.table("financeTransactions").put(row);
    await old.table("tombstones").put({ id: "t1", entityType: "finance-transaction", deletedAt: 1, updatedAt: 1, rev: 1 });
    old.close();
    const upgraded = await openLocalDb(profile);
    expect(await upgraded.table("financeTransactions").get("legacy-1")).toEqual(row);
    expect(await upgraded.table("tombstones").get("t1")).toBeTruthy();
    const { finance } = slots(upgraded);
    await finance.removeTransaction("legacy-1");
    expect(await upgraded.table("financeTxHistory").count()).toBe(2);
    expect(await upgraded.table("financeTransactions").count()).toBe(0);
  });
});
