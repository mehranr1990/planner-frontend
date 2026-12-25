import type { Migration } from "../schema";

// P15 final lane (insights / weekly review / search / settings). Additive; only `review*` tables.
//  reviewWeekly: one row per week (primary key = the week's first day "YYYY-MM-DD"), { id, rev, updatedAt, review }.
// Insights, Personal search and Settings store nothing of their own: they read other lanes' tables read-only.
export const v10: Migration = {
  version: 10,
  stores: {
    reviewWeekly: "id, updatedAt",
    // Settings (round 2). Both are DEVICE-LOCAL (no outbox): notification preferences are this device's in-app
    // delivery switches; `settingsNotifications` is the inbox overlay (read / dismissed / snoozed state per reminder
    // fire, plus the content of a test notification). One singleton preferences row, key "prefs".
    settingsNotificationPrefs: "key",
    settingsNotifications: "id, updatedAt",
  },
};
