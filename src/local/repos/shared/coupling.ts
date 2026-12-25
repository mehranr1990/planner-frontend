import type { TimeBlock } from "@/data/domain";
import type { EmitOp, LocalDb } from "../../db";
import type { TaskRow } from "./task-rows";
import type { TaskSnapshot } from "@/data/repositories";

/*
 * FROZEN (P14 coordinator). How the Tasks repository (lane A) reaches rows owned by other lanes INSIDE its own
 * transaction: timeline blocks that follow a task (lane B) and goal links (lane C). Lane A calls the composed
 * coupling; lanes B and C implement their part. A part that is absent is simply not called (the slot is refused
 * by the repository that owns it, never mocked).
 */
export interface TaskChange {
  /** null = the task was just created or restored. */
  before: TaskRow | null;
  /** null = the task was deleted. */
  after: TaskRow | null;
}

export interface TaskCouplingPart {
  /** Dexie table names this part reads or writes during a task commit; they join the transaction. */
  tableNames: readonly string[];
  /** Planning time (outside the transaction): blocks of tasks about to be deleted, for TaskSnapshot.blocks. */
  blocksOfTasks?(db: LocalDb, taskIds: readonly string[]): Promise<TimeBlock[]>;
  /**
   * Inside the transaction, before the task rows are written: resolves a goal link. null = no such goal
   * (the Tasks repository throws RepositoryError "not-found"). The title is copied to Task.goalTitle.
   */
  resolveGoal?(db: LocalDb, goalId: string): Promise<{ title: string } | null>;
  /**
   * Inside the same transaction, after task rows were written/deleted: moves, resizes, completes or removes the
   * blocks of the changed tasks (create/delete ops via `emit`), puts blocks back for `snapshot` on restore.
   * Throwing rolls back the task write too.
   */
  afterTaskWrite?(args: { db: LocalDb; changes: readonly TaskChange[]; now: number; emit: EmitOp; snapshot?: TaskSnapshot }): Promise<void>;
}

export function composeTaskCoupling(...parts: (TaskCouplingPart | undefined)[]): TaskCouplingPart {
  const active = parts.filter((part): part is TaskCouplingPart => part !== undefined);
  return {
    tableNames: [...new Set(active.flatMap((part) => part.tableNames))],
    async blocksOfTasks(db, ids) {
      const out: TimeBlock[] = [];
      for (const part of active) if (part.blocksOfTasks) out.push(...(await part.blocksOfTasks(db, ids)));
      return out;
    },
    async resolveGoal(db, goalId) {
      for (const part of active) {
        if (!part.resolveGoal) continue;
        const found = await part.resolveGoal(db, goalId);
        if (found) return found;
      }
      return null;
    },
    async afterTaskWrite(args) {
      for (const part of active) await part.afterTaskWrite?.(args);
    },
  };
}
