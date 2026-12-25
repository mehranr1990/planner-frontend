import type { Migration } from "../schema";

// Lane A (Tasks), follow-up: task recurrence series and label entities. Additive only; every name is prefixed `task`.
// Task activity, notes, checklist, labels (names) and goal links still live inside the `tasks` row (v1); the label
// entity rows below are the source of the `labelDetails` copied onto tasks.
export const v3: Migration = {
  version: 3,
  stores: {
    // One row per recurrence series (rule + per-occurrence exceptions). `taskId` is the master task.
    taskRecurrences: "id, taskId, updatedAt",
    // Label entities (id, name, color, archivedAt).
    taskLabels: "id, updatedAt",
    // Deleted labels (separate from `tombstones`, whose frozen row type is task-only).
    taskLabelTombstones: "id",
  },
};
