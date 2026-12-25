import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { createLocalNotificationCenterRepository } from "./center-repo";
import { createLocalNotificationsRepository } from "./notifications-repo";

export { createLocalNotificationsRepository, toPreferences } from "./notifications-repo";
export { createLocalNotificationCenterRepository } from "./center-repo";
export { createTestNotification, isQuietNow, shouldDeliverInApp, splitDueByPreferences, suppressDue } from "./notifications-gate";
export type { SplitDue } from "./notifications-gate";
export { settingsMessages } from "./messages";
export type { SettingsLocale } from "./messages";

/** Settings lane slots (round 2): the Personal notification inbox + preferences and the central center over it. */
export const SETTINGS_SLOTS = ["notifications", "notificationCenter"] as const;
export type SettingsSlots = Pick<Repositories, (typeof SETTINGS_SLOTS)[number]>;

export function createSettingsSlots(db: LocalDb, ctx: LocalRepoContext): SettingsSlots {
  const notifications = createLocalNotificationsRepository(db, ctx);
  return { notifications, notificationCenter: createLocalNotificationCenterRepository(notifications) };
}
