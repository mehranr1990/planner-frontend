/*
 * Local-hour slices of a time span (Backend insight-patterns.service.ts `slices`): every step re-reads the wall clock
 * in the zone, so DST gaps/folds are attributed exactly (a fall-back day sums to 25 hours, not 24).
 */
export interface Slice {
  day: string;
  hour: number;
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number;
  minutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function zonedFields(ms: number, timeZone: string) {
  const parts = formatter(timeZone).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAYS.indexOf(get("weekday")),
  };
}

export function sliceSpan(startMs: number, endMs: number, timeZone: string): Slice[] {
  const out: Slice[] = [];
  let at = startMs;
  while (at < endMs) {
    const l = zonedFields(at, timeZone);
    const toBoundary = (60 - l.minute) * 60_000 - l.second * 1000 - (((at % 1000) + 1000) % 1000);
    const next = Math.min(endMs, at + Math.max(1, toBoundary));
    out.push({ day: l.day, hour: l.hour, weekday: l.weekday, minutes: (next - at) / 60_000 });
    at = next;
  }
  return out;
}
