import type { Migration } from "../schema";

// P15 habits / routines / reminders. Additive only; booleans are mirrored as 0/1 where an index is needed.
export const v7: Migration = {
  version: 7,
  stores: {
    habits: "id, updatedAt, rank",
    habitRoutines: "id, updatedAt",
    habitRoutineDays: "id, routineId, date",
    habitReminders: "id, updatedAt, taskId, nextAt",
    // Device-local "this reminder was shown" marks (not synced, no outbox).
    habitReminderFires: "id, entityId",
    // Round 2: one row per recorded change of a habit day (entry revision history). Device-local, not outboxed:
    // the habit's own outbox op carries the change.
    habitEntryRevisions: "id, habitId, [habitId+localDate]",
  },
};
