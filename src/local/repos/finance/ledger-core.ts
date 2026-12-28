import type { ResponseData } from "@/api/client";
import { FINANCE_CATEGORIES } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { instantAtTime } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { currencyScale, fromUnits, IRR_SCALE, toUnits } from "./money";
import { TABLES, type AccountRow, type BudgetDefRow, type BudgetPeriodRow, type CategoryRow, type LedgerRow, type PostingRole, type PostingRow, type SavingsRow, type TransactionRow, type TxHistoryRow } from "./rows";
import { midnightOf } from "./dates";

/*
 * The read side of local Finance: one posting list drawn from BOTH stores (plain IRR income/expense rows and the
 * ledger rows), balances / budget spending / savings progress derived from it, and the HTTP-shaped DTOs the
 * Finance management and Ledger panels read (typed from the OpenAPI, so the real screens are reused unchanged).
 *
 * A plain income/expense with no account (everything the Add-expense sheet and Transactions panel write) is a posting
 * with `accountId: null`: it moves the wallet balance and the month, never an account's own balance.
 */

export const LOCAL_ID = "local";
/** The account id a plain transaction's single posting shows in the Ledger panel (it has no account). */
export const UNASSIGNED_ACCOUNT = "local-unassigned";

export type AccountDto = ResponseData<"/api/v1/finance/accounts/{id}", "get">;
export type CategoryDto = ResponseData<"/api/v1/finance/categories/{id}", "get">;
export type BudgetDto = ResponseData<"/api/v1/finance/budgets/{id}", "get">;
export type PeriodDto = ResponseData<"/api/v1/finance/budgets/{id}/periods", "get">["items"][number];
export type SavingsDto = ResponseData<"/api/v1/finance/savings-goals/{id}", "get">;
export type TransactionDto = ResponseData<"/api/v1/finance/transactions/{id}", "get">;

const AMOUNT = /^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,4})?$/;
const invalid = (message: string): never => {
  throw new RepositoryError("invalid", message);
};

/** The Backend's `units(value, scale)`: exact digits only (more fraction digits than the scale is refused). */
export function amountUnits(value: unknown, scale: number, rule: "positive" | "nonnegative" = "positive"): bigint {
  if (typeof value !== "string" || !AMOUNT.test(value)) return invalid("Not an amount");
  const [, fraction = ""] = value.split(".");
  if (fraction.length > scale) return invalid(`More than ${scale} decimals`);
  const units = toUnits(value, scale, "exact");
  if (rule === "positive" && units <= 0n) return invalid("An amount must be positive");
  return units;
}

export function scaleOf(currency: unknown): number {
  try {
    return currencyScale(String(currency));
  } catch {
    return invalid("Unknown currency");
  }
}

export const NAME_MAX = 300;
export function cleanName(value: unknown): string {
  if (typeof value !== "string") return invalid("A name is required");
  const name = value.trim();
  if (name === "" || name.length > NAME_MAX || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(name)) return invalid("Bad name");
  return name;
}

// ── Postings ─────────────────────────────────────────────────────────────

export interface PostingView {
  txId: string;
  /** null = a plain transaction (no account). */
  accountId: string | null;
  currency: string;
  scale: number;
  units: bigint;
  role: PostingRole;
  categoryId: string | null;
  localDate: string;
}

export interface FinanceSnapshot {
  accounts: AccountRow[];
  categories: CategoryRow[];
  defs: BudgetDefRow[];
  periods: BudgetPeriodRow[];
  savings: SavingsRow[];
  simple: TransactionRow[];
  ledger: LedgerRow[];
  /** Reversed originals and reversals of the reverse/correct chain. NEVER feeds `postings` (only effective postings do). */
  history: TxHistoryRow[];
  /** lower-case name of the seven UI categories -> the live EXPENSE catalog category with that name (first by position). */
  expenseIds: Map<string, string>;
  postings: PostingView[];
}

const byCreated = <T extends { createdAt: number; id: string }>(a: T, b: T) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

/** Every table the read side needs, read in one pass (callers inside a transaction get one consistent view). */
export async function readSnapshot(db: LocalDb): Promise<FinanceSnapshot> {
  const [accounts, categories, defs, periods, savings, simple, ledger, history] = await Promise.all([
    db.table<AccountRow, string>(TABLES.accounts).toArray(),
    db.table<CategoryRow, string>(TABLES.categories).toArray(),
    db.table<BudgetDefRow, string>(TABLES.budgetDefs).toArray(),
    db.table<BudgetPeriodRow, string>(TABLES.budgetPeriods).toArray(),
    db.table<SavingsRow, string>(TABLES.savings).toArray(),
    db.table<TransactionRow, string>(TABLES.transactions).toArray(),
    db.table<LedgerRow, string>(TABLES.ledger).toArray(),
    db.table<TxHistoryRow, string>(TABLES.history).toArray(),
  ]);
  accounts.sort(byCreated);
  defs.sort(byCreated);
  savings.sort(byCreated);
  categories.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const expenseIds = expenseCategoryIds(categories);
  const postings: PostingView[] = [];
  for (const row of simple) {
    const units = toUnits(row.amountRial, IRR_SCALE);
    postings.push({
      txId: row.id,
      accountId: row.accountId ?? null,
      currency: "IRR",
      scale: IRR_SCALE,
      units: row.kind === "income" ? units : -units,
      role: row.kind === "income" ? "INCOME" : "EXPENSE",
      categoryId: row.kind === "income" ? null : (row.categoryId ?? (row.category ? (expenseIds.get(row.category) ?? null) : null)),
      localDate: row.day,
    });
  }
  for (const row of ledger) {
    for (const posting of row.postings) {
      postings.push({ txId: row.id, accountId: posting.accountId, currency: posting.currency, scale: posting.scale, units: toUnits(posting.amount, posting.scale), role: posting.role, categoryId: posting.categoryId, localDate: row.localDate });
    }
  }
  return { accounts, categories, defs, periods, savings, simple, ledger, history, expenseIds, postings };
}

/** The Backend adapter's rule: the seven UI categories are EXPENSE categories matched by name, first one wins. */
export function expenseCategoryIds(categories: readonly CategoryRow[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const category of categories) {
    const key = category.name.trim().toLowerCase();
    if (category.kind === "EXPENSE" && !category.archived && (FINANCE_CATEGORIES as readonly string[]).includes(key) && !ids.has(key)) ids.set(key, category.id);
  }
  return ids;
}

export const balanceUnits = (postings: readonly PostingView[], accountId: string): bigint => postings.reduce((sum, p) => (p.accountId === accountId ? sum + p.units : sum), 0n);
export const balanceText = (postings: readonly PostingView[], account: Pick<AccountRow, "id" | "scale">): string => fromUnits(balanceUnits(postings, account.id), account.scale);

/** Spending of a period: EXPENSE and FEE postings of its currency (and category) on days in [startDate, endDate). */
export function periodSpent(snapshot: FinanceSnapshot, period: Pick<BudgetPeriodRow, "startDate" | "endDate" | "currency" | "categoryId">): bigint {
  let spent = 0n;
  for (const p of snapshot.postings) {
    if (p.currency !== period.currency || p.localDate < period.startDate || p.localDate >= period.endDate) continue;
    if (period.categoryId !== null && p.categoryId !== period.categoryId) continue;
    if (p.role === "EXPENSE" || p.role === "FEE") spent -= p.units;
  }
  return spent;
}

/** Progress of a savings goal version: the account's balance (ACCOUNT) or the typed amount (MANUAL). */
export function savingsProgress(snapshot: FinanceSnapshot, goal: Pick<SavingsRow, "mode" | "accountId" | "manualAmount" | "scale">): bigint {
  if (goal.mode === "ACCOUNT") return balanceUnits(snapshot.postings, goal.accountId ?? "");
  return toUnits(goal.manualAmount ?? "0", goal.scale);
}

// ── DTOs ─────────────────────────────────────────────────────────────────

const iso = (ms: number) => new Date(ms).toISOString();
const root = (row: { id: string; createdAt: number; updatedAt: number; rev: number }) => ({
  id: row.id,
  spaceId: LOCAL_ID,
  createdByUserId: LOCAL_ID,
  revision: row.rev,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

export function accountDto(row: AccountRow, snapshot: FinanceSnapshot): AccountDto {
  return { ...root(row), name: row.name, currency: row.currency, scale: row.scale, archived: row.archived, balance: balanceText(snapshot.postings, row) };
}

export function categoryDto(row: CategoryRow): CategoryDto {
  return { ...root(row), name: row.name, kind: row.kind, position: row.position, archived: row.archived };
}

export function budgetDto(row: BudgetDefRow): BudgetDto {
  return { ...root(row), name: row.name, currency: row.currency, scale: row.scale, limit: row.limit, categoryId: row.categoryId, period: row.period, timezone: row.timezone, calendar: row.calendar, firstDayOfWeek: row.firstDayOfWeek, archived: row.archived };
}

export function periodDto(row: BudgetPeriodRow, snapshot: FinanceSnapshot): PeriodDto {
  const limit = toUnits(row.limit, row.scale);
  const spent = periodSpent(snapshot, row);
  return {
    ...root(row),
    budgetId: row.budgetId,
    startDate: row.startDate,
    endDate: row.endDate,
    startAt: midnightOf(row.startDate, row.timezone).toISOString(),
    endAt: midnightOf(row.endDate, row.timezone).toISOString(),
    timezone: row.timezone,
    calendar: row.calendar,
    firstDayOfWeek: row.firstDayOfWeek,
    currency: row.currency,
    scale: row.scale,
    limit: row.limit,
    categoryId: row.categoryId,
    spent: fromUnits(spent, row.scale),
    remaining: fromUnits(limit - spent, row.scale),
    overspent: spent > limit,
  };
}

/** The Backend's `ratioPercent`: two digits, truncated. */
export function ratioPercent(progress: bigint, target: bigint): string {
  return fromUnits((progress * 10_000n) / target, 2);
}

export function savingsDto(version: Omit<SavingsRow, "id" | "idem"> & { goalId: string; current: boolean }, snapshot: FinanceSnapshot): SavingsDto {
  const progress = savingsProgress(snapshot, version);
  const target = toUnits(version.target, version.scale);
  return {
    id: version.goalId,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: version.rev,
    createdAt: iso(version.createdAt),
    updatedAt: iso(version.updatedAt),
    revisionId: version.revisionId,
    current: version.current,
    name: version.name,
    currency: version.currency,
    scale: version.scale,
    target: version.target,
    mode: version.mode,
    accountId: version.accountId,
    manualAmount: version.manualAmount,
    archived: version.archived,
    progress: fromUnits(progress, version.scale),
    percent: ratioPercent(progress, target),
    exceeded: progress > target,
  };
}

/**
 * A plain income/expense as the Ledger shows it: one posting on no account. A live row is an effective POSTED entry;
 * `history` supplies the chain fields of a REVERSED original / a REVERSAL (see TxHistoryRow).
 */
export function simpleDto(row: TransactionRow, snapshot: FinanceSnapshot, history?: TxHistoryRow): TransactionDto {
  const reversal = history?.effect === "REVERSAL";
  const units = toUnits(row.amountRial, IRR_SCALE);
  const signedUnits = (row.kind === "income" ? units : -units) * (reversal ? -1n : 1n);
  const role = row.kind === "income" ? "INCOME" : "EXPENSE";
  const note = reversal ? null : row.note ? `${row.title}\n${row.note}` : row.title;
  const created = row.createdAt ?? row.updatedAt;
  return {
    id: row.id,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: row.rev,
    createdAt: iso(created),
    updatedAt: iso(row.updatedAt),
    type: role,
    effect: history?.effect ?? "POSTED",
    state: history?.state ?? "POSTED",
    occurredAt: new Date(instantAtTime(row.day, row.time ?? "00:00")).toISOString(),
    localDate: row.day,
    timezone: getPlannerTimeZone(),
    note,
    originalId: history?.originalId ?? null,
    replacesId: row.replacesId ?? null,
    reversalId: history?.reversalId ?? null,
    replacementId: history?.replacementId ?? null,
    sourceCaptureId: row.sourceCaptureId ?? null,
    // As the Backend: the reversal, a restored copy and a replacement do not carry the bill link.
    billId: reversal || row.restoredFromId ? null : (row.billId ?? null),
    occurrenceKey: reversal || row.restoredFromId ? null : (row.occurrenceKey ?? null),
    postings: [
      {
        id: `${row.id}:1`,
        accountId: row.accountId ?? UNASSIGNED_ACCOUNT,
        currency: "IRR",
        scale: IRR_SCALE,
        amount: fromUnits(signedUnits, IRR_SCALE),
        role,
        categoryId: row.kind === "income" ? null : (row.categoryId ?? (row.category ? (snapshot.expenseIds.get(row.category) ?? null) : null)),
      },
    ],
    exchangeRate: null,
  };
}

export function ledgerDto(row: LedgerRow): TransactionDto {
  return {
    id: row.id,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: row.rev,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    type: row.type,
    effect: "POSTED",
    state: "POSTED",
    occurredAt: row.occurredAt,
    localDate: row.localDate,
    timezone: row.timezone,
    note: row.note,
    originalId: null,
    replacesId: null,
    reversalId: null,
    replacementId: null,
    sourceCaptureId: row.sourceCaptureId,
    billId: null,
    occurrenceKey: null,
    postings: row.postings.map((p: PostingRow) => ({ ...p })),
    exchangeRate: row.exchangeRate ? { ...row.exchangeRate } : null,
  };
}

/** The ledger as a person reads it: oldest first (the Backend's createdAt asc), plain rows and ledger rows together. */
export function ledgerEntries(snapshot: FinanceSnapshot): { createdAt: number; id: string; dto: TransactionDto }[] {
  const out = [
    ...snapshot.simple.map((row) => ({ createdAt: row.createdAt ?? row.updatedAt, id: row.id, dto: simpleDto(row, snapshot) })),
    ...snapshot.ledger.map((row) => ({ createdAt: row.createdAt, id: row.id, dto: ledgerDto(row) })),
    ...snapshot.history.map((row) => ({ createdAt: row.createdAt ?? row.updatedAt, id: row.id, dto: simpleDto(row, snapshot, row) })),
  ];
  return out.sort(byCreated);
}

/**
 * The Backend's `history()`: walk up from `id` through originalId / replacesId to the chain's root, then breadth-first
 * down through reversalId / replacementId, sorted by (createdAt, id). Undefined when `id` is unknown.
 */
export function chainOf(snapshot: FinanceSnapshot, id: string): TransactionDto[] | undefined {
  const entries = ledgerEntries(snapshot);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let root = byId.get(id);
  if (!root) return undefined;
  const seen = new Set<string>();
  while (root.dto.originalId || root.dto.replacesId) {
    if (seen.has(root.id)) break;
    seen.add(root.id);
    const parent = byId.get((root.dto.originalId ?? root.dto.replacesId)!);
    if (!parent) break;
    root = parent;
  }
  const out: typeof entries = [];
  const queue = [root];
  const visited = new Set<string>();
  while (queue.length) {
    const item = queue.shift()!;
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    out.push(item);
    for (const next of [item.dto.reversalId, item.dto.replacementId]) {
      const entry = next ? byId.get(next) : undefined;
      if (entry) queue.push(entry);
    }
  }
  return out.sort(byCreated).map((entry) => entry.dto);
}
