import type { Transaction } from "dexie";
import { hideSplitEdits } from "../../repos/plan/series-exceptions";
import type { BlockRow } from "../../repos/plan/rows";
import type { Migration } from "../schema";

// P18 rest: `habits.pastTargets` (an unindexed field), the measure days were logged in before a change of type or unit.
// Also repairs occurrence edits left past an earlier "this and following" split (also run on restore of older backups).
export const v17: Migration = {
  version: 17,
  stores: {},
  async upgrade(tx: Transaction) {
    const table = tx.table("planBlocks");
    const changed = hideSplitEdits((await table.toArray()) as BlockRow[]);
    if (changed.length) await table.bulkPut(changed);
  },
};
