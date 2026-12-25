import type { Habit, Task } from "@/data/domain";
import type { RepeatRule, ReminderSchedule } from "@/data/personal-services";
import { occurrencesOf } from "@/data/mock/mock-personal-services";
import { addDaysToDay, addMinutesToInstant, dayOfInstant, instantAt, instantAtTime as wallInstant, minutesOfInstant, parseClockTime, weekdayOfDay } from "@/lib/dates/clock-time";

/*
 * Pure reminder maths: which planned instants a definition has, the next one, the latest one already past, and
 * which reminders are due to be SHOWN. Recurrence reuses the app's own day-rule helper (`occurrencesOf`, also used
 * by bills); wall-clock times become instants through the planner-zone helpers, so a DST change moves the
 * instant, not the wall time. Nothing here reads a clock or a database.
 */

/** Only the Task fields a reminder reads. */
export type ReminderTask = Pick<Task, "date" | "time" | "deadline" | "status">;

/** Repeating reminders catch up on at most this many days of missed occurrences (one is shown, never a burst). */
export const CATCH_UP_DAYS = 14;
const FAR_DAYS = 3000;

export interface ScheduleInput {
  schedule: ReminderSchedule;
  /** The linked task, or null when absent / not linked. */
  task: ReminderTask | null;
}

const ms = (instant: string) => Date.parse(instant);

/** Wall time to instant. A time inside a spring-forward gap does not exist: it moves forward by the gap, never earlier. */
function instantAtTime(day: string, time: string): string {
  const instant = wallInstant(day, time);
  const delta = (parseClockTime(time) ?? 0) - minutesOfInstant(instant);
  return delta > 0 ? addMinutesToInstant(instant, delta) : instant;
}

/** Planned instants of a one-off schedule (null = none, e.g. the task has no such date). */
function singleInstant({ schedule, task }: ScheduleInput): string | null {
  if (schedule.kind === "at") return Number.isNaN(ms(schedule.at)) ? null : schedule.at;
  if (schedule.kind === "local") return instantAtTime(schedule.day, schedule.time);
  if (!task || task.status === "done") return null;
  const day = schedule.field === "due" ? (task.deadline ?? null) : task.date;
  if (!day) return null;
  const base = schedule.field === "scheduled" ? instantAtTime(day, schedule.time ?? "00:00") : instantAt(day, 0);
  // The offset is elapsed minutes from the task's moment.
  return addMinutesToInstant(base, schedule.offsetMinutes);
}

function repeatOf(schedule: ReminderSchedule): RepeatRule | null {
  return schedule.kind === "local" ? schedule.repeat : null;
}

/** Instants of a repeating local schedule on days in [fromDay, toDay]. */
function repeatingInstants(schedule: Extract<ReminderSchedule, { kind: "local" }>, fromDay: string, toDay: string): string[] {
  return occurrencesOf(schedule.day, schedule.repeat, fromDay, toDay).map((day) => instantAtTime(day, schedule.time));
}

/** The first planned instant strictly after `nowMs`, or null (exhausted / nothing to plan). */
export function nextOccurrence(input: ScheduleInput, nowMs: number): string | null {
  const repeat = repeatOf(input.schedule);
  if (!repeat || input.schedule.kind !== "local") {
    const at = singleInstant(input);
    return at !== null && ms(at) > nowMs ? at : null;
  }
  const today = dayOfInstant(new Date(nowMs).toISOString());
  // Widen the window step by step: most rules answer within a month.
  for (const span of [40, 400, FAR_DAYS]) {
    const found = repeatingInstants(input.schedule, today, addDaysToDay(today, span)).find((instant) => ms(instant) > nowMs);
    if (found) return found;
  }
  return null;
}

/** The latest planned instant at or before `nowMs` (the one a missed reminder is about), or null. */
export function latestOccurrence(input: ScheduleInput, nowMs: number): string | null {
  const repeat = repeatOf(input.schedule);
  if (!repeat || input.schedule.kind !== "local") {
    const at = singleInstant(input);
    return at !== null && ms(at) <= nowMs ? at : null;
  }
  const today = dayOfInstant(new Date(nowMs).toISOString());
  const past = repeatingInstants(input.schedule, addDaysToDay(today, -CATCH_UP_DAYS), today).filter((instant) => ms(instant) <= nowMs);
  return past.length ? past[past.length - 1]! : null;
}

export interface ReminderForDue {
  id: string;
  title: string;
  body: string | null;
  urgent: boolean;
  taskId: string | null;
  state: "active" | "paused";
  schedule: ReminderSchedule;
  /** Epoch ms from which occurrences may fire. */
  armedAt: number;
}

export interface HabitForDue {
  habit: Habit;
  /** Epoch ms from which the habit's own reminder may fire. */
  armedAt: number;
}

export interface DueItem {
  kind: "reminder" | "habit";
  /** Reminder id or habit id. */
  id: string;
  title: string;
  body: string | null;
  urgent: boolean;
  taskId: string | null;
  /** The planned instant this item is about. */
  plannedAt: string;
  plannedMs: number;
  /** True when its planned time is well past (the app was closed or the tab asleep). */
  late: boolean;
}

/** An item more than this late is shown as a missed reminder rather than a live one. */
export const LATE_AFTER_MINUTES = 5;

export interface DueInput {
  reminders: readonly ReminderForDue[];
  /** Tasks by id (only linked ones are needed). A missing task disables a task reminder. */
  tasks: ReadonlyMap<string, ReminderTask>;
  habits: readonly HabitForDue[];
  /** Latest acknowledged planned instant (epoch ms) per reminder / habit id. */
  acked: ReadonlyMap<string, number>;
}

/**
 * Reminders (and habit reminders) whose planned instant has passed and has not been shown yet.
 * Pure: `now` is passed in. A repeating reminder yields at most one item (its latest occurrence); paused
 * reminders, done tasks and instants before the reminder was armed yield nothing.
 */
export function dueReminders(now: string, input: DueInput): DueItem[] {
  const nowMs = ms(now);
  const out: DueItem[] = [];
  const push = (item: Omit<DueItem, "late" | "plannedMs">, plannedMs: number) =>
    out.push({ ...item, plannedMs, late: nowMs - plannedMs > LATE_AFTER_MINUTES * 60_000 });

  for (const reminder of input.reminders) {
    if (reminder.state !== "active") continue;
    const task = reminder.taskId ? (input.tasks.get(reminder.taskId) ?? null) : null;
    const plannedAt = latestOccurrence({ schedule: reminder.schedule, task }, nowMs);
    if (plannedAt === null) continue;
    const plannedMs = ms(plannedAt);
    if (plannedMs <= Math.max(reminder.armedAt, input.acked.get(reminder.id) ?? 0)) continue;
    push({ kind: "reminder", id: reminder.id, title: reminder.title, body: reminder.body, urgent: reminder.urgent, taskId: reminder.taskId, plannedAt }, plannedMs);
  }

  const today = dayOfInstant(now);
  for (const { habit, armedAt } of input.habits) {
    const reminder = habit.reminder;
    if (!reminder || habit.archived) continue;
    if ((habit.startDay && today < habit.startDay) || habit.restWeekdays.includes(weekdayOfDay(today))) continue;
    if (habit.restDays?.includes(today) || habit.skippedDays?.includes(today)) continue;
    if (reminder.ifNotDone && habit.doneDays.includes(today)) continue;
    const plannedAt = instantAtTime(today, reminder.time);
    const plannedMs = ms(plannedAt);
    if (plannedMs > nowMs || plannedMs <= Math.max(armedAt, input.acked.get(habit.id) ?? 0)) continue;
    push({ kind: "habit", id: habit.id, title: habit.title, body: null, urgent: false, taskId: null, plannedAt }, plannedMs);
  }
  return out.sort((a, b) => a.plannedMs - b.plannedMs);
}
