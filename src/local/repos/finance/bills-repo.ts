import type { Bill, BillInput, BillsRepository, BillVersion } from "@/data/personal-services";
import { FINANCE_CATEGORIES, type FinanceCategory } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { dayOfInstant, diffDays, instantToClockTime, msToInstant, parseDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { Table } from "dexie";
import type { LocalDb, OutboxOp } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { commitFinance } from "./atomic";
import { billOccurrences, occurrenceStates, readBillParts, reversedKeys, sortVersions } from "./bills-core";
import { currencyScale, fromUnits, IRR_SCALE, toUnits, unitsToToman } from "./money";
import { TABLES, toBill, toTransaction, type AccountRow, type BillPaymentRow, type BillRow, type BillVersionRow, type CategoryRow, type LedgerRow, type TransactionRow } from "./rows";
import { walletAccount } from "./wallet";

/*
 * Local Bills (mirrors src/data/mock/mock-personal-services.ts bills, with the API's validation and its version
 * semantics). Money stays the exact IRR decimal string. recordPayment writes the paid mark AND the expense (income for
 * an income bill) in one transaction, as the Backend's payBill posts it: the version's amount, dated at the moment of
 * the tick, on the bill's account. A mark from before that has no entry and none is ever added for it (the person may
 * have typed it by hand).
 */

const CURRENCY = "IRR";
const MAX_RANGE_DAYS = 366;
const AMOUNT = /^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,4})?$/;

const invalid = (message: string): never => {
  throw new RepositoryError("invalid", message);
};

function checkInput(input: Partial<BillInput>): void {
  if (input.name !== undefined && (!input.name.trim() || input.name.length > 300)) invalid("A bill needs a name (up to 300 characters)");
  if (input.amountRial !== undefined) {
    if (!AMOUNT.test(input.amountRial) || !/[1-9]/.test(input.amountRial)) invalid("Amount must be positive");
    try {
      // The currency's own scale: the server refuses extra digits, it never rounds them.
      toUnits(input.amountRial, IRR_SCALE, "exact");
    } catch {
      invalid(`IRR amounts have at most ${IRR_SCALE} decimals`);
    }
  }
  if (input.dueDay !== undefined && parseDay(input.dueDay) === null) invalid("Bad due day");
}

function checkRange(from: string, to: string): void {
  if (parseDay(from) === null || parseDay(to) === null) invalid("Bad day");
  const days = diffDays(from, to) + 1;
  if (days < 1 || days > MAX_RANGE_DAYS) invalid("A range is 1-366 days");
}

const versionOf = (bill: BillRow): BillVersionRow => ({
  id: `${bill.id}:${bill.rev}`,
  billId: bill.id,
  seq: bill.rev,
  effectiveFrom: bill.effectiveFrom,
  current: true,
  name: bill.name,
  amount: bill.amount,
  currency: bill.currency,
  dueDay: bill.dueDay,
  repeat: bill.repeat,
  archived: bill.archived,
});

const billOp = (op: "create" | "update", before: BillRow | null, after: BillRow): OutboxOp => ({
  entityType: "finance-bill",
  entityId: after.id,
  op,
  ...(before ? { baseRev: before.rev } : {}),
  payload: toBill(after),
});

/**
 * `settle` = the occurrence was ticked before entries were recorded: the person asks for its expense now. It takes the
 * day of the tick, and only a mark that still has no entry gets one (checked inside the transaction).
 */
async function postPayment(db: LocalDb, ctx: LocalRepoContext, billId: string, occurrenceKey: string, settle: boolean, extra: Table[] = [], after: () => Promise<void> = async () => {}): Promise<void> {
  const bills = () => db.table<BillRow, string>(TABLES.bills);
  const payments = () => db.table<BillPaymentRow, string>(TABLES.billPayments);
  await commitFinance(
    db,
    async (emit) => {
      const stored = (await bills().get(billId)) as (BillRow & { accountId?: string; categoryId?: string }) | undefined;
      if (!stored) throw new RepositoryError("not-found", "No bill");
      const parts = await readBillParts(db, billId);
      const [occurrence] = billOccurrences(parts.versions, occurrenceKey, occurrenceKey);
      if (!occurrence) return invalid("Not an occurrence of this bill");
      const id = `${billId}:${occurrenceKey}`;
      const mark = await payments().get(id);
      if (settle ? !mark || mark.transactionId : mark) throw new RepositoryError("conflict", "Already paid");
      const now = ctx.clock();
      const paidAt = mark?.paidAt ?? now;
      const paidInstant = mark ? msToInstant(paidAt) : ctx.now();
      const paidDay = mark ? dayOfInstant(paidInstant) : ctx.today();
      // The bill's own account when it has one; else the one a new expense goes to.
      const own = stored.accountId ? await db.table<AccountRow, string>(TABLES.accounts).get(stored.accountId) : undefined;
      if (own?.archived) throw new RepositoryError("conflict", "The account of this bill is archived");
      // A catalog category only comes with a bill made online; the local forms give a bill none.
      const category = stored.categoryId ? await db.table<CategoryRow, string>(TABLES.categories).get(stored.categoryId) : undefined;
      const link = { billId, occurrenceKey };
      let entry: { id: string };
      if (stored.currency === CURRENCY) {
        const units = toUnits(occurrence.version.amount, IRR_SCALE);
        const uiName = category?.name.trim().toLowerCase() as FinanceCategory | undefined;
        const row: TransactionRow = {
          id: ctx.newId(),
          kind: stored.kind,
          amountToman: unitsToToman(units),
          amountRial: fromUnits(units, IRR_SCALE),
          category: stored.kind === "income" ? null : uiName && FINANCE_CATEGORIES.includes(uiName) ? uiName : "other",
          title: occurrence.version.name,
          day: paidDay,
          time: instantToClockTime(paidInstant),
          accountId: own?.id ?? (await walletAccount(db, ctx, now, emit)),
          ...(category ? { categoryId: category.id } : {}),
          ...link,
          createdAt: now,
          rev: 1,
          updatedAt: now,
        };
        await db.table<TransactionRow, string>(TABLES.transactions).add(row);
        emit({ entityType: "finance-transaction", entityId: row.id, op: "create", payload: { ...toTransaction(row), currency: CURRENCY, amountRial: row.amountRial } });
        entry = row;
      } else {
        // Another currency (a bill made online): a ledger entry on the bill's account, never converted.
        if (!own) return invalid("This bill's account is not on this device");
        const scale = currencyScale(stored.currency);
        const units = toUnits(occurrence.version.amount, scale);
        const role = stored.kind === "income" ? "INCOME" : "EXPENSE";
        const row: LedgerRow = {
          id: ctx.newId(),
          type: role,
          occurredAt: new Date(paidInstant).toISOString(),
          localDate: paidDay,
          timezone: getPlannerTimeZone(),
          note: null,
          sourceCaptureId: null,
          postings: [{ id: ctx.newId(), accountId: own.id, currency: own.currency, scale, amount: fromUnits(role === "INCOME" ? units : -units, scale), role, categoryId: category?.id ?? null }],
          exchangeRate: null,
          ...link,
          createdAt: now,
          rev: 1,
          updatedAt: now,
        };
        await db.table<LedgerRow, string>(TABLES.ledger).add(row);
        emit({ entityType: "finance-ledger-entry", entityId: row.id, op: "create", payload: { ...row } });
        entry = row;
      }
      const row: BillPaymentRow = { id, billId, key: occurrenceKey, paidAt, transactionId: entry.id, versionSeq: occurrence.version.seq, rev: (mark?.rev ?? 0) + 1, updatedAt: now };
      await payments().put(row);
      emit({ entityType: "finance-bill-payment", entityId: id, op: mark ? "update" : "create", payload: { billId, occurrenceKey, paidAt, transactionId: entry.id } });
      await after();
    },
    extra,
  );
}

/** See `postPayment`; `extra` / `after` let Sync drop its own note of the old mark in the same transaction. */
export function settleMarkedPayment(db: LocalDb, ctx: LocalRepoContext, billId: string, occurrenceKey: string, extra: Table[] = [], after?: () => Promise<void>): Promise<void> {
  return postPayment(db, ctx, billId, occurrenceKey, true, extra, after);
}

export function createLocalBillsRepository(db: LocalDb, ctx: LocalRepoContext): BillsRepository {
  const bills = () => db.table<BillRow, string>(TABLES.bills);
  const versions = () => db.table<BillVersionRow, string>(TABLES.billVersions);
  const payments = () => db.table<BillPaymentRow, string>(TABLES.billPayments);

  /** Stores the next version of the stored bill. The caller's `bill.revision` is not a lock (the API retries on a stale one too); the stored rev is read inside the transaction. */
  async function nextVersion(id: string, change: (next: BillRow) => void): Promise<Bill> {
    return commitFinance(db, async (emit) => {
      const before = await bills().get(id);
      if (!before) throw new RepositoryError("not-found", "No bill");
      const next: BillRow = { ...structuredClone(before), rev: before.rev + 1, updatedAt: ctx.clock() };
      change(next);
      next.revision = next.rev;
      await bills().put(next);
      await versions().put(versionOf(next));
      emit(billOp("update", before, next));
      return toBill(next);
    });
  }

  return {
    async list(archived) {
      return (await bills().toArray())
        .filter((row) => row.archived === archived)
        .map(toBill)
        .sort((a, b) => a.dueDay.localeCompare(b.dueDay));
    },

    async create(input) {
      checkInput(input);
      if (!input.name.trim()) invalid("A bill needs a name");
      return commitFinance(db, async (emit) => {
        const row: BillRow = {
          id: ctx.newId(),
          revision: 1,
          name: input.name.trim(),
          kind: input.kind,
          amount: input.amountRial,
          currency: CURRENCY,
          dueDay: input.dueDay,
          repeat: structuredClone(input.repeat),
          archived: false,
          effectiveFrom: input.dueDay,
          rev: 1,
          updatedAt: ctx.clock(),
        };
        await bills().add(row);
        await versions().add(versionOf(row));
        emit(billOp("create", null, row));
        return toBill(row);
      });
    },

    async update(bill, patch, effectiveFrom) {
      checkInput(patch);
      if (parseDay(effectiveFrom) === null) invalid("Bad day");
      if (patch.kind !== undefined && patch.kind !== bill.kind) invalid("A bill's type cannot change");
      return nextVersion(bill.id, (next) => {
        if (patch.name !== undefined) next.name = patch.name.trim();
        if (patch.amountRial !== undefined) next.amount = patch.amountRial;
        if (patch.dueDay !== undefined) next.dueDay = patch.dueDay;
        if (patch.repeat !== undefined) next.repeat = structuredClone(patch.repeat);
        next.effectiveFrom = effectiveFrom;
      });
    },

    async setArchived(bill, archived, effectiveFrom) {
      if (parseDay(effectiveFrom) === null) invalid("Bad day");
      return nextVersion(bill.id, (next) => {
        next.archived = archived;
        next.effectiveFrom = effectiveFrom;
      });
    },

    async preview(billId, from, to) {
      checkRange(from, to);
      if (!(await bills().get(billId))) throw new RepositoryError("not-found", "No bill");
      const parts = await readBillParts(db, billId);
      return occurrenceStates(parts.versions, parts.payments, from, to, await reversedKeys(db, parts.payments));
    },

    async history(billId) {
      if (!(await bills().get(billId))) throw new RepositoryError("not-found", "No bill");
      const rows = (await readBillParts(db, billId)).versions;
      const latest = Math.max(...rows.map((row) => row.seq));
      return sortVersions(rows)
        .reverse()
        .map(({ id: _id, billId: _billId, seq, ...version }): BillVersion => ({ ...structuredClone(version), current: seq === latest }));
    },

    async recordPayment(bill, occurrenceKey) {
      if (parseDay(occurrenceKey) === null) invalid("Bad occurrence");
      await postPayment(db, ctx, bill.id, occurrenceKey, false);
    },
  };
}
