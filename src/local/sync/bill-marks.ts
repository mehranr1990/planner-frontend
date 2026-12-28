/*
 * Ticks made before a tick recorded its expense: a paid mark without an entry. Sync never posts one by itself (the
 * person may have typed that expense in by hand), so each is put to them: record the expense now, or keep the tick
 * here (`engine.leaveHere`). The reason a mark waits for is `BILL_MARK`.
 */
import type { LocalDb } from "../db";
import { billOccurrences, readBillParts } from "../repos/finance/bills-core";
import { settleMarkedPayment } from "../repos/finance/bills-repo";
import { TABLES, type BillPaymentRow } from "../repos/finance/rows";
import { makeRepoContext, type LocalRepoContext } from "../repos/shared/context";
import { dayOfInstant, msToInstant } from "@/lib/dates/clock-time";
import { joinKey } from "./ctx";
import { recordsTable } from "./tables";

export const BILL_MARK = "bill-mark-only";

export interface BillMark {
  /** Id of the local mark row. */
  id: string;
  name: string;
  amount: string;
  currency: string;
  kind: "expense" | "income";
  /** The occurrence that was ticked, and the day it was ticked. */
  dueDay: string;
  paidDay: string;
}

const markOf = async (db: LocalDb, markId: string) => (await db.table(TABLES.billPayments).get(markId)) as BillPaymentRow | undefined;

/** What recording the expense would write; null when the mark is gone or already has its entry. */
export async function billMark(db: LocalDb, markId: string): Promise<BillMark | null> {
  const mark = await markOf(db, markId);
  if (!mark || mark.transactionId) return null;
  const bill = (await db.table(TABLES.bills).get(mark.billId)) as { kind: BillMark["kind"] } | undefined;
  const [occurrence] = billOccurrences((await readBillParts(db, mark.billId)).versions, mark.key, mark.key);
  if (!bill || !occurrence) return null;
  const { name, amount, currency } = occurrence.version;
  return { id: markId, name, amount, currency, kind: bill.kind, dueDay: mark.key, paidDay: dayOfInstant(msToInstant(mark.paidAt)) };
}

export async function recordMarkedExpense(db: LocalDb, markId: string, ctx: LocalRepoContext = makeRepoContext()): Promise<void> {
  const mark = await markOf(db, markId);
  if (!mark) return;
  await settleMarkedPayment(db, ctx, mark.billId, mark.key, [db.table("syncRecords")], async () => {
    // Sync's note about the bare mark: the entry has a record of its own.
    const records = recordsTable(db);
    await records.where("localKey").equals(joinKey("FINANCE_TRANSACTION", markId)).filter((r) => !r.rev).delete();
  });
}
