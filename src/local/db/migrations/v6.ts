import type { Migration } from "../schema";

// Lane F (P15 Finance). Additive only; deleted transactions leave a row in the shared v1 `tombstones` table
// (entityType "finance-transaction"), so there is no table for them here.
export const v6: Migration = {
  version: 6,
  stores: {
    financeTransactions: "id, day, updatedAt",
    // One row per Jalali budget month; id = the month's first day.
    financeBudgets: "id, updatedAt",
    financeBills: "id, updatedAt",
    // Every version of a bill (an edit or archive is a new version from `effectiveFrom`).
    financeBillVersions: "id, billId",
    // One row per paid occurrence; id = "<billId>:<occurrence key>".
    financeBillPayments: "id, billId",
    // Finance management: accounts, categories, category budgets (+ their periods), savings goals (+ versions) and
    // the ledger rows that are not a plain income/expense (transfers, adjustments, non-IRR capture expenses).
    financeAccounts: "id, createdAt",
    financeCategories: "id, position",
    financeBudgetDefs: "id, createdAt",
    financeBudgetPeriods: "id, budgetId",
    financeSavings: "id, createdAt",
    financeSavingsVersions: "id, goalId",
    financeLedger: "id, localDate",
    // The reverse/correct chain (Decision 2): every REVERSED original and every REVERSAL entry. A live (effective)
    // posting stays in financeTransactions, so every total reads effective postings only.
    financeTxHistory: "id, rootId, day",
  },
};
