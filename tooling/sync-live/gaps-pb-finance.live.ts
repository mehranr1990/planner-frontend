/* Coverage gaps (finance): creation instants, savings versions, and a bill change dated before today. */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createAccount, createDevice, rest, type Device } from "./device";

type Row = Record<string, unknown>;
const today = getPlannerToday();
const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
const match = (n: number) => ({ "If-Match": `"${n}"` });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const gap = (d: Device) => createLocalFinancePersonalGap(d.db, makeRepoContext()).finance as any;
const rows = async (d: Device, table: string) => (await d.db.table(table).toArray()) as Row[];
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const d of devices) await d.run();
};
const clean = async (d: Device) => {
  const status = await d.engine.status();
  expect([status.conflicts, status.refused, status.waiting]).toEqual([0, [], []]);
  expect((await d.run()).state).toBe("synced");
};
/** Row ids are local; instants and contents must match. */
const stamps = async (d: Device) => {
  const out: Record<string, unknown[]> = {};
  for (const table of ["financeAccounts", "financeTransactions", "financeBudgetDefs", "financeSavings"]) out[table] = (await rows(d, table)).map((r) => [r.id, r.createdAt]).sort();
  return out;
};
const versions = async (d: Device) =>
  (await rows(d, "financeSavingsVersions")).map((v) => [v.name, v.target, v.mode, v.manualAmount, v.archived, v.createdAt]).map((v) => JSON.stringify(v)).sort();

describe("finance extras", () => {
  it("creation instants and every savings version reach a second device, edits both ways, no second expense", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    await gap(a).createAccounts({ header: key(), body: { name: "Cash", currency: "IRR" } });
    await a.repos.finance.addTransaction({ kind: "expense", amountToman: 100, category: "food", title: "lunch", day: today, time: null });
    await gap(a).createBudgets({ header: key(), body: { name: "Home", currency: "IRR", limit: "50", period: "MONTHLY" } });
    const goal = await gap(a).createSavingsGoals({ header: key(), body: { name: "Car", currency: "IRR", target: "100", mode: "MANUAL", manualAmount: "1" } });
    // Two edits before Sync was ever on: the server only sees the last one.
    await gap(a).updateSavingsGoalsById({ path: { id: goal.id }, header: match(1), body: { target: "200" } });
    await gap(a).updateSavingsGoalsById({ path: { id: goal.id }, header: match(2), body: { target: "300" } });
    for (const table of ["financeAccounts", "financeTransactions", "financeBudgetDefs", "financeSavings", "financeSavingsVersions"])
      await a.db.table(table).toCollection().modify({ createdAt: Date.parse("2026-01-02T03:04:05.000Z") });

    await a.turnOn();
    await settle(a);
    await clean(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);
    await clean(b);
    expect(await stamps(b)).toEqual(await stamps(a));
    expect(await versions(a)).toHaveLength(3);
    expect(await versions(b)).toEqual(await versions(a));

    // Edits on the second device come back, with their history.
    const row = (await b.db.table("financeSavings").get(goal.id)) as { rev: number };
    await gap(b).updateSavingsGoalsById({ path: { id: goal.id }, header: match(row.rev), body: { target: "400" } });
    await b.repos.finance.addTransaction({ kind: "expense", amountToman: 5, category: "food", title: "tea", day: today, time: null });
    await settle(b, a);
    await clean(a);
    await clean(b);
    expect(await versions(a)).toHaveLength(4);
    expect(await versions(a)).toEqual(await versions(b));
    expect(await stamps(a)).toEqual(await stamps(b));
    const cloud = (await rest(account, "GET", "finance/transactions?limit=100")) as unknown as { items: unknown[] };
    expect(cloud.items).toHaveLength(2);
  });

  it("sends a bill change dated before today", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const past = addDaysToDay(today, -40);
    const bill = await a.repos.bills.create({ name: "Old rent", kind: "expense", amountRial: "1", dueDay: past, repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null } });
    await a.repos.bills.update(bill, { amountRial: "2" }, addDaysToDay(today, -10));
    await a.turnOn();
    await settle(a);
    await clean(a);
    const b = await createDevice(account);
    await b.turnOn();
    await settle(b);
    const content = async (d: Device) => (await rows(d, "financeBillVersions")).map((v) => [v.effectiveFrom, v.name, Number(v.amount), v.dueDay, v.archived]);
    expect(await content(b)).toEqual(await content(a));
    expect(await content(a)).toHaveLength(2);
  });
});
