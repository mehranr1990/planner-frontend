/*
 * Finance date rules ported from the Backend (apps/api/src/modules/finance/domain/dates.ts): a budget period's
 * bounds, a zone's local date, a zone's midnight. Pure; Intl only (no network).
 */

export function localDateIn(instantMs: number, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(instantMs))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDays(date: string, count: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}

/** The first instant of `date` in `timezone` (binary search over +-3 days, as the Backend does). */
export function midnightOf(date: string, timezone: string): Date {
  const utc = Date.parse(`${date}T00:00:00Z`);
  let lo = utc - 3 * 86_400_000;
  let hi = utc + 3 * 86_400_000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDateIn(mid, timezone) < date) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

export function validRange(from: string, to: string, max = 366): number {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (!Number.isInteger(days) || days < 1 || days > max) throw new RangeError("INVALID_RANGE");
  return days;
}

function monthId(date: string, calendar: "GREGORIAN" | "JALALI"): string {
  return new Intl.DateTimeFormat("en", { calendar: calendar === "JALALI" ? "persian" : "gregory", timeZone: "UTC", year: "numeric", month: "numeric", numberingSystem: "latn" })
    .formatToParts(new Date(`${date}T12:00:00Z`))
    .filter((part) => part.type === "year" || part.type === "month")
    .map((part) => part.value)
    .join("/");
}

export type BudgetPeriodKind = "WEEKLY" | "MONTHLY" | "CUSTOM";

/** [startDate, endDate) of the period that holds `date`; CUSTOM takes its own end (1-366 days). */
export function periodDates(date: string, kind: BudgetPeriodKind, calendar: "GREGORIAN" | "JALALI", firstDay: number, end?: string): { startDate: string; endDate: string } {
  if (kind === "CUSTOM") {
    if (!end) throw new RangeError("END_REQUIRED");
    validRange(date, end);
    return { startDate: date, endDate: end };
  }
  if (kind === "WEEKLY") {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    const startDate = addDays(date, -((weekday - firstDay + 7) % 7));
    return { startDate, endDate: addDays(startDate, 7) };
  }
  let startDate = date;
  let endDate = addDays(date, 1);
  const id = monthId(date, calendar);
  for (let i = 0; i < 32 && monthId(addDays(startDate, -1), calendar) === id; i++) startDate = addDays(startDate, -1);
  for (let i = 0; i < 32 && monthId(endDate, calendar) === id; i++) endDate = addDays(endDate, 1);
  return { startDate, endDate };
}

export function isValidZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}
