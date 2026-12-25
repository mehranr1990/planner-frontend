import type { Migration } from "../schema";

// P15 Focus and time. Additive; only focus*/timeEntry* tables (documented in src/local/repos/focus/INTERFACE.md).
export const v9: Migration = {
  version: 9,
  stores: {
    // The one running/paused/ready session of this profile (key "active").
    focusSession: "key",
    // Finished cycles not yet recorded as time entries (the unsent queue; opId = stable operation identity).
    focusPending: "opId, day, endAt",
    // Per planner day: the Pomodoro position and count-only sessions (no actual times).
    focusDay: "day",
    // Recorded work spans. &opId makes recording idempotent; *days lists the planner days the span touches.
    timeEntry: "id, &opId, endAt, taskId, *days",
    // Import / adoption audit (scoped-key import markers, adopted legacy cycles).
    focusMeta: "key",
  },
};
