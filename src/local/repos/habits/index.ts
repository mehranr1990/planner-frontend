import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { createLocalHabitsRepository } from "./habits-repo";
import { createLocalRemindersRepository } from "./reminders-repo";
import { createLocalRoutinesRepository } from "./routines-repo";

/** P15 Habits, routines, reminders. */
export const HABITS_SLOTS = ["habits", "routines", "reminders"] as const;
export type HabitsSlots = Pick<Repositories, (typeof HABITS_SLOTS)[number]>;

export function createHabitsSlots(db: LocalDb, ctx: LocalRepoContext): HabitsSlots {
  return {
    habits: createLocalHabitsRepository(db, ctx),
    routines: createLocalRoutinesRepository(db, ctx),
    reminders: createLocalRemindersRepository(db, ctx),
  };
}

// In-app reminder delivery (not a repository slot): the coordinator mounts `useDueReminders` / `HabitsReminderWatcher`.
export { createReminderInTx } from "./reminders-repo";
export { createReminderDelivery } from "./reminder-delivery";
export type { ReminderDelivery } from "./reminder-delivery";
export { dueReminders, nextOccurrence, latestOccurrence } from "./reminder-schedule";
export type { DueItem } from "./reminder-schedule";
export { useDueReminders, REMINDER_CHECK_MS } from "./use-due-reminders";
