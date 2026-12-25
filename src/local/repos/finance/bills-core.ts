import type { BillOccurrence, RepeatRule } from "@/data/personal-services";
import { addDaysToDay, diffDays, parseDay, weekdayOfDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../db";
import { TABLES, type BillPaymentRow, type BillRow, type BillVersionRow } from "./rows";

/**
 * Due days of a rule from `start` within [from, to]: the mock's `occurrencesOf` rule without its 4000-day scan cap
 * (the mock stops 4000 days after `start`, so an old daily bill would show nothing today). The Backend has no such
 * limit (its `dueOn` is closed-form and `preview` spans at most 366 days). A rule with no count is date-based, so the
 * scan starts at `from`; only a count needs the occurrences before it, and it stops once the count is used up.
 */
export function occurrencesBetween(start: string, repeat: RepeatRule | null, from: string, to: string): string[] {
  if (!repeat) return start >= from && start <= to ? [start] : [];
  const days: string[] = [];
  const startDate = parseDay(start)!;
  let seen = 0;
  for (let day = repeat.count === null && from > start ? from : start; day <= to; day = addDaysToDay(day, 1)) {
    const index = diffDays(start, day);
    const due =
      repeat.frequency === "daily" || repeat.frequency === "interval"
        ? index % repeat.interval === 0
        : repeat.frequency === "weekly"
          ? index % (7 * repeat.interval) === 0
          : repeat.frequency === "weekdays"
            ? repeat.weekdays.includes(weekdayOfDay(day)) && Math.floor(index / 7) % repeat.interval === 0
            : repeat.frequency === "monthly"
              ? parseDay(day)!.date === startDate.date
              : parseDay(day)!.date === startDate.date && parseDay(day)!.month === startDate.month;
    if (!due) continue;
    if (repeat.until && day > repeat.until) break;
    seen += 1;
    if (repeat.count !== null && seen > repeat.count) break;
    if (day >= from) days.push(day);
  }
  return days;
}

/** Versions of a bill, oldest first (a later version with the same effectiveFrom supersedes the earlier one). */
export function sortVersions(versions: readonly BillVersionRow[]): BillVersionRow[] {
  return [...versions].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.seq - b.seq);
}

/**
 * Occurrences in [from, to]: each version rules from its effectiveFrom until the next version starts, with its
 * own amount, schedule and archived flag (an archived version has no occurrences). One version = the mock's rule.
 */
export function billOccurrences(versions: readonly BillVersionRow[], from: string, to: string): { day: string; version: BillVersionRow }[] {
  const sorted = sortVersions(versions);
  const out: { day: string; version: BillVersionRow }[] = [];
  sorted.forEach((version, index) => {
    const next = sorted[index + 1];
    const segmentFrom = from > version.effectiveFrom ? from : version.effectiveFrom;
    const end = next ? addDaysToDay(next.effectiveFrom, -1) : to;
    const segmentTo = end < to ? end : to;
    if (version.archived || segmentFrom > segmentTo) return;
    for (const day of occurrencesBetween(version.dueDay, version.repeat, segmentFrom, segmentTo)) out.push({ day, version });
  });
  return out;
}

export function occurrenceStates(versions: readonly BillVersionRow[], payments: readonly BillPaymentRow[], from: string, to: string): BillOccurrence[] {
  const paid = new Set(payments.map((payment) => payment.key));
  return billOccurrences(versions, from, to).map(({ day, version }) => ({
    key: day,
    dueDay: day,
    amount: version.amount,
    currency: version.currency,
    state: paid.has(day) ? "paid" : "unpaid",
  }));
}

export async function readBillParts(db: LocalDb, billId: string): Promise<{ versions: BillVersionRow[]; payments: BillPaymentRow[] }> {
  const [versions, payments] = await Promise.all([
    db.table<BillVersionRow, string>(TABLES.billVersions).where("billId").equals(billId).toArray(),
    db.table<BillPaymentRow, string>(TABLES.billPayments).where("billId").equals(billId).toArray(),
  ]);
  return { versions, payments };
}

export async function allBillRows(db: LocalDb): Promise<BillRow[]> {
  return db.table<BillRow, string>(TABLES.bills).toArray();
}
