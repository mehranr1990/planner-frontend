import type { Migration } from "../schema";

// P14 lane C (capture): Inbox items, one Brain Dump page per day, Goals (milestones live inside the goal row).
export const v5: Migration = {
  version: 5,
  stores: {
    captureInbox: "id, state, seq, updatedAt",
    captureBrainDump: "day, updatedAt",
    captureGoals: "id, lifecycle, order, updatedAt",
    // Round 2: reviews / progress snapshots / target-text history of a goal, and the Life areas panel.
    captureGoalLog: "id, goalId, kind, createdAt",
    captureLifeAreas: "id, status, position, updatedAt",
  },
};
