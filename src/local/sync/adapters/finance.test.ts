import "fake-indexeddb/auto";
import { describe, it } from "vitest";
import { openLocalDb } from "@/local/db";
import { createLocalRepositories } from "@/local/repos/create";
import { createLocalFinancePersonalGap } from "@/local/repos/finance/gap";
import { makeRepoContext } from "@/local/repos/shared/context";
import { assertAdapterContract } from "../adapter-contract";
import { createAdapterCtx } from "../ctx";
import { financeAdapters } from "./finance";

type Fields = Record<string, unknown>;
const at = "2026-01-01T10:00:00.000Z";

/** What the server would hold for these fields (the shapes of the sync domain). */
const server: Record<string, (fields: Fields, id: string) => unknown> = {
  FINANCE_TRANSACTION: (f) => ({
    ...f,
    occurredAt: f.occurredAt ?? new Date(`${String(f.localDate)}T${String(f.time ?? "00:00")}:00.000Z`).toISOString(),
    timezone: f.timezone ?? "UTC",
    postings: (f.postings as Fields[]).map((p, i) => ({ ...p, id: `p${i}`, scale: 2 })),
    exchangeRate: null,
    revision: 1,
    createdAt: at,
    originalId: null,
    replacesId: null,
    reversalId: null,
    replacementId: null,
    rootId: null,
    restoredFromId: null,
    sourceCaptureId: null,
    billId: null,
    occurrenceKey: null,
  }),
  FINANCE_ACCOUNT: (f) => ({ ...f, createdAt: at }),
  FINANCE_CATEGORY: (f) => ({ ...f, createdAt: at }),
  FINANCE_BUDGET: (f) => ({ ...f, createdAt: at }),
  FINANCE_BUDGET_PERIOD: (f) => ({ ...f, createdAt: at }),
  FINANCE_BILL: (f) => ({
    type: f.kind === "income" ? "INCOME" : "EXPENSE",
    accountId: f.accountId,
    currency: f.currency,
    timezone: "UTC",
    versions: (f.versions as Fields[]).map((v) => ({ ...v, dueDate: v.dueDay, schedule: null })),
  }),
  FINANCE_SAVINGS_GOAL: (f) => ({ ...f, revision: 1, revisionId: crypto.randomUUID(), createdAt: at }),
};

describe("finance sync adapters", () => {
  it("pass the adapter contract on rows made by the real repositories", async () => {
    const db = await openLocalDb(`finance-contract-${crypto.randomUUID()}`);
    const repos = createLocalRepositories(db);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const gap = createLocalFinancePersonalGap(db, makeRepoContext()).finance as any;
    const header = () => ({ "Idempotency-Key": crypto.randomUUID() });
    const bank = await gap.createAccounts({ header: header(), body: { name: "Bank", currency: "IRR", opening: { amount: "500", direction: "IN", timezone: "UTC", occurredAt: at } } });
    const cash = await gap.createAccounts({ header: header(), body: { name: "Cash", currency: "IRR" } });
    await gap.createTransfers({ header: header(), body: { sourceAccountId: bank.id, destinationAccountId: cash.id, sourceAmount: "5", destinationAmount: "5", occurredAt: at, timezone: "UTC" } });
    const food = await gap.createCategories({ header: header(), body: { name: "Food", kind: "EXPENSE", position: 1 } });
    await repos.finance.addTransaction({ kind: "expense", amountToman: 12.5, category: "food", title: "lunch", day: "2026-01-01", time: "12:30", note: "n" });
    await repos.finance.setBudget("2026-01-01", 100);
    const budget = await gap.createBudgets({ header: header(), body: { name: "Food", currency: "IRR", limit: "9", categoryId: food.id, period: "WEEKLY" } });
    await gap.createBudgetsByIdPeriods({ path: { id: budget.id }, header: { "If-Match": '"1"' }, body: { date: "2026-01-01" } });
    await gap.createSavingsGoals({ header: header(), body: { name: "Car", currency: "IRR", target: "100", mode: "ACCOUNT", accountId: bank.id } });
    const bill = await repos.bills!.create({ name: "Rent", kind: "expense", amountRial: "7", dueDay: "2026-01-05", repeat: null });
    await db.table("financeBills").update(bill.id, { accountId: bank.id });

    const ctx = createAdapterCtx(db, Date.now);
    for (const adapter of financeAdapters) {
      // A row without an account or category id gets one from `prepare` before it is ever compared or sent.
      if (adapter.prepare) await adapter.prepare(ctx, async () => {});
      await assertAdapterContract(db, adapter, server[adapter.type]!);
    }
    db.close();
  });
});
