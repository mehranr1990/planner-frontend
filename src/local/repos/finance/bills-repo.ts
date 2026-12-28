import type { Bill, BillInput, BillsRepository, BillVersion } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { diffDays, instantToClockTime, parseDay } from "@/lib/dates/clock-time";
import type { LocalDb, OutboxOp } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { commitFinance } from "./atomic";
import { billOccurrences, occurrenceStates, readBillParts, reversedKeys, sortVersions } from "./bills-core";
import { fromUnits, IRR_SCALE, toUnits, unitsToToman } from "./money";
import { TABLES, toBill, toTransaction, type AccountRow, type BillPaymentRow, type BillRow, type BillVersionRow, type TransactionRow } from "./rows";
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
      await commitFinance(db, async (emit) => {
        const stored = (await bills().get(bill.id)) as (BillRow & { accountId?: string }) | undefined;
        if (!stored) throw new RepositoryError("not-found", "No bill");
        const parts = await readBillParts(db, bill.id);
        const [occurrence] = billOccurrences(parts.versions, occurrenceKey, occurrenceKey);
        if (!occurrence) return invalid("Not an occurrence of this bill");
        // A bill in another currency cannot be made on this device.
        if (stored.currency !== CURRENCY) invalid("Only IRR bills can be paid on this device");
        const id = `${bill.id}:${occurrenceKey}`;
        if (await payments().get(id)) throw new RepositoryError("conflict", "Already paid");
        const now = ctx.clock();
        // The bill's own account when it has one; else the one a new expense goes to.
        const own = stored.accountId ? await db.table<AccountRow, string>(TABLES.accounts).get(stored.accountId) : undefined;
        if (own?.archived) throw new RepositoryError("conflict", "The account of this bill is archived");
        const accountId = own?.id ?? (await walletAccount(db, ctx, now, emit));
        const units = toUnits(occurrence.version.amount, IRR_SCALE);
        const entry: TransactionRow = {
          id: ctx.newId(),
          kind: stored.kind,
          amountToman: unitsToToman(units),
          amountRial: fromUnits(units, IRR_SCALE),
          category: stored.kind === "income" ? null : "other",
          title: occurrence.version.name,
          day: ctx.today(),
          time: instantToClockTime(ctx.now()),
          accountId,
          billId: bill.id,
          occurrenceKey,
          createdAt: now,
          rev: 1,
          updatedAt: now,
        };
        await db.table<TransactionRow, string>(TABLES.transactions).add(entry);
        emit({ entityType: "finance-transaction", entityId: entry.id, op: "create", payload: { ...toTransaction(entry), currency: CURRENCY, amountRial: entry.amountRial } });
        const row: BillPaymentRow = { id, billId: bill.id, key: occurrenceKey, paidAt: now, transactionId: entry.id, versionSeq: occurrence.version.seq, rev: 1, updatedAt: now };
        await payments().add(row);
        emit({ entityType: "finance-bill-payment", entityId: id, op: "create", payload: { billId: bill.id, occurrenceKey, paidAt: now, transactionId: entry.id } });
      });
    },
  };
}
