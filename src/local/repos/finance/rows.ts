import type { Bill, BillVersion } from "@/data/personal-services";
import type { Transaction } from "@/data/domain";
import type { SocialIsoCode } from "@/data/social-currencies";

/* Stored shapes. `rev` / `updatedAt` are sync bookkeeping the UI never sees (stripped on read). */

export interface TransactionRow extends Transaction {
  /** Exact IRR amount at the IRR scale ("12500.00"); amountToman is derived from it. */
  amountRial: string;
  /** Epoch ms of creation (ledger order); rows written before the ledger existed fall back to updatedAt. */
  createdAt?: number;
  /** Set only by "expense from capture" (the account and catalog category the person picked). A plain expense has none. */
  accountId?: string;
  categoryId?: string;
  sourceCaptureId?: string;
  /** Set only on the entry "record payment" made for a bill occurrence, and on its reversal / restored copy. */
  billId?: string;
  occurrenceKey?: string;
  /** Idempotency-Key of the capture expense that wrote this row (a double submit returns the same row). */
  idem?: string;
  /** Reverse/correct chain (Decision 2). Absent on every row written before the chain: such a row is a chain's first entry. */
  /** A correction's replacement: the id of the entry it replaces (the Backend's replacesId). */
  replacesId?: string;
  /** The chain's first entry (a row that replaces nothing is its own root: absent). */
  rootId?: string;
  /** Bookkeeping of an Undo-after-delete: the reversed entry this posting was restored from (never shown; makes a second Undo a no-op). */
  restoredFromId?: string;
  rev: number;
  updatedAt: number;
}

/**
 * A superseded entry kept for history: a REVERSED original (effect POSTED, state REVERSED) or a REVERSAL (effect
 * REVERSAL, state POSTED; amountRial/kind are the ORIGINAL's, its postings are the negation). Never counted in any total.
 */
export interface TxHistoryRow extends TransactionRow {
  effect: "POSTED" | "REVERSAL";
  state: "POSTED" | "REVERSED";
  rootId: string;
  /** REVERSAL: the entry it reverses. */
  originalId?: string;
  /** REVERSED original: its reversal and (after an edit) its replacement. */
  reversalId?: string;
  replacementId?: string;
}

/* Catalog rows (the Finance management panel). Money is a decimal string at the currency's scale. */

export interface AccountRow {
  id: string;
  name: string;
  currency: SocialIsoCode;
  scale: number;
  archived: boolean;
  createdAt: number;
  idem?: string;
  rev: number;
  updatedAt: number;
}

export interface CategoryRow {
  id: string;
  name: string;
  kind: "INCOME" | "EXPENSE";
  position: number;
  archived: boolean;
  createdAt: number;
  idem?: string;
  rev: number;
  updatedAt: number;
}

export interface BudgetDefRow {
  id: string;
  name: string;
  currency: SocialIsoCode;
  scale: number;
  limit: string;
  categoryId: string | null;
  period: "WEEKLY" | "MONTHLY" | "CUSTOM";
  timezone: string;
  calendar: "GREGORIAN" | "JALALI";
  firstDayOfWeek: number;
  archived: boolean;
  createdAt: number;
  idem?: string;
  rev: number;
  updatedAt: number;
}

export interface BudgetPeriodRow {
  id: string;
  budgetId: string;
  startDate: string;
  endDate: string;
  /** The budget's terms when the period was created (a later budget edit does not move a period). */
  currency: SocialIsoCode;
  scale: number;
  limit: string;
  categoryId: string | null;
  timezone: string;
  calendar: "GREGORIAN" | "JALALI";
  firstDayOfWeek: number;
  createdAt: number;
  idem?: string;
  rev: number;
  updatedAt: number;
}

export interface SavingsRow {
  /** The goal's id (logical); every edit is a new version row in financeSavingsVersions. */
  id: string;
  revisionId: string;
  name: string;
  currency: SocialIsoCode;
  scale: number;
  target: string;
  mode: "ACCOUNT" | "MANUAL";
  accountId: string | null;
  manualAmount: string | null;
  archived: boolean;
  createdAt: number;
  idem?: string;
  rev: number;
  updatedAt: number;
}

export interface SavingsVersionRow extends Omit<SavingsRow, "id" | "idem"> {
  /** = revisionId. */
  id: string;
  goalId: string;
}

export type PostingRole = "INCOME" | "EXPENSE" | "TRANSFER_OUT" | "TRANSFER_IN" | "ADJUSTMENT" | "FEE";

export interface PostingRow {
  id: string;
  accountId: string;
  currency: SocialIsoCode;
  scale: number;
  /** Signed decimal at `scale` ("-12.50"). */
  amount: string;
  role: PostingRole;
  categoryId: string | null;
}

/** Everything that is not a plain IRR income/expense: transfers, adjustments (opening balance), non-IRR capture expenses. */
export interface LedgerRow {
  id: string;
  /** Set on the payment of a bill in another currency (see TransactionRow.billId). */
  billId?: string;
  occurrenceKey?: string;
  type: "INCOME" | "EXPENSE" | "TRANSFER" | "ADJUSTMENT";
  occurredAt: string;
  localDate: string;
  timezone: string;
  note: string | null;
  sourceCaptureId: string | null;
  postings: PostingRow[];
  exchangeRate: { sourceCurrency: SocialIsoCode; destinationCurrency: SocialIsoCode; rate: string; conversionDate: string; rounding: "HALF_UP" } | null;
  createdAt: number;
  idem?: string;
  rev: number;
  updatedAt: number;
}

export interface BudgetRow {
  /** First day of the Jalali month. */
  id: string;
  budgetToman: number;
  budgetRial: string;
  rev: number;
  updatedAt: number;
}

export interface BillRow extends Bill {
  rev: number;
  updatedAt: number;
}

export interface BillVersionRow extends BillVersion {
  id: string;
  billId: string;
  /** The bill's rev when this version was written: orders versions with the same effectiveFrom. */
  seq: number;
}

export interface BillPaymentRow {
  id: string;
  billId: string;
  key: string;
  paidAt: number;
  /** The expense/income written with this mark. Absent on marks made before payments were posted: none is added later. */
  transactionId?: string;
  /** `seq` of the bill version whose amount was posted. */
  versionSeq?: number;
  rev: number;
  updatedAt: number;
}

/** What a plain transaction carries beyond the UI's Transaction (kept so an Undo of a delete restores it whole). */
export interface TransactionExtras {
  createdAt?: number;
  accountId?: string;
  categoryId?: string;
  sourceCaptureId?: string;
  billId?: string;
  occurrenceKey?: string;
}

export interface FinanceTombstone {
  id: string;
  entityType: "finance-transaction";
  deletedAt: number;
  updatedAt: number;
  rev: number;
  extras?: TransactionExtras;
}

export const TABLES = {
  transactions: "financeTransactions",
  budgets: "financeBudgets",
  bills: "financeBills",
  billVersions: "financeBillVersions",
  billPayments: "financeBillPayments",
  accounts: "financeAccounts",
  categories: "financeCategories",
  budgetDefs: "financeBudgetDefs",
  budgetPeriods: "financeBudgetPeriods",
  savings: "financeSavings",
  savingsVersions: "financeSavingsVersions",
  ledger: "financeLedger",
  history: "financeTxHistory",
  tombstones: "tombstones",
} as const;

export function extrasOf(row: TransactionRow): TransactionExtras {
  const { createdAt, accountId, categoryId, sourceCaptureId, billId, occurrenceKey } = row;
  return {
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(accountId !== undefined ? { accountId } : {}),
    ...(categoryId !== undefined ? { categoryId } : {}),
    ...(sourceCaptureId !== undefined ? { sourceCaptureId } : {}),
    ...(billId !== undefined ? { billId } : {}),
    ...(occurrenceKey !== undefined ? { occurrenceKey } : {}),
  };
}

export function toTransaction(row: TransactionRow): Transaction {
  const { rev: _rev, updatedAt: _updatedAt, amountRial: _amountRial, createdAt: _createdAt, accountId: _accountId, categoryId: _categoryId, sourceCaptureId: _sourceCaptureId, idem: _idem, replacesId: _replacesId, rootId: _rootId, restoredFromId: _restoredFromId, billId: _billId, occurrenceKey: _occurrenceKey, ...tx } = structuredClone(row);
  return tx;
}

export function toBill(row: BillRow): Bill {
  const { rev: _rev, updatedAt: _updatedAt, ...bill } = structuredClone(row);
  return { ...bill, revision: row.rev };
}
