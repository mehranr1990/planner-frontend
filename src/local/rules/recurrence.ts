import { isValidTimeZone, resolveWallTime } from "./wall-time";

/*
 * Task recurrence rule, ported 1:1 from the Backend (tasks/domain/recurrence.ts: matchesDate, nextDate,
 * recurrenceBatch; contract recurrence.ts: the definition schema). Pure: no storage, no clock. Weekdays are ISO
 * (Monday = 1). Short months and leap days are SKIPPED (a monthly day-31 series has no February), gaps yield a
 * null instant (the occurrence is skipped with reason DST_GAP) and folds take the earlier instant.
 * The calendar event expansion (calendar/domain/expansion.ts) only reuses matchesDate for events; there is no
 * second engine here.
 */

export type RecurrenceRule =
  | { kind: "DAILY"; interval: number }
  | { kind: "WEEKLY"; interval: number }
  | { kind: "WEEKDAYS"; interval: number; weekdays: number[] }
  | { kind: "MONTHLY_DATE"; interval: number; day: number }
  | { kind: "MONTHLY_NTH"; interval: number; weekday: number; nth: number }
  | { kind: "YEARLY"; interval: number; month: number; day: number }
  | { kind: "INTERVAL"; interval: number; unit: "DAY" | "WEEK" | "MONTH" | "YEAR" };

export interface RecurrenceDefinition {
  version: 1;
  startDate: string;
  endDate: string | null;
  localTime: string;
  timezone: string;
  rule: RecurrenceRule;
  exclusionDates: string[];
}

const DAY_MS = 86_400_000;
const utcDay = (value: string) => new Date(`${value}T00:00:00Z`);

export function nextDate(value: string, days = 1): string {
  return new Date(utcDay(value).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

export function matchesDate(def: RecurrenceDefinition, value: string): boolean {
  if (value < def.startDate || (def.endDate !== null && value > def.endDate) || def.exclusionDates.includes(value)) return false;
  const start = utcDay(def.startDate);
  const current = utcDay(value);
  const rule = def.rule;
  const days = Math.round((current.getTime() - start.getTime()) / DAY_MS);
  const months = (current.getUTCFullYear() - start.getUTCFullYear()) * 12 + current.getUTCMonth() - start.getUTCMonth();
  const years = current.getUTCFullYear() - start.getUTCFullYear();
  const weekday = ((current.getUTCDay() + 6) % 7) + 1;
  const startWeekday = ((start.getUTCDay() + 6) % 7) + 1;
  switch (rule.kind) {
    case "DAILY":
      return days % rule.interval === 0;
    case "WEEKLY":
      return days % (7 * rule.interval) === 0;
    case "WEEKDAYS":
      return Math.floor((days + startWeekday - 1) / 7) % rule.interval === 0 && rule.weekdays.includes(weekday);
    case "MONTHLY_DATE":
      return months % rule.interval === 0 && current.getUTCDate() === rule.day;
    case "MONTHLY_NTH":
      return (
        months % rule.interval === 0 &&
        weekday === rule.weekday &&
        (rule.nth === -1
          ? utcDay(nextDate(value, 7)).getUTCMonth() !== current.getUTCMonth()
          : Math.floor((current.getUTCDate() - 1) / 7) + 1 === rule.nth)
      );
    case "YEARLY":
      return years % rule.interval === 0 && current.getUTCMonth() + 1 === rule.month && current.getUTCDate() === rule.day;
    case "INTERVAL":
      switch (rule.unit) {
        case "DAY":
          return days % rule.interval === 0;
        case "WEEK":
          return days % (7 * rule.interval) === 0;
        case "MONTH":
          return months % rule.interval === 0 && current.getUTCDate() === start.getUTCDate();
        case "YEAR":
          return years % rule.interval === 0 && current.getUTCMonth() === start.getUTCMonth() && current.getUTCDate() === start.getUTCDate();
      }
  }
}

/** The instant (epoch ms) of an occurrence, or null when its wall time does not exist (DST gap). */
export function resolveRecurrenceInstant(key: string, timeZone: string): number | null {
  return resolveWallTime(key, timeZone);
}

export interface RecurrenceCandidate {
  /** "YYYY-MM-DDTHH:mm:00": the stable identity of the occurrence within its series. */
  key: string;
  localDate: string;
  /** null = DST gap. */
  instant: number | null;
}

/** Same scan limits as the Backend: at most 366 days examined and `limit` candidates per batch. */
export function recurrenceBatch(def: RecurrenceDefinition, from: string, through: string, limit: number) {
  const candidates: RecurrenceCandidate[] = [];
  let scanned = from;
  let count = 0;
  const until = def.endDate && def.endDate < through ? def.endDate : through;
  let current = from < def.startDate ? def.startDate : from;
  while (current <= until && count < 366 && candidates.length < limit) {
    scanned = current;
    if (matchesDate(def, current)) {
      const key = `${current}T${def.localTime}:00`;
      candidates.push({ key, localDate: current, instant: resolveRecurrenceInstant(key, def.timezone) });
    }
    count++;
    current = nextDate(current);
  }
  return { candidates, scannedThrough: count ? scanned : null, nextDate: current <= until ? current : null };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_ONLY.test(value) || value < "1900-01-01" || value > "9998-12-31") return false;
  return utcDay(value).toISOString().slice(0, 10) === value;
}

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

function validRule(rule: unknown): rule is RecurrenceRule {
  if (!rule || typeof rule !== "object") return false;
  const r = rule as Record<string, unknown>;
  if (!isInt(r.interval, 1, 1000)) return false;
  switch (r.kind) {
    case "DAILY":
    case "WEEKLY":
      return true;
    case "WEEKDAYS":
      return Array.isArray(r.weekdays) && r.weekdays.length >= 1 && r.weekdays.length <= 7 && r.weekdays.every((d) => isInt(d, 1, 7)) && new Set(r.weekdays).size === r.weekdays.length;
    case "MONTHLY_DATE":
      return isInt(r.day, 1, 31);
    case "MONTHLY_NTH":
      return isInt(r.weekday, 1, 7) && (r.nth === -1 || isInt(r.nth, 1, 5));
    case "YEARLY":
      // A real calendar day in a leap year (Feb 29 allowed, Feb 30 not).
      return isInt(r.month, 1, 12) && isInt(r.day, 1, 31) && new Date(Date.UTC(2000, r.month - 1, r.day)).getUTCMonth() === r.month - 1;
    case "INTERVAL":
      return r.unit === "DAY" || r.unit === "WEEK" || r.unit === "MONTH" || r.unit === "YEAR";
    default:
      return false;
  }
}

/** The Backend RecurrenceDefinitionSchema as a type guard (strict: unknown keys are rejected). */
export function isRecurrenceDefinition(value: unknown): value is RecurrenceDefinition {
  if (!value || typeof value !== "object") return false;
  const d = value as Record<string, unknown>;
  if (Object.keys(d).some((key) => !["version", "startDate", "endDate", "localTime", "timezone", "rule", "exclusionDates"].includes(key))) return false;
  if (d.version !== 1 && d.version !== undefined) return false;
  if (!isDate(d.startDate)) return false;
  if (d.endDate !== null && (!isDate(d.endDate) || d.endDate < d.startDate)) return false;
  if (typeof d.localTime !== "string" || !CLOCK.test(d.localTime)) return false;
  if (typeof d.timezone !== "string" || !isValidTimeZone(d.timezone)) return false;
  if (!validRule(d.rule)) return false;
  return Array.isArray(d.exclusionDates) && d.exclusionDates.length <= 1000 && d.exclusionDates.every(isDate) && new Set(d.exclusionDates).size === d.exclusionDates.length;
}
