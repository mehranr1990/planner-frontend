import type { TimeBlock } from "@/data/domain";
import { parseClockTime } from "@/lib/dates/clock-time";
import type { LocalRepoContext } from "../shared/context";
import type { TaskChange, TaskCouplingPart } from "../shared/coupling";
import type { TaskRow } from "../shared/task-rows";
import { blocksOfTask, insertBlock, placed, removeBlock, updateBlock } from "./block-store";
import { blocksTable, resolveSpan, toBlock, wallMinutes } from "./rows";
import type { EmitOp, LocalDb } from "../../db";

/*
 * Block follow for the Tasks repository (the local twin of mock `applyPatch` / `setDone` / `remove` / `restore`
 * and api-task-block-follow). It runs INSIDE the task transaction (lane A calls afterTaskWrite after the task rows
 * are written), so a rejected block rolls the task write back too. It writes only blocks; it never touches tasks.
 *
 * Rules (mock parity):
 * - only a task that already has a block is followed; a time on a task without a block stays task-only;
 * - when the task's day, time or length changed: no date or no time removes its blocks; otherwise they move to
 *   date+time, with the task's length (or their own when the task has none); the title and scope always follow;
 * - a status change sets block.done; deleting the task removes its blocks (tombstone + delete op);
 * - a restore puts back the snapshot's blocks for the restored tasks (rev continues from the tombstone).
 * Difference from the API adapter: a length that would run past midnight rejects the whole task write
 * ("invalid", like the mock) instead of cutting the block at midnight.
 */

async function follow(db: LocalDb, change: TaskChange & { before: TaskRow; after: TaskRow }, now: number, emit: EmitOp): Promise<void> {
  const { before, after } = change;
  // Every block the task owns follows (a calendar time block can link a task that already has a block).
  const blocks = await blocksOfTask(db, after.id);
  if (blocks.length === 0) return;
  // Like online (api-task-block-follow.ts): the block moves or goes only when the task's day, time or length changed.
  // A block linked to a task with no time (Calendar record editor) must survive an unrelated edit such as a rename.
  const scheduleChanged = before.date !== after.date || before.time !== after.time || before.durationMinutes !== after.durationMinutes;
  for (const block of blocks) {
    if (!scheduleChanged) {
      const next: TimeBlock = { ...toBlock(block), title: after.title, scope: after.scope };
      if (before.status !== after.status) next.done = after.status === "done";
      await updateBlock(db, block, next, now, emit);
    } else if (after.date === null || after.time === null || parseClockTime(after.time) === null) {
      await removeBlock(db, block, now, emit);
    } else {
      const span = resolveSpan(after.date, after.time, after.durationMinutes ?? undefined, wallMinutes(block));
      const next: TimeBlock = { ...placed(toBlock(block), after.date, span), title: after.title, scope: after.scope };
      if (before.status !== after.status) next.done = after.status === "done";
      await updateBlock(db, block, next, now, emit);
    }
  }
}

export function createBlocksCoupling(_ctx: LocalRepoContext): TaskCouplingPart {
  return {
    tableNames: ["planBlocks", "planTombstones"],

    async blocksOfTasks(db, taskIds) {
      const out: TimeBlock[] = [];
      for (const id of taskIds) out.push(...(await blocksOfTask(db, id)).map(toBlock));
      return out;
    },

    async afterTaskWrite({ db, changes, now, emit, snapshot }) {
      for (const change of changes) {
        const { before, after } = change;
        if (before && after) {
          await follow(db, { before, after }, now, emit);
        } else if (before && !after) {
          for (const row of await blocksOfTask(db, before.id)) await removeBlock(db, row, now, emit);
        } else if (!before && after && snapshot) {
          // A restore: the task's blocks come back as they were (skipping any that exist again).
          for (const block of snapshot.blocks) {
            if (block.taskId !== after.id) continue;
            if (await blocksTable(db).get(block.id)) continue;
            await insertBlock(db, block, now, emit);
          }
        }
      }
    },
  };
}
