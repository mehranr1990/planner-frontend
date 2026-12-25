import type { Migration } from "../schema";

// Lane B (plan / blocks / availability). Additive only; every name is prefixed `plan`.
// Day overlap is NOT indexed: the planner time zone can change, so it is computed at read time.
export const v4: Migration = {
  version: 4,
  stores: {
    // Timeline/calendar blocks (task, event, routine, break; timed and all-day).
    planBlocks: "id, taskId, updatedAt",
    // Deleted blocks (separate from `tombstones`, whose frozen row type is task-only): a restore continues the rev.
    planTombstones: "id",
    // One row per day: the ordered (manual rank) day priorities.
    planPriorities: "day",
    // Singleton row (key "workingHours"): the availability configuration.
    planWorkingHours: "key",
    // One row per planned day (ordered task selections, revisions) and one per created week plan.
    // Capacity is derived from working hours + blocks, so it has no table.
    planDays: "date",
    planWeeks: "weekStartDate",
  },
};
