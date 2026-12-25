import type { FinanceReportsRepository } from "@/data/personal-services";
import { RepositoryError } from "@/data/repositories";
import { diffDays, instantAtTime, parseDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { LocalDb } from "../../db";
import { readSnapshot } from "./ledger-core";
import { unitsToText } from "./money";
import { TABLES, type TransactionRow } from "./rows";

/*
 * Local reports and export over every posting the profile has: plain IRR income/expense and the ledger rows
 * (transfers, fees, adjustments, capture expenses). One row per currency, never summed or converted across
 * currencies (the Backend's definitions: expense = EXPENSE + FEE, window = days from..to). Exact bigint sums shown
 * as decimal strings.
 */

const MAX_RANGE_DAYS = 366;

function checkRange(from: string, to: string): void {
  if (parseDay(from) === null || parseDay(to) === null) throw new RepositoryError("invalid", "Bad day");
  const days = diffDays(from, to) + 1;
  if (days < 1 || days > MAX_RANGE_DAYS) throw new RepositoryError("invalid", "A range is 1-366 days");
}

/**
 * The Backend export's guard (finance reports.service csvText): every cell is quoted, and a cell that starts
 * (after whitespace) with = + - @ tab or CR gets a leading apostrophe so a spreadsheet never reads it as a formula.
 */
export function csvText(value: string): string {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

const CSV_HEADER = "transactionId,type,effect,occurredAt,localDate,timezone,accountId,currency,amount,role,note";

export function createLocalFinanceReportsRepository(db: LocalDb): FinanceReportsRepository {
  const inRange = async (from: string, to: string): Promise<TransactionRow[]> =>
    db.table<TransactionRow, string>(TABLES.transactions).where("day").between(from, to, true, true).toArray();

  return {
    async report(from, to) {
      checkRange(from, to);
      const snapshot = await readSnapshot(db);
      const rows = snapshot.postings.filter((p) => p.localDate >= from && p.localDate <= to);
      if (rows.length === 0) return { from, to, postingCount: 0, currencies: [] };
      const groups = new Map<string, { scale: number; income: bigint; expense: bigint; fees: bigint; transferIn: bigint; transferOut: bigint; adjustments: bigint; net: bigint }>();
      for (const p of rows) {
        const g = groups.get(p.currency) ?? { scale: p.scale, income: 0n, expense: 0n, fees: 0n, transferIn: 0n, transferOut: 0n, adjustments: 0n, net: 0n };
        g.net += p.units;
        if (p.role === "INCOME") g.income += p.units;
        else if (p.role === "EXPENSE") g.expense -= p.units;
        else if (p.role === "FEE") {
          g.expense -= p.units;
          g.fees -= p.units;
        } else if (p.role === "TRANSFER_IN") g.transferIn += p.units;
        else if (p.role === "TRANSFER_OUT") g.transferOut -= p.units;
        else g.adjustments += p.units;
        groups.set(p.currency, g);
      }
      return {
        from,
        to,
        postingCount: rows.length,
        currencies: [...groups.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([currency, g]) => ({
            currency,
            income: unitsToText(g.income, g.scale),
            expense: unitsToText(g.expense, g.scale),
            fees: unitsToText(g.fees, g.scale),
            transferIn: unitsToText(g.transferIn, g.scale),
            transferOut: unitsToText(g.transferOut, g.scale),
            adjustments: unitsToText(g.adjustments, g.scale),
            net: unitsToText(g.net, g.scale),
          })),
      };
    },

    async exportFile(from, to, format) {
      checkRange(from, to);
      const list = (await inRange(from, to)).sort((a, b) => a.day.localeCompare(b.day) || (a.time ?? "").localeCompare(b.time ?? "") || a.id.localeCompare(b.id));
      const ledger = (await readSnapshot(db)).ledger.filter((row) => row.localDate >= from && row.localDate <= to).sort((a, b) => a.localDate.localeCompare(b.localDate) || a.id.localeCompare(b.id));
      if (format === "json") {
        const transactions = [
          ...list.map(({ rev: _rev, updatedAt: _updatedAt, amountRial: _amountRial, idem: _idem, ...tx }) => tx),
          ...ledger.map(({ rev: _rev, updatedAt: _updatedAt, idem: _idem, ...entry }) => entry),
        ];
        return { blob: new Blob([JSON.stringify({ version: 1, from, to, transactions }, null, 2)], { type: "application/json" }), filename: "personal-finance.json" };
      }
      const timezone = getPlannerTimeZone();
      const lines = list.map((tx) => {
        const type = tx.kind === "income" ? "INCOME" : "EXPENSE";
        const note = tx.note ? `${tx.title}\n${tx.note}` : tx.title;
        return [tx.id, type, "POSTED", instantAtTime(tx.day, tx.time ?? "00:00"), tx.day, timezone, tx.accountId ?? "local", "IRR", tx.amountRial, type, note].map(csvText).join(",");
      });
      for (const entry of ledger) {
        for (const p of entry.postings) lines.push([entry.id, entry.type, "POSTED", entry.occurredAt, entry.localDate, entry.timezone, p.accountId, p.currency, p.amount, p.role, entry.note ?? ""].map(csvText).join(","));
      }
      return { blob: new Blob([[CSV_HEADER, ...lines].join("\r\n") + "\r\n"], { type: "text/csv; charset=utf-8" }), filename: "personal-finance.csv" };
    },
  };
}
