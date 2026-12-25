import type { Task, TimeBlock } from "@/data/domain";
import { RepositoryError, type BlocksRepository, type ScheduleSnapshot } from "@/data/repositories";
import { formatClockTime, parseDay } from "@/lib/dates/clock-time";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { putTaskUpdate, tasksTable, toTask, type TaskRow } from "../shared/task-rows";
import { expandSeries } from "./calendar-expansion";
import { blocksOfTask, insertBlock, placed, removeBlock, taskBlockOf, updateBlock } from "./block-store";
import { blockTombstones, blocksTable, byStart, overlapsDay, resolveSpan, toBlock, transact, wallMinutes, type BlockRow, type Span } from "./rows";

/*
 * The local blocks repository. Semantics mirror the mock (src/data/mock/mock-repositories.ts) and the API
 * adapter where the mock is silent. Every write is ONE writeAtomic over blocks, block tombstones and tasks:
 * the block row, the task row (via putTaskUpdate) and one outbox op per changed entity commit together.
 * Stored state is read inside that transaction, so there is nothing to replan against.
 */

/** A block's length when neither the caller nor its task says. */
const DEFAULT_BLOCK_MINUTES = 30;

export function planWriteTables(db: LocalDb) {
  return [blocksTable(db), blockTombstones(db), tasksTable(db)];
}

function checkDay(day: string): void {
  if (parseDay(day) === null) throw new RepositoryError("invalid", `Not a day: "${day}"`);
}

/** Moves the task's day/time/length to a span (only writes when something differs). */
async function syncTask(db: LocalDb, task: TaskRow, day: string, span: Span, now: number, emit: EmitOp): Promise<void> {
  const time = formatClockTime(span.startMinutes);
  if (task.date === day && task.time === time && task.durationMinutes === span.durationMinutes) return;
  const next: Task = { ...toTask(task), date: day, time, durationMinutes: span.durationMinutes };
  await putTaskUpdate(db, task, next, now, emit);
}

export function createLocalBlocksRepository(db: LocalDb, ctx: LocalRepoContext): BlocksRepository {
  async function readDay(day: string, includeAllDay: boolean): Promise<TimeBlock[]> {
    const rows = await blocksTable(db).toArray();
    const blocks: TimeBlock[] = [];
    for (const row of rows) {
      // A canceled event is not shown; a series master is only its definition: its occurrences are expanded.
      if (row.calendar?.status === "CANCELED") continue;
      if (row.calendar?.recurrence) blocks.push(...expandSeries(row, day));
      else blocks.push(toBlock(row));
    }
    return blocks.filter((block) => (includeAllDay || !block.allDay) && overlapsDay(block, day)).sort(byStart);
  }

  async function blockOrThrow(id: string): Promise<BlockRow> {
    const row = await blocksTable(db).get(id);
    if (!row) throw new RepositoryError("not-found", `No block "${id}"`);
    return row;
  }

  return {
    listForDay: (day) => readDay(day, false),
    listCalendarForDay: (day) => readDay(day, true),

    async schedule(taskId, placement) {
      checkDay(placement.day);
      return transact(db, planWriteTables(db), async (emit) => {
        const task = await tasksTable(db).get(taskId);
        if (!task) throw new RepositoryError("not-found", `No task "${taskId}"`);
        const existing = await taskBlockOf(db, taskId);
        const span = resolveSpan(
          placement.day,
          placement.start,
          placement.durationMinutes,
          existing ? wallMinutes(existing) : (task.durationMinutes ?? DEFAULT_BLOCK_MINUTES),
        );
        const now = ctx.clock();
        let row: BlockRow;
        if (existing) {
          row = await updateBlock(db, existing, placed(toBlock(existing), placement.day, span), now, emit);
        } else {
          const fresh: TimeBlock = { id: ctx.newId(), title: task.title, start: "", end: "", scope: task.scope, kind: "task", taskId };
          if (task.status === "done") fresh.done = true;
          row = await insertBlock(db, placed(fresh, placement.day, span), now, emit);
        }
        await syncTask(db, task, placement.day, span, now, emit);
        return toBlock(row);
      });
    },

    async move(blockId, placement) {
      checkDay(placement.day);
      // An expanded occurrence has a virtual id (seriesId/recurrenceKey): only the series editor changes it.
      if (blockId.includes("/")) throw new RepositoryError("unsupported", "Recurring event occurrences need the series editor");
      return transact(db, planWriteTables(db), async (emit) => {
        const block = await blockOrThrow(blockId);
        // Like the API: one occurrence of a recurring event needs the series flow.
        if (block.recurrenceKey) throw new RepositoryError("unsupported", "Recurring event occurrences need the series editor");
        const span = resolveSpan(placement.day, placement.start, placement.durationMinutes, wallMinutes(block));
        const now = ctx.clock();
        const row = await updateBlock(db, block, placed(toBlock(block), placement.day, span), now, emit);
        const task = block.kind === "task" && block.taskId ? await tasksTable(db).get(block.taskId) : undefined;
        if (task) await syncTask(db, task, placement.day, span, now, emit);
        return toBlock(row);
      });
    },

    async unschedule(blockId) {
      await transact(db, planWriteTables(db), async (emit) => {
        const block = await blockOrThrow(blockId);
        if (block.kind !== "task") throw new RepositoryError("forbidden", "Only a task block can go back to Unscheduled");
        const now = ctx.clock();
        await removeBlock(db, block, now, emit);
        const task = block.taskId ? await tasksTable(db).get(block.taskId) : undefined;
        if (task && task.time !== null) await putTaskUpdate(db, task, { ...toTask(task), time: null }, now, emit);
      });
    },

    async snapshot({ taskIds = [], blockIds = [] }) {
      // One read transaction: tasks and blocks come from the same moment.
      return db.transaction("r", [blocksTable(db), tasksTable(db)], async () => {
        const taskSet = new Set(taskIds);
        const named = new Set(blockIds);
        const tasks: ScheduleSnapshot["tasks"] = [];
        for (const task of (await tasksTable(db).bulkGet([...taskSet])).filter((row): row is TaskRow => row !== undefined)) {
          tasks.push({ id: task.id, date: task.date, time: task.time, durationMinutes: task.durationMinutes });
        }
        const found = new Map<string, BlockRow>();
        for (const row of await blocksTable(db).bulkGet([...named])) if (row) found.set(row.id, row);
        for (const id of taskSet) for (const row of await blocksOfTask(db, id)) found.set(row.id, row);
        return { tasks, blocks: [...found.values()].map(toBlock), blockIds: [...named] } satisfies ScheduleSnapshot;
      });
    },

    async restore(snapshot) {
      await transact(db, planWriteTables(db), async (emit) => {
        const now = ctx.clock();
        const restored = new Set<string>();
        for (const saved of snapshot.tasks) {
          const task = await tasksTable(db).get(saved.id);
          if (!task) continue;
          restored.add(task.id);
          if (task.date === saved.date && task.time === saved.time && task.durationMinutes === saved.durationMinutes) continue;
          await putTaskUpdate(db, task, { ...toTask(task), date: saved.date, time: saved.time, durationMinutes: saved.durationMinutes }, now, emit);
        }
        // The blocks that must end up exactly as the snapshot says: those of restored tasks and the named ones.
        const covered = new Map<string, BlockRow>();
        for (const row of await blocksTable(db).bulkGet(snapshot.blockIds)) if (row) covered.set(row.id, row);
        for (const id of restored) for (const row of await blocksOfTask(db, id)) covered.set(row.id, row);
        const wanted = new Map<string, TimeBlock>();
        for (const block of snapshot.blocks) {
          // A block of a task deleted since stays gone.
          if (block.taskId && block.kind === "task" && !(await tasksTable(db).get(block.taskId))) continue;
          wanted.set(block.id, block);
        }
        for (const row of covered.values()) if (!wanted.has(row.id)) await removeBlock(db, row, now, emit);
        for (const block of wanted.values()) {
          const current = covered.get(block.id) ?? (await blocksTable(db).get(block.id));
          if (current) await updateBlock(db, current, block, now, emit);
          else await insertBlock(db, block, now, emit);
        }
      });
    },

    async setDone(blockId, done) {
      // A virtual occurrence is not a stored block; online an event cannot be marked done (api-blocks-repository.ts setDone).
      if (blockId.includes("/")) throw new RepositoryError("unsupported", "Events cannot be marked done");
      return transact(db, planWriteTables(db), async (emit) => {
        const block = await blockOrThrow(blockId);
        const now = ctx.clock();
        const row = await updateBlock(db, block, { ...toBlock(block), done }, now, emit);
        const task = block.taskId ? await tasksTable(db).get(block.taskId) : undefined;
        if (task && (task.status === "done") !== done) {
          const next: Task = { ...toTask(task), status: done ? "done" : "open" };
          if (done) next.completedAt = ctx.now();
          else delete next.completedAt;
          await putTaskUpdate(db, task, next, now, emit);
        }
        return toBlock(row);
      });
    },
  };
}
