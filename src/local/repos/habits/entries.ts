import type { Habit, HabitTarget } from "@/data/domain";
import { targetOn } from "@/features/habits/domain/habits";
import { addDaysToDay, weekdayOfDay } from "@/lib/dates/clock-time";

/*
 * Habit "entries" derived from the local habit row (done / skipped / rested days and amounts), plus the
 * statistics the Backend computes (planner-backend apps/api/src/modules/habits/domain/habits.ts: `stats`, `due`,
 * `scheduleAt`, decimal units with 3 fraction digits). The local model has ONE schedule (start day + rest
 * weekdays), so there is one schedule version; entries are the current logical entry per day.
 * Pure: no storage here.
 */

export type EntryKind = "CHECKBOX" | "QUANTITY" | "SKIP" | "REST";
export interface EntryState {
  kind: EntryKind;
  state: "RECORDED" | "VOID";
  value: string | null;
}

const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** Exact decimal text (≤ 3 fraction digits) like Backend `decimal(units(x))`. */
export function decimalText(amount: number): string {
  const text = (Math.round(amount * 1000) / 1000).toFixed(3).replace(/\.?0+$/, "");
  return text === "" ? "0" : text;
}

const unitsOf = (value: string): bigint => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0").slice(0, 3));
};

/** The API unit code of a habit: a target's unit as an upper-case code, COUNT without one (api-habits-repository). */
export function unitCodeOf(habit: Habit): string {
  if (!habit.target) return "COUNT";
  const code = habit.target.unit.trim().toUpperCase().replace(/\s+/g, "_");
  return /^[A-Z][A-Z0-9_]{0,29}$/.test(code) ? code : "COUNT";
}

export const isWaterHabit = (habit: Habit): boolean => unitCodeOf(habit) === "ML";

/** The target as an API decimal ("1" for a checkbox habit). */
export const targetText = (habit: Habit): string => (habit.target ? decimalText(habit.target.amount) : "1");

export { targetOn };

/** What tells one measure from another: checkbox (empty) or the unit's spelling; a blank unit counts ("count"). */
export const measureKey = (target: HabitTarget | null | undefined): string => (target ? target.unit.trim().toLowerCase() || "count" : "");

const numeric = (entry: EntryState | null): boolean => entry?.kind === "CHECKBOX" || entry?.kind === "QUANTITY";

/** After a change of type or unit: days already logged keep the target they were logged under. */
export function keepPast(before: Habit, after: Habit): void {
  const past = { ...before.pastTargets };
  for (const day of entryDays(before)) if (!(day in past) && numeric(recordedEntry(before, day))) past[day] = targetOn(before, day);
  after.pastTargets = past;
}

/** A day that no longer holds an amount takes the current measure when it is logged again. */
export function dropCleared(habit: Habit): void {
  for (const day of Object.keys(habit.pastTargets ?? {})) if (!numeric(recordedEntry(habit, day))) delete habit.pastTargets![day];
}

/** The current RECORDED entry of the day, or null. Priority: skip, rest, done, partial amount. */
export function recordedEntry(habit: Habit, day: string): EntryState | null {
  if (habit.skippedDays?.includes(day)) return { kind: "SKIP", state: "RECORDED", value: null };
  if (habit.restDays?.includes(day)) return { kind: "REST", state: "RECORDED", value: null };
  const amount = habit.amounts?.[day];
  const target = targetOn(habit, day);
  if (habit.doneDays.includes(day)) {
    if (!target) return { kind: "CHECKBOX", state: "RECORDED", value: "1" };
    // A day marked done without an amount counts the full target.
    return { kind: "QUANTITY", state: "RECORDED", value: decimalText(Math.max(amount ?? 0, target.amount)) };
  }
  if (target && amount !== undefined && amount > 0) return { kind: "QUANTITY", state: "RECORDED", value: decimalText(amount) };
  return null;
}

/** Every day that has (or had) a current entry in the row. */
export function entryDays(habit: Habit): string[] {
  const days = new Set<string>([...habit.doneDays, ...(habit.skippedDays ?? []), ...(habit.restDays ?? []), ...Object.keys(habit.amounts ?? {})]);
  return [...days].filter((day) => recordedEntry(habit, day) !== null).sort();
}

export const sameEntry = (a: EntryState | null, b: EntryState | null): boolean => a?.kind === b?.kind && a?.value === b?.value && a?.state === b?.state;

// ── schedule (one synthesized version) ───────────────────────────────────

const isoWeekday = (day: number) => (day === 0 ? 7 : day);

export function ruleOf(habit: Habit): { kind: "DAILY" } | { kind: "WEEKDAYS"; weekdays: number[] } {
  const rest = new Set(habit.restWeekdays);
  if (rest.size === 0) return { kind: "DAILY" };
  return { kind: "WEEKDAYS", weekdays: ALL_WEEKDAYS.filter((day) => !rest.has(day)).map(isoWeekday).sort((a, b) => a - b) };
}

/** The effective-from / start day: the habit's start, else its earliest recorded day. */
export function startOf(habit: Habit): string {
  return habit.startDay ?? [...entryDays(habit), "1970-01-01"].sort()[0]!;
}

const dueOn = (habit: Habit, day: string): boolean => day >= startOf(habit) && !habit.restWeekdays.includes(weekdayOfDay(day));

export type DayOutcome = "COMPLETED" | "MISSED" | "PENDING" | "SKIPPED" | "REST" | "PAUSED" | "ARCHIVED" | "UPCOMING";

export interface HabitStats {
  habitId: string;
  from: string;
  to: string;
  asOfDate: string;
  streakScope: "RANGE";
  currentStreak: number;
  longestStreak: number;
  due: number;
  completed: number;
  skipped: number;
  missed: number;
  pending: number;
  completionRate: { numerator: number; denominator: number };
  days: { localDate: string; scheduleId: string | null; timezone: string | null; target: string | null; total: string; outcome: DayOutcome }[];
}

/** Backend `stats`: `to` is exclusive, rest/not-due days are REST, a non-ACTIVE schedule maps every due day to its status. */
export function habitStats(habit: Habit, scheduleId: string, timezone: string, from: string, to: string, asOfDate: string): HabitStats {
  const days: HabitStats["days"] = [];
  let streak = 0;
  let longest = 0;
  let completed = 0;
  let skipped = 0;
  let missed = 0;
  let pending = 0;
  const start = startOf(habit);
  for (let date = from; date < to; date = addDaysToDay(date, 1)) {
    const entry = recordedEntry(habit, date);
    const total = entry && (entry.kind === "CHECKBOX" || entry.kind === "QUANTITY") ? unitsOf(entry.value ?? "0") : 0n;
    const dayTarget = targetOn(habit, date);
    const targetOfDay = dayTarget ? decimalText(dayTarget.amount) : "1";
    const target = unitsOf(targetOfDay);
    const inSchedule = date >= start;
    let outcome: DayOutcome;
    if (!inSchedule || !dueOn(habit, date) || entry?.kind === "REST") outcome = "REST";
    else if (habit.archived) outcome = "ARCHIVED";
    else if (date > asOfDate) outcome = "UPCOMING";
    else if (entry?.kind === "SKIP") {
      outcome = "SKIPPED";
      skipped++;
    } else if (total >= target) {
      outcome = "COMPLETED";
      completed++;
      streak++;
      longest = Math.max(longest, streak);
    } else if (date === asOfDate) {
      outcome = "PENDING";
      pending++;
    } else {
      outcome = "MISSED";
      missed++;
      streak = 0;
    }
    days.push({
      localDate: date,
      scheduleId: inSchedule ? scheduleId : null,
      timezone: inSchedule ? timezone : null,
      target: inSchedule ? targetOfDay : null,
      total: decimalText(Number(total) / 1000),
      outcome,
    });
  }
  return {
    habitId: habit.id,
    from,
    to,
    asOfDate,
    streakScope: "RANGE",
    currentStreak: streak,
    longestStreak: longest,
    due: completed + skipped + missed + pending,
    completed,
    skipped,
    missed,
    pending,
    completionRate: { numerator: completed, denominator: completed + missed + pending },
    days,
  };
}
