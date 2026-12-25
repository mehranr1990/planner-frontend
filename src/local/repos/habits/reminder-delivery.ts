import type { Table } from "dexie";
import { writeAtomic, type LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import type { TaskRow } from "../shared/task-rows";
import { dueReminders, type DueItem, type ReminderTask } from "./reminder-schedule";
import { firesTable, habitsTable, remindersTable } from "./rows";

/*
 * In-app delivery: reads definitions (read-only on tasks), computes what is due with the pure `dueReminders`, and
 * records "shown" marks. The marks are DEVICE-LOCAL bookkeeping (own table, no outbox): a second device shows its own.
 * This only runs while the app is open; see LIMITATIONS.md.
 */
export interface ReminderDelivery {
  /** Everything due at `now` (default: the context clock) that has not been shown yet. */
  check(now?: string): Promise<DueItem[]>;
  /** Marks items as shown, atomically. Unknown / repeated items are harmless. */
  acknowledge(items: readonly Pick<DueItem, "kind" | "id" | "plannedMs">[]): Promise<void>;
}

export function createReminderDelivery(db: LocalDb, ctx: LocalRepoContext): ReminderDelivery {
  const tasks = (): Table<TaskRow, string> => db.table("tasks");

  return {
    async check(now = ctx.now()) {
      const [reminders, habits, fires] = await Promise.all([
        remindersTable(db).toArray(),
        habitsTable(db).toArray(),
        firesTable(db).toArray(),
      ]);
      const acked = new Map<string, number>();
      for (const fire of fires) acked.set(fire.entityId, Math.max(acked.get(fire.entityId) ?? 0, fire.plannedMs));
      const taskIds = [...new Set(reminders.flatMap((row) => (row.taskId ? [row.taskId] : [])))];
      const taskMap = new Map<string, ReminderTask>();
      for (const row of await tasks().bulkGet(taskIds)) {
        if (row) taskMap.set(row.id, { date: row.date, time: row.time, deadline: row.deadline, status: row.status });
      }
      return dueReminders(now, {
        reminders: reminders.map((row) => ({ id: row.id, title: row.title, body: row.body, urgent: row.urgent, taskId: row.taskId, state: row.state, schedule: row.schedule, armedAt: row.armedAt })),
        tasks: taskMap,
        habits: habits.filter((row) => !row.archived).map((row) => ({ habit: row, armedAt: row.reminderArmedAt })),
        acked,
      });
    },
    async acknowledge(items) {
      if (items.length === 0) return;
      const shownAt = ctx.clock();
      await writeAtomic(db, [firesTable(db)], async () => {
        await firesTable(db).bulkPut(
          items.map((item) => ({ id: `${item.kind}:${item.id}:${item.plannedMs}`, kind: item.kind, entityId: item.id, plannedMs: item.plannedMs, shownAt })),
        );
      });
    },
  };
}
