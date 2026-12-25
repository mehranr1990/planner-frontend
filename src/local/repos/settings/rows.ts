import type { Table } from "dexie";
import type { LocalDb } from "../../db";

/*
 * Device-local notification state (migration v10; NOT outboxed: there is no account or server to deliver to).
 * `settingsNotifications` is an overlay over the reminder fires (habitReminderFires): the fire row says "this was shown",
 * the overlay says what the person did with it. A test notification (and a notification suppressed by the in-app
 * preferences) has no fire of its own, so its overlay row carries the content.
 */
export const NOTIFICATION_PREFS_KEY = "prefs";

export interface NotificationPrefsRow {
  key: typeof NOTIFICATION_PREFS_KEY;
  rev: number;
  updatedAt: number;
  inApp: boolean;
  quietStart: string | null;
  quietEnd: string | null;
}

export interface NotificationStateRow {
  /** A fire id (`${kind}:${entityId}:${plannedMs}`) or a generated id for a test notification. */
  id: string;
  rev: number;
  updatedAt: number;
  readAt: number | null;
  dismissed: boolean;
  /** Epoch ms until which the notification is hidden; it comes back unread afterwards. */
  snoozedUntil: number | null;
  source: "fire" | "test" | "suppressed";
  /** Content, only for `test` rows. */
  title?: string;
  body?: string | null;
  scheduledAtMs?: number;
}

export const prefsTable = (db: LocalDb): Table<NotificationPrefsRow, string> => db.table("settingsNotificationPrefs");
export const notificationStateTable = (db: LocalDb): Table<NotificationStateRow, string> => db.table("settingsNotifications");
