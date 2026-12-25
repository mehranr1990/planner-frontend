/*
 * Gap- and fold-aware wall-time resolution (parity FINDINGS F4; Backend tasks/domain/recurrence.ts).
 * `src/lib/dates` keeps its own behaviour (a gap maps to a later instant, a fold to the later occurrence); a
 * recurrence/reminder engine must instead know that a wall time does not exist (gap -> null, never invent an
 * instant) and pick the FIRST occurrence of a repeated one (fold -> earlier instant). Pure, Intl only.
 */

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
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** "YYYY-MM-DDTHH:mm:ss" wall clock of an instant in a zone. */
export function wallKey(instantMs: number, timeZone: string): string {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(instantMs))) parts[part.type] = part.value;
  return `${(parts.year ?? "").padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/** The calendar day ("YYYY-MM-DD") an instant falls on in a zone. */
export function localDateAt(instantMs: number, timeZone: string): string {
  return wallKey(instantMs, timeZone).slice(0, 10);
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || /^[+-]/.test(timeZone)) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/**
 * Epoch ms of the wall time `key` ("YYYY-MM-DDTHH:mm:ss") in `timeZone`. A nonexistent time (DST gap, skipped
 * day) returns null; a repeated time (fold) returns the earlier instant. Offsets are sampled on both sides of any
 * transition within +-48h, so no host-local Date arithmetic is involved.
 */
export function resolveWallTime(key: string, timeZone: string): number | null {
  const naive = Date.parse(`${key}Z`);
  if (!Number.isFinite(naive)) return null;
  const offsets = new Set<number>();
  for (let hours = -48; hours <= 48; hours += 6) {
    const sample = naive + hours * 3_600_000;
    offsets.add(Date.parse(`${wallKey(sample, timeZone)}Z`) - sample);
  }
  const candidates = [...offsets]
    .map((offset) => naive - offset)
    .filter((instant) => wallKey(instant, timeZone) === key)
    .sort((a, b) => a - b);
  return candidates[0] ?? null;
}
