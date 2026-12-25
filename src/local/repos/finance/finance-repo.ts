import { FINANCE_CATEGORIES, type FinanceMonth, type FinanceMonthSummary, type Transaction, type UpcomingBill } from "@/data/domain";
import { jalaliMonthOf } from "@/data/mock/mock-finance";
import { RepositoryError, type FinanceRepository, type TransactionInput } from "@/data/repositories";
import { addDaysToDay, diffDays, parseClockTime, parseDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb, OutboxOp } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { commitFinance } from "./atomic";
import { allBillRows, billOccurrences, readBillParts } from "./bills-core";
import { periodDates } from "./dates";
import { readSnapshot, type FinanceSnapshot } from "./ledger-core";
import { fromUnits, IRR_SCALE, toUnits, tomanToUnits, unitsToToman } from "./money";
import { extrasOf, TABLES, toTransaction, type BillRow, type BudgetDefRow, type BudgetPeriodRow, type FinanceTombstone, type TransactionExtras, type TransactionRow } from "./rows";

/*
 * Local Finance (mirrors src/data/mock/mock-finance.ts; the API adapter's extra rules where the mock has none).
 * Budget months are Jalali months (jalaliMonthOf); every total is derived from the transactions in exact IRR
 * units (bigint), so adding or removing one moves the month, the categories, Overview's summary and the balance
 * together. The month budget is the API adapter's: one MONTHLY.JALALI IRR budget without a category whose month
 * limit is its period snapshot (else its own limit for a month that has not ended); category budgets are the
 * catalog budgets of a category named like one of the seven; the saved/goal figures are the first live IRR savings
 * goal's progress/target. The Finance management panel (gap-*.ts, same tables) writes all of them.
 */

const BILL_WINDOW_DAYS = 90;
const MAX_NOTE = 4000;

const invalid = (message: string): never => {
  throw new RepositoryError("invalid", message);
};

function check(input: Partial<TransactionInput>): void {
  if (input.amountToman !== undefined && !(Number.isFinite(input.amountToman) && input.amountToman > 0)) invalid("An amount must be positive");
  if (input.day !== undefined && parseDay(input.day) === null) invalid(`Bad day "${input.day}"`);
  if (input.time && parseClockTime(input.time) === null) invalid(`Bad time "${input.time}"`);
  if (input.title !== undefined && !input.title.trim()) invalid("A transaction needs a title");
}

function checkCategory(tx: Pick<Transaction, "kind" | "category">): void {
  const ok = tx.kind === "income" ? tx.category === null : tx.category !== null && FINANCE_CATEGORIES.includes(tx.category);
  if (!ok) invalid("Expenses need a category; income has none");
}

/** Toman -> exact IRR units, HALF_UP at the IRR scale; refuses what rounds to nothing or is too large to read back. */
function unitsOf(toman: number): bigint {
  let units: bigint;
  try {
    units = tomanToUnits(toman);
  } catch {
    return invalid("The amount is too large");
  }
  if (units <= 0n) invalid("An amount must be positive");
  return units;
}

const signed = (row: TransactionRow): bigint => {
  const units = toUnits(row.amountRial, IRR_SCALE);
  return row.kind === "income" ? units : -units;
};

const byNewest = (a: Transaction, b: Transaction) => b.day.localeCompare(a.day) || (b.time ?? "").localeCompare(a.time ?? "");

function clean(tx: TransactionRow): TransactionRow {
  const next: TransactionRow = { ...tx, title: tx.title.trim() };
  if (next.note !== undefined) {
    const note = next.note.trim();
    if (note) next.note = note;
    else delete next.note;
  }
  if (`${next.title}\n${next.note ?? ""}`.length > MAX_NOTE) invalid("The title and note are too long");
  return next;
}

/** A row from validated Transaction fields: amountToman is read back from the exact units (HALF_UP applied once). */
function withAmount(tx: Transaction, rev: number, updatedAt: number, extras: TransactionExtras = {}): TransactionRow {
  const units = unitsOf(tx.amountToman);
  return clean({ ...tx, ...extras, amountToman: unitsToToman(units), amountRial: fromUnits(units, IRR_SCALE), rev, updatedAt });
}

/** The month budget the API adapter reads: MONTHLY, JALALI, IRR, live. */
const isMonthly = (def: BudgetDefRow) => !def.archived && def.currency === "IRR" && def.period === "MONTHLY" && def.calendar === "JALALI";

/** The month's limit: its period snapshot, else the budget's limit for a month that has not ended (units, or null). */
function limitUnits(snapshot: FinanceSnapshot, def: BudgetDefRow | undefined, first: string, daysInMonth: number, today: string): bigint | null {
  if (!def) return null;
  const period = snapshot.periods.find((item) => item.budgetId === def.id && item.startDate === first);
  if (period) return toUnits(period.limit, period.scale);
  return addDaysToDay(first, daysInMonth - 1) >= today ? toUnits(def.limit, def.scale) : null;
}

export function createLocalFinanceRepository(db: LocalDb, ctx: LocalRepoContext): FinanceRepository {
  const transactions = () => db.table<TransactionRow, string>(TABLES.transactions);
  const defs = () => db.table<BudgetDefRow, string>(TABLES.budgetDefs);
  const periods = () => db.table<BudgetPeriodRow, string>(TABLES.budgetPeriods);
  const tombstones = () => db.table<FinanceTombstone, string>(TABLES.tombstones);

  const inRange = async (from: string, to: string): Promise<TransactionRow[]> => (from > to ? [] : transactions().where("day").between(from, to, true, true).toArray());

  async function monthOf(start: string): Promise<FinanceMonth> {
    const { start: first, daysInMonth } = jalaliMonthOf(start);
    const snapshot = await readSnapshot(db);
    const last = addDaysToDay(first, daysInMonth - 1);
    const list = snapshot.simple.filter((tx) => tx.day >= first && tx.day <= last);
    const expenses = list.filter((tx) => tx.kind === "expense");
    const sum = (rows: readonly TransactionRow[]) => unitsToToman(rows.reduce((total, row) => total + toUnits(row.amountRial, IRR_SCALE), 0n));
    const today = ctx.today();
    const monthly = snapshot.defs.filter(isMonthly);
    const toman = (units: bigint | null) => (units === null ? null : unitsToToman(units));
    // The wallet: every plain transaction plus the postings of live IRR accounts (opening balances, transfers, fees).
    const liveIrr = new Set(snapshot.accounts.filter((account) => !account.archived && account.currency === "IRR").map((account) => account.id));
    const balance = snapshot.postings.reduce((total, p) => (p.currency === "IRR" && (p.accountId === null || liveIrr.has(p.accountId)) ? total + p.units : total), 0n);
    const goal = snapshot.savings.find((item) => !item.archived && item.currency === "IRR");
    let progress = 0n;
    if (goal) {
      progress = goal.mode === "ACCOUNT" ? snapshot.postings.reduce((total, p) => (p.accountId === goal.accountId ? total + p.units : total), 0n) : toUnits(goal.manualAmount ?? "0", goal.scale);
    }
    return {
      start: first,
      daysInMonth,
      budgetToman: toman(limitUnits(snapshot, monthly.find((def) => def.categoryId === null), first, daysInMonth, today)),
      incomeToman: sum(list.filter((tx) => tx.kind === "income")),
      spentToman: sum(expenses),
      // The API adapter: no live IRR goal -> 0 / null (a real "no goal", not a placeholder); abs() like its rialToToman.
      savedToman: goal ? unitsToToman(progress < 0n ? -progress : progress) : 0,
      savingsGoalToman: goal ? unitsToToman(toUnits(goal.target, goal.scale)) : null,
      balanceToman: unitsToToman(balance),
      categories: FINANCE_CATEGORIES.map((category) => {
        const id = snapshot.expenseIds.get(category);
        return {
          category,
          budgetToman: toman(limitUnits(snapshot, id ? monthly.find((def) => def.categoryId === id) : undefined, first, daysInMonth, today)),
          spentToman: sum(expenses.filter((tx) => tx.category === category)),
        };
      }),
      transactionCount: list.length,
    };
  }

  /** Unpaid occurrences of live expense bills in the next 90 days, soonest first (the API adapter's rule). */
  async function upcomingBills(from: string): Promise<UpcomingBill[]> {
    if (parseDay(from) === null) invalid(`Bad day "${from}"`);
    const to = addDaysToDay(from, BILL_WINDOW_DAYS);
    const due: UpcomingBill[] = [];
    const live = (await allBillRows(db)).filter((bill: BillRow) => !bill.archived && bill.kind === "expense");
    for (const bill of live) {
      const parts = await readBillParts(db, bill.id);
      const paid = new Set(parts.payments.map((payment) => payment.key));
      for (const { day, version } of billOccurrences(parts.versions, from, to)) {
        if (paid.has(day) || day < from) continue;
        due.push({ title: version.name, amountToman: unitsToToman(toUnits(version.amount, IRR_SCALE)), dueDay: day });
      }
    }
    return due.sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.title.localeCompare(b.title, "en"));
  }

  const txOp = (op: OutboxOp["op"], row: TransactionRow, baseRev?: number): OutboxOp => ({
    entityType: "finance-transaction",
    entityId: row.id,
    op,
    ...(baseRev !== undefined ? { baseRev } : {}),
    payload: { ...toTransaction(row), currency: "IRR", amountRial: row.amountRial },
  });

  return {
    async monthSummary(day) {
      if (parseDay(day) === null) invalid(`Bad day "${day}"`);
      const { start } = jalaliMonthOf(day);
      const { daysInMonth, spentToman, budgetToman } = await monthOf(start);
      // No month budget (none made, or a closed month that never got one) -> the Overview shows no budget card.
      if (budgetToman === null) return null;
      const bills = await upcomingBills(day);
      const summary: FinanceMonthSummary = {
        monthStart: start,
        spentToman,
        budgetToman,
        dayOfMonth: diffDays(start, day) + 1,
        daysInMonth,
        nextBill: bills[0] ?? null,
      };
      return summary;
    },

    async month(start) {
      if (parseDay(start) === null) invalid(`Bad day "${start}"`);
      return monthOf(start);
    },

    async transactions(from, to) {
      return (await inRange(from, to)).map(toTransaction).sort(byNewest);
    },

    upcomingBills,

    async transaction(id) {
      const row = await transactions().get(id);
      if (!row) throw new RepositoryError("not-found", `No transaction "${id}"`);
      return toTransaction(row);
    },

    async addTransaction(input) {
      check(input);
      checkCategory(input);
      return commitFinance(db, async (emit) => {
        const now = ctx.clock();
        const row = withAmount({ ...input, id: ctx.newId() }, 1, now, { createdAt: now });
        await transactions().add(row);
        emit(txOp("create", row));
        return toTransaction(row);
      });
    },

    async updateTransaction(id, patch) {
      return commitFinance(db, async (emit) => {
        const before = await transactions().get(id);
        if (!before) throw new RepositoryError("not-found", `No transaction "${id}"`);
        check(patch);
        const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
        const merged = { ...toTransaction(before), ...defined, id } as Transaction;
        checkCategory(merged);
        // An unchanged amount keeps its exact stored value (no re-rounding).
        const next =
          patch.amountToman === undefined
            ? clean({ ...before, ...merged, amountRial: before.amountRial, rev: before.rev + 1, updatedAt: ctx.clock() })
            : withAmount(merged, before.rev + 1, ctx.clock(), extrasOf(before));
        // A category picked in the Transactions panel replaces the catalog category a capture expense was made with.
        if (patch.category !== undefined) delete next.categoryId;
        await transactions().put(next);
        emit(txOp("update", next, before.rev));
        return toTransaction(next);
      });
    },

    async removeTransaction(id) {
      return commitFinance(db, async (emit) => {
        const row = await transactions().get(id);
        if (!row) throw new RepositoryError("not-found", `No transaction "${id}"`);
        const now = ctx.clock();
        await transactions().delete(id);
        // The tombstone keeps the rev so a restore (Undo) continues from it.
        await tombstones().put({ id, entityType: "finance-transaction", deletedAt: now, updatedAt: now, rev: row.rev, extras: extrasOf(row) });
        emit({ entityType: "finance-transaction", entityId: id, op: "delete", baseRev: row.rev, payload: { id } });
        return toTransaction(row);
      });
    },

    async restoreTransaction(tx) {
      check(tx);
      checkCategory(tx);
      return commitFinance(db, async (emit) => {
        if (await transactions().get(tx.id)) throw new RepositoryError("invalid", `"${tx.id}" exists`);
        // Read where it is written: a delete/restore from another connection cannot slip in between.
        const tombstone = await tombstones().get(tx.id);
        const row = withAmount(structuredClone(tx), (tombstone?.rev ?? 0) + 1, ctx.clock(), tombstone?.extras ?? { createdAt: ctx.clock() });
        await transactions().add(row);
        if (tombstone) await tombstones().delete(tx.id);
        emit(txOp("create", row));
        return toTransaction(row);
      });
    },

    async setBudget(start, budgetToman) {
      if (!(Number.isFinite(budgetToman) && budgetToman > 0)) invalid("A budget must be positive");
      if (parseDay(start) === null) invalid(`Bad day "${start}"`);
      const units = unitsOf(budgetToman);
      const limit = fromUnits(units, IRR_SCALE);
      const { start: first } = jalaliMonthOf(start);
      await commitFinance(db, async (emit) => {
        // The API adapter's steps in one transaction: find or make the month budget, find or make the month's
        // period, set the period's limit. Each row made or changed carries exactly one op.
        const now = ctx.clock();
        let def = (await defs().toArray()).filter((item) => isMonthly(item) && item.categoryId === null).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
        if (!def) {
          def = {
            id: ctx.newId(),
            name: "Monthly budget",
            currency: "IRR",
            scale: IRR_SCALE,
            limit,
            categoryId: null,
            period: "MONTHLY",
            timezone: getPlannerTimeZone(),
            calendar: "JALALI",
            firstDayOfWeek: 6,
            archived: false,
            createdAt: now,
            rev: 1,
            updatedAt: now,
          };
          await defs().add(def);
          emit({ entityType: "finance-budget", entityId: def.id, op: "create", payload: { ...def } });
        }
        const budget = def;
        const period = (await periods().where("budgetId").equals(budget.id).toArray()).find((item) => item.startDate === first);
        if (!period) {
          const dates = periodDates(first, "MONTHLY", "JALALI", budget.firstDayOfWeek);
          const row: BudgetPeriodRow = {
            id: ctx.newId(),
            budgetId: budget.id,
            ...dates,
            currency: budget.currency,
            scale: budget.scale,
            limit,
            categoryId: null,
            timezone: budget.timezone,
            calendar: budget.calendar,
            firstDayOfWeek: budget.firstDayOfWeek,
            createdAt: now,
            rev: 1,
            updatedAt: now,
          };
          await periods().add(row);
          emit({ entityType: "finance-budget-period", entityId: row.id, op: "create", payload: { ...row } });
        } else if (toUnits(period.limit, period.scale) !== units) {
          const next: BudgetPeriodRow = { ...period, limit, rev: period.rev + 1, updatedAt: now };
          await periods().put(next);
          emit({ entityType: "finance-budget-period", entityId: next.id, op: "update", baseRev: period.rev, payload: { ...next } });
        }
      });
      return monthOf(first);
    },
  };
}
