import type { Migration } from "../schema";

// P18 rest · `habits.pastTargets` (an unindexed field): the measure days were logged in before a change of type or unit.
export const v17: Migration = { version: 17, stores: {} };
