import type { Migration } from "../schema";

// Lane A (Tasks), follow-up: task recurrence series, occurrence mapping and label entities. Additive only; every name is prefixed `task`.
// Task activity, notes, checklist, labels (names) and goal links still live inside the `tasks` row (v1); the label
// entity rows below are the source of the `labelDetails` copied onto tasks.
export const v3: Migration = {
  version: 3,
  stores: {
    // One row per recurrence series (rule + legacy round-2 `exceptions`). `taskId` is the master task.
    taskRecurrences: "id, taskId, updatedAt",
    // Round 3: one row per occurrence, primary key `${seriesId}@${localDate}` (the idempotency key: a second writer
    // finds the row instead of creating a second task). `taskId` is the occurrence task (null = DST gap).
    taskRecurrenceOccurrences: "id, seriesId, taskId, localDate, updatedAt",
    // Label entities (id, name, color, archivedAt).
    taskLabels: "id, updatedAt",
    // Deleted labels (separate from `tombstones`, whose frozen row type is task-only).
    taskLabelTombstones: "id",
  },
};
