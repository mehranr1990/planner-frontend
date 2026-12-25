import { zonedFields } from "./zoned";

/*
 * Pure helpers of the Backend's detailed statistics, ported 1:1 so local numbers match the online ones:
 * insights/domain/metrics.ts (decimal strings, comparison, buckets) and focus/domain/{intervals,dates}.ts
 * (clip, interval union, day boundaries). No clock, no I/O.
 */

export const addDates = (date: string, days = 1): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** n / d rounded half-up to `places` digits, as a decimal string ("66.666667"). */
export function rounded(n: bigint, d: bigint, places = 6): string {
  if (d === 0n) throw new RangeError("ZERO_DENOMINATOR");
  const negative = n < 0n !== d < 0n;
  const abs = n < 0n ? -n : n;
  const den = d < 0n ? -d : d;
  const unit = 10n ** BigInt(places);
  const v = (abs * unit * 2n + den) / (2n * den);
  return `${negative && v !== 0n ? "-" : ""}${v / unit}.${(v % unit).toString().padStart(places, "0")}`;
}

/** A decimal string with at most 6 fraction digits -> integer millionths. */
export function fixed(value: string): bigint {
  const negative = value.startsWith("-");
  const [a, b = ""] = value.replace(/^-/, "").split(".");
  if (b.length > 6) throw new RangeError("INVALID_PRECISION");
  const n = BigInt(a!) * 1_000_000n + BigInt(b.padEnd(6, "0"));
  return negative ? -n : n;
}

export function comparison(current: string | null, previous: string | null) {
  if (current === null || previous === null) return { absoluteChange: null, percentageChange: null, reason: "NO_OBSERVATION" as const };
  const c = fixed(current);
  const p = fixed(previous);
  const delta = c - p;
  return {
    absoluteChange: rounded(delta, 1_000_000n),
    percentageChange: p === 0n ? null : rounded(delta * 100n, p < 0n ? -p : p),
    reason: p === 0n ? ("NO_BASELINE" as const) : null,
  };
}

export type Grouping = "DAY" | "WEEK" | "MONTH";

/** Half-open date buckets [from, to) of the grouping; the first/last may be partial. `firstDayOfWeek`: 0 = Sunday. */
export function buckets(from: string, to: string, grouping: Grouping, firstDayOfWeek: number) {
  const result: { from: string; to: string; partial: boolean }[] = [];
  let start = from;
  while (start < to) {
    let boundary: string;
    let nominal: string;
    if (grouping === "DAY") {
      nominal = start;
      boundary = addDates(start);
    } else if (grouping === "WEEK") {
      const weekday = new Date(`${start}T00:00:00Z`).getUTCDay();
      nominal = addDates(start, -((weekday - firstDayOfWeek + 7) % 7));
      boundary = addDates(nominal, 7);
    } else {
      nominal = `${start.slice(0, 7)}-01`;
      const d = new Date(`${nominal}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() + 1);
      boundary = d.toISOString().slice(0, 10);
    }
    const end = boundary < to ? boundary : to;
    result.push({ from: start, to: end, partial: start !== nominal || end !== boundary });
    start = end;
  }
  return result;
}

export interface Interval {
  start: number;
  end: number;
}

/** Half-open UTC intervals: an endpoint touching another interval has no overlap. */
export function clip(value: Interval, range: Interval): Interval | null {
  const start = Math.max(value.start, range.start);
  const end = Math.min(value.end, range.end);
  return end > start ? { start, end } : null;
}

export function unionMilliseconds(values: Interval[]): number {
  const ordered = values.filter((v) => v.end > v.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const first = ordered[0];
  if (!first) return 0;
  let total = 0;
  let start = first.start;
  let end = first.end;
  for (const value of ordered.slice(1)) {
    if (value.start > end) {
      total += end - start;
      start = value.start;
      end = value.end;
    } else if (value.end > end) end = value.end;
  }
  return total + end - start;
}

const boundaries = new Map<string, number>();

/** Earliest instant of a local day in the zone (a skipped local date takes the next date's boundary); DST-exact. */
export function dayBoundary(date: string, zone: string): number {
  const key = `${zone}|${date}`;
  const known = boundaries.get(key);
  if (known !== undefined) return known;
  let lo = Date.parse(`${date}T00:00:00Z`) - 36 * 3_600_000;
  let hi = lo + 72 * 3_600_000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (zonedFields(mid, zone).day < date) lo = mid + 1;
    else hi = mid;
  }
  boundaries.set(key, lo);
  return lo;
}

/** Local day ("YYYY-MM-DD") of an instant in the zone. */
export const localDay = (ms: number, zone: string): string => zonedFields(ms, zone).day;
