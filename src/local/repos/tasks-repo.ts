import type { Table } from "dexie";
import { getPlannerNow, getPlannerToday } from "@/data/clock";
import type { Area, Task } from "@/data/domain";
import {
  RepositoryError,
  type NewTaskInput,
  type TaskPatch,
  type TaskSnapshot,
  type TasksRepository,
  type UnscheduledQuery,
} from "@/data/repositories";
import { countTasks, filterTasks, priorityRank, sortTasks } from "@/data/task-query";
import { dayToLocalDate, localDateToDay, MINUTES_PER_DAY, parseClockTime, parseDay } from "@/lib/dates/clock-time";
import { getWeekDates, IRAN_WEEK } from "@/lib/dates/week";
import { writeAtomic, type LocalDb, type OutboxOp } from "../db";
import { LocalUnavailableError } from "./errors";
import type { TaskChange, TaskCouplingPart } from "./shared/coupling";
import { newlyDoneSubtasks, pushActivity } from "./tasks/activity";
import { isHiddenRecurrenceMaster } from "./tasks/recurrence-markers";
import { overlapsDay, type BlockRow } from "./plan/rows";
import { toTask, type TaskRow, type TombstoneRow } from "./shared/task-rows";

/*
 * The local Tasks repository: Dexie rows, one outbox op per changed task, every
 * write inside writeAtomic (rows, tombstones and outbox rows commit or roll back
 * together). Semantics mirror the mock repository (src/data/mock). Differences:
 * timeline blocks and goals belong to other lanes and are reached only through
 * options.coupling (inside the task transaction; without a goals part, linking a
 * goal refuses), activity lines are also written for schedule/priority/subtask/
 * completion changes (like the live API), and ids are random UUIDs.
 */

export type { TaskRow, TombstoneRow };

export interface LocalTasksOptions {
  /** Planner today ("YYYY-MM-DD"). Default: src/data/clock.ts. */
  today?: () => string;
  /** Planner now (ISO instant). Default: src/data/clock.ts. */
  now?: () => string;
  /** Epoch ms for updatedAt / deletedAt. Default Date.now. */
  clock?: () => number;
  newId?: () => string;
  /** Block-follow and goal-link parts (composed by create.ts); absent = tasks alone (goal links then refuse). */
  coupling?: TaskCouplingPart;
  /** Test seam: runs between planning and the commit transaction (to interleave a second connection). */
  beforeCommit?: () => Promise<void>;
}

const MAX_ATTEMPTS = 4;

function compareNullable(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

function compareTasks(a: Task, b: Task): number {
  return compareNullable(a.date, b.date) || compareNullable(a.time, b.time) || priorityRank(a) - priorityRank(b);
}

function compareUnscheduled(a: Task, b: Task): number {
  return (
    priorityRank(a) - priorityRank(b) ||
    compareNullable(a.deadline ?? null, b.deadline ?? null) ||
    a.title.localeCompare(b.title, "en")
  );
}

function instantMs(instant: string | undefined): number {
  return instant ? Date.parse(instant) : 0;
}

/** Stable base order (creation, then id) so ties never depend on IndexedDB key order. */
function byCreation(a: TaskRow, b: TaskRow): number {
  return instantMs(a.createdAt) - instantMs(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function validateFields(fields: Pick<NewTaskInput, "date" | "time" | "durationMinutes" | "deadline"> & { title?: string }): void {
  if (fields.title !== undefined && fields.title.trim() === "") throw new RepositoryError("invalid", "A task needs a title");
  for (const day of [fields.date, fields.deadline]) {
    if (day && !parseDay(day)) throw new RepositoryError("invalid", `Not a day: "${day}"`);
  }
  if (fields.time) {
    const minutes = parseClockTime(fields.time);
    if (minutes === null || minutes >= MINUTES_PER_DAY) throw new RepositoryError("invalid", `Not a time: "${fields.time}"`);
  }
  const duration = fields.durationMinutes;
  if (duration !== undefined && duration !== null && (!Number.isFinite(duration) || duration <= 0)) {
    throw new RepositoryError("invalid", `Not a duration: ${duration}`);
  }
}

interface Plan<R> {
  /** Rows to write (already bumped). */
  puts: TaskRow[];
  /** Rows to delete, with their tombstones. */
  deletes: { id: string; tombstone: TombstoneRow }[];
  /** Tombstones to drop (restore). */
  clearTombstones: string[];
  /** Restored rows: their rev is taken from the tombstone INSIDE the transaction (history stays monotonic across tabs). */
  restoreIds?: Set<string>;
  ops: OutboxOp[];
  /** Task ids and the rev they had when planned (undefined = absent). */
  expect: Map<string, number | undefined>;
  /** Goal links resolved INSIDE the transaction (the goal row is read where it is written). */
  goalLinks?: { id: string; goalId: string }[];
  /** Passed to the coupling on restore so blocks come back with their tasks. */
  snapshot?: TaskSnapshot;
  result: R;
}

/** A plan whose result is read after the commit (the goal title is copied inside the transaction). */
function lazyResult<R, P>(plan: Plan<P>, read: () => R): Plan<R> {
  return { ...plan, get result() { return read(); } } as Plan<R>;
}

type GoalLinks = { id: string; goalId: string }[];

class StaleSnapshot extends Error {}

export function createLocalTasksRepository(db: LocalDb, options: LocalTasksOptions = {}): TasksRepository {
  const today = options.today ?? getPlannerToday;
  const nowInstant = options.now ?? getPlannerNow;
  const clock = options.clock ?? (() => Date.now());
  const newId = options.newId ?? (() => crypto.randomUUID());
  const tasksTable = (): Table<TaskRow, string> => db.table("tasks");
  const tombstones = (): Table<TombstoneRow, string> => db.table("tombstones");
  const coupling = options.coupling;

  async function allRows(): Promise<TaskRow[]> {
    return (await tasksTable().toArray()).sort(byCreation);
  }

  /** What the lists show: the hidden master of a recurring series is not a task the user works on (get() still returns it). */
  async function visibleRows(): Promise<TaskRow[]> {
    return (await allRows()).filter((row) => !isHiddenRecurrenceMaster(row));
  }

  /** Plans from a fresh read, then commits atomically; replans if a row changed in between. */
  async function commit<R>(plan: (rows: TaskRow[], byId: Map<string, TaskRow>) => Plan<R> | Promise<Plan<R>>): Promise<R> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const rows = await allRows();
      const before = new Map(rows.map((row) => [row.id, row]));
      const planned = await plan(rows, before);
      if (planned.puts.length === 0 && planned.deletes.length === 0 && planned.clearTombstones.length === 0) return planned.result;
      await options.beforeCommit?.();
      let stale = false;
      // writeAtomic classifies everything it catches; domain refusals must reach the caller as they are.
      let refusal: RepositoryError | LocalUnavailableError | undefined;
      try {
        await writeAtomic(
          db,
          [tasksTable(), tombstones(), ...(coupling?.tableNames ?? []).map((name) => db.table(name))],
          async (_tx, emit) => {
            try {
              for (const [id, rev] of planned.expect) {
                const current = await tasksTable().get(id);
                if (current?.rev !== rev) {
                  stale = true;
                  throw new StaleSnapshot();
                }
              }
              for (const link of planned.goalLinks ?? []) {
                const goal = await coupling?.resolveGoal?.(db, link.goalId);
                // No goal part (or no goal tables) = goals are not stored locally: refuse, never invent a title.
                if (!goal) {
                  if (!coupling?.tableNames.length) throw new LocalUnavailableError("goals");
                  throw new RepositoryError("not-found", `No goal "${link.goalId}"`);
                }
                const row = planned.puts.find((item) => item.id === link.id)!;
                row.goalId = link.goalId;
                row.goalTitle = goal.title;
                const op = planned.ops.find((item) => item.entityId === link.id)!;
                op.payload = toTask(row);
              }
              if (planned.restoreIds?.size) {
                // Read inside the same transaction that writes: a delete/restore from another connection cannot slip in between.
                for (const row of planned.puts) {
                  if (planned.restoreIds.has(row.id)) row.rev = ((await tombstones().get(row.id))?.rev ?? 0) + 1;
                }
              }
              if (planned.puts.length) await tasksTable().bulkPut(planned.puts);
              if (planned.deletes.length) {
                await tasksTable().bulkDelete(planned.deletes.map((item) => item.id));
                await tombstones().bulkPut(planned.deletes.map((item) => item.tombstone));
              }
              if (planned.clearTombstones.length) await tombstones().bulkDelete(planned.clearTombstones);
              if (coupling?.afterTaskWrite) {
                const changes: TaskChange[] = [
                  ...planned.puts.map((after) => ({ before: before.get(after.id) ?? null, after })),
                  ...planned.deletes.map((item) => ({ before: before.get(item.id) ?? null, after: null })),
                ];
                // Same transaction: a throw here rolls back the task write and the outbox rows too.
                await coupling.afterTaskWrite({ db, changes, now: clock(), emit, ...(planned.snapshot ? { snapshot: planned.snapshot } : {}) });
              }
            } catch (error) {
              if (error instanceof RepositoryError || error instanceof LocalUnavailableError) refusal = error;
              throw error;
            }
          },
          planned.ops,
        );
        return planned.result;
      } catch (error) {
        if (stale) continue;
        if (refusal) throw refusal;
        throw error;
      }
    }
    throw new RepositoryError("conflict", "The task list kept changing; try again");
  }

  function rowOrThrow(byId: Map<string, TaskRow>, id: string): TaskRow {
    const row = byId.get(id);
    if (!row) throw new RepositoryError("not-found", `No task "${id}"`);
    return row;
  }

  function uniqueRows(byId: Map<string, TaskRow>, ids: readonly string[]): TaskRow[] {
    const found = ids.map((id) => rowOrThrow(byId, id));
    if (new Set(ids).size !== ids.length) throw new RepositoryError("invalid", "A task can only be listed once");
    return found;
  }

  function knownAreas(rows: readonly TaskRow[]): Area[] {
    const byId = new Map<string, Area>();
    for (const row of rows) if (row.area && !byId.has(row.area.id)) byId.set(row.area.id, { id: row.area.id, name: row.area.name });
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
  }

  function resolveArea(rows: readonly TaskRow[], area: Area): Area {
    const known = knownAreas(rows).find((item) => item.id === area.id);
    return { id: area.id, name: known?.name ?? area.name };
  }

  /** Mutates `task` (a working copy). Throws RepositoryError before anything is written. */
  function applyPatch(rows: readonly TaskRow[], task: TaskRow, patch: TaskPatch, links: GoalLinks): void {
    validateFields(patch);
    const date = patch.date !== undefined ? patch.date : task.date;
    let time = patch.time !== undefined ? patch.time : task.time;
    if (date === null) {
      if (patch.time) throw new RepositoryError("invalid", "A time needs a date");
      time = null;
    }
    const durationMinutes = patch.durationMinutes !== undefined ? patch.durationMinutes : task.durationMinutes;
    const note = (entry: Parameters<typeof pushActivity>[1]): void => pushActivity(task, entry, nowInstant(), newId());
    if (time !== null && time !== task.time) note({ kind: "scheduled", time });
    if (patch.priority && patch.priority !== task.priority) note({ kind: "priority", priority: patch.priority });
    const metadata = (["energy", "context"] as const).filter((field) => patch[field] !== undefined && patch[field] !== task[field]);
    if (metadata.length > 0) note({ kind: "metadata", fields: metadata });
    if (patch.title !== undefined) task.title = patch.title.trim();
    task.date = date;
    task.time = time;
    task.durationMinutes = durationMinutes;
    if (patch.priority !== undefined) task.priority = patch.priority;
    if (patch.energy !== undefined) task.energy = patch.energy;
    if (patch.context !== undefined) task.context = patch.context;
    if (patch.scope !== undefined) task.scope = patch.scope;
    if (patch.recurring !== undefined) task.recurring = patch.recurring;
    if (patch.category !== undefined) {
      if (task.scope !== "personal") throw new RepositoryError("invalid", "Only Personal tasks have a category");
      task.category = patch.category;
    }
    if (patch.area !== undefined) {
      if (patch.area) task.area = resolveArea(rows, patch.area);
      else delete task.area;
    }
    if (patch.project !== undefined) {
      if (patch.project) task.project = patch.project;
      else delete task.project;
    }
    if (patch.deadline !== undefined) {
      if (patch.deadline) task.deadline = patch.deadline;
      else delete task.deadline;
    }
    if (patch.labels !== undefined) {
      if (patch.labels.length > 0) task.labels = [...patch.labels];
      else delete task.labels;
    }
    if (patch.goalId !== undefined) {
      if (patch.goalId) {
        if (!coupling?.resolveGoal) throw new LocalUnavailableError("goals");
        // Resolved in the commit transaction; the title is copied there.
        links.push({ id: task.id, goalId: patch.goalId });
      } else {
        delete task.goalId;
        delete task.goalTitle;
      }
    }
    if (patch.description !== undefined) {
      const text = patch.description.trim();
      if (text) task.description = text;
      else delete task.description;
    }
    if (patch.checklist !== undefined) {
      const items = patch.checklist.map((item) => {
        if (item.title.trim() === "") throw new RepositoryError("invalid", "A subtask needs a title");
        return { id: item.id ?? newId(), title: item.title.trim(), done: item.done };
      });
      for (const title of newlyDoneSubtasks(task.checklist, items)) note({ kind: "subtaskDone", title });
      if (items.length > 0) {
        task.checklist = items;
        task.subtasks = { done: items.filter((item) => item.done).length, total: items.length };
      } else {
        delete task.checklist;
        delete task.subtasks;
      }
    }
  }

  function bump(row: TaskRow): TaskRow {
    row.rev += 1;
    row.updatedAt = clock();
    row.done = row.status === "done" ? 1 : 0;
    return row;
  }

  function updateOp(before: TaskRow, after: TaskRow): OutboxOp {
    return { entityType: "task", entityId: after.id, op: "update", baseRev: before.rev, payload: toTask(after) };
  }

  /** Plan that changes some rows in place (copies), one update op each. Throws before anything is written. */
  function changePlan(targets: TaskRow[], apply: (copy: TaskRow, links: GoalLinks) => void): Plan<TaskRow[]> {
    const puts: TaskRow[] = [];
    const goalLinks: GoalLinks = [];
    const ops: OutboxOp[] = [];
    const expect = new Map<string, number | undefined>();
    for (const target of targets) {
      const copy = structuredClone(target);
      apply(copy, goalLinks);
      bump(copy);
      puts.push(copy);
      ops.push(updateOp(target, copy));
      expect.set(target.id, target.rev);
    }
    return { puts, deletes: [], clearTombstones: [], ops, expect, goalLinks, result: puts };
  }

  return {
    async list(query = {}) {
      const rows = (await visibleRows()).map(toTask);
      const day = query.day ?? today();
      const view = query.view ?? (query.day ? undefined : "all");
      const matches = filterTasks(rows, query, { today: today() });
      // Without a sort the view's legacy order stays (My Day depends on it).
      return query.sort
        ? sortTasks(matches, query.sort, day, view)
        : matches.sort(view === "completed" ? (a, b) => instantMs(b.completedAt) - instantMs(a.completedAt) : compareTasks);
    },

    async get(id) {
      const row = await tasksTable().get(id);
      if (!row) return null;
      const task = toTask(row);
      // Like the live detail read: a Personal task always reports its category (null = none).
      return task.scope === "personal" ? { ...task, category: task.category ?? null } : task;
    },

    async listUnscheduled({ day, range, week = IRAN_WEEK }: UnscheduledQuery) {
      const weekEnd = localDateToDay(getWeekDates(dayToLocalDate(day), week)[6]!);
      const inRange = (date: string): boolean => {
        switch (range) {
          case "today":
            return date <= day;
          case "overdue":
            return date < day;
          case "week":
            return date > day && date <= weekEnd;
        }
      };
      // Like the mock: a task with a block on `day` is already scheduled today (planBlocks is lane B's table).
      const scheduledToday = new Set<string>();
      for (const row of await db.table<BlockRow, string>("planBlocks").toArray()) {
        if (row.taskId && overlapsDay(row, day)) scheduledToday.add(row.taskId);
      }
      return (await visibleRows())
        .map(toTask)
        .filter((task) => task.status === "open" && task.time === null && task.date !== null && !scheduledToday.has(task.id) && inRange(task.date))
        .sort(compareUnscheduled);
    },

    async counts(query = {}) {
      return countTasks((await visibleRows()).map(toTask), query, { today: today() });
    },

    async listAreas() {
      return knownAreas(await allRows());
    },

    async create(input) {
      validateFields(input);
      if (input.time && !input.date) throw new RepositoryError("invalid", "A time needs a date");
      if (input.goalId && !coupling?.resolveGoal) throw new LocalUnavailableError("goals");
      return commit((rows) => {
        const orders = rows.flatMap((item) => (item.order === undefined ? [] : [item.order]));
        const id = newId();
        const instant = nowInstant();
        const row: TaskRow = {
          id,
          title: input.title.trim(),
          scope: input.scope ?? "personal",
          priority: input.priority ?? null,
          energy: input.energy ?? null,
          context: input.context ?? null,
          durationMinutes: input.durationMinutes ?? null,
          date: input.date ?? null,
          time: input.time ?? null,
          status: "open",
          order: orders.length > 0 ? Math.max(...orders) + 1 : 0,
          createdAt: instant,
          rev: 1,
          updatedAt: clock(),
          done: 0,
        };
        if (input.area) row.area = resolveArea(rows, input.area);
        if (input.project) row.project = input.project;
        if (input.deadline) row.deadline = input.deadline;
        if (input.labels?.length) row.labels = [...input.labels];
        if (input.recurring) row.recurring = true;
        if (input.source) row.activity = [{ id: `a-${id}-created`, at: instant, kind: "created", source: input.source }];
        return {
          puts: [row],
          deletes: [],
          clearTombstones: [],
          ops: [{ entityType: "task", entityId: id, op: "create", payload: toTask(row) }],
          expect: new Map([[id, undefined]]),
          ...(input.goalId ? { goalLinks: [{ id, goalId: input.goalId }] } : {}),
          get result() {
            return toTask(row);
          },
        };
      });
    },

    async update(id, patch) {
      return commit((rows, byId) => {
        const plan = changePlan([rowOrThrow(byId, id)], (copy, links) => applyPatch(rows, copy, patch, links));
        return lazyResult(plan, () => toTask(plan.puts[0]!));
      });
    },

    /**
     * Confirmed rollover: moves the task to `patch.date`/`patch.time` only if its rev is still `revision` (the
     * token the user confirmed). A rev that moved is a conflict, never a replan with the newer row: commit() calls
     * this plan again after a stale read and the check refuses there too. Block follow runs in the same transaction.
     */
    async updateScheduleAtRevision(id, patch, revision) {
      return commit((rows, byId) => {
        const target = rowOrThrow(byId, id);
        if (target.rev !== revision) throw new RepositoryError("conflict", "Task changed after rollover confirmation");
        const unchanged = (patch.date === undefined || patch.date === target.date) && (patch.time === undefined || patch.time === target.time);
        if (unchanged) return { puts: [], deletes: [], clearTombstones: [], ops: [], expect: new Map(), result: toTask(target) };
        const plan = changePlan([target], (copy, links) => applyPatch(rows, copy, { ...(patch.date !== undefined ? { date: patch.date } : {}), ...(patch.time !== undefined ? { time: patch.time } : {}) }, links));
        return lazyResult(plan, () => toTask(plan.puts[0]!));
      });
    },

    async setDone(id, done) {
      return commit((_rows, byId) => {
        const plan = changePlan([rowOrThrow(byId, id)], (copy) => {
          if ((copy.status === "done") !== done) pushActivity(copy, { kind: done ? "completed" : "reopened" }, nowInstant(), newId());
          copy.status = done ? "done" : "open";
          if (done) copy.completedAt = nowInstant();
          else delete copy.completedAt;
        });
        return lazyResult(plan, () => toTask(plan.puts[0]!));
      });
    },

    async reorder({ ids }) {
      await commit((rows, byId) => {
        const ordered = uniqueRows(byId, ids);
        const current = ordered.map((item) => item.order);
        const reusable = current.every((order) => order !== undefined) && new Set(current).size === current.length;
        let orders: number[];
        if (reusable) {
          orders = [...(current as number[])].sort((a, b) => a - b);
        } else {
          const all = rows.flatMap((item) => (item.order === undefined ? [] : [item.order]));
          const start = all.length > 0 ? Math.max(...all) + 1 : 0;
          orders = ordered.map((_item, index) => start + index);
        }
        // Only tasks whose position actually changes get a write and an op.
        const changed = ordered.filter((item, index) => item.order !== orders[index]);
        const plan = changePlan(changed, (copy) => {
          copy.order = orders[ordered.findIndex((item) => item.id === copy.id)];
        });
        return { ...plan, result: undefined };
      });
    },

    async remove(ids) {
      return commit(async (rows, byId) => {
        const doomed = uniqueRows(byId, ids);
        // Read before the transaction (the blocks part owns those rows); the snapshot is what restore puts back.
        const blocks = (await coupling?.blocksOfTasks?.(db, ids)) ?? [];
        const positions = doomed.map((item) => rows.indexOf(item)).sort((a, b) => a - b);
        const snapshot: TaskSnapshot = {
          tasks: positions.map((position) => toTask(rows[position]!)),
          blocks,
          positions,
        };
        const at = clock();
        return {
          puts: [],
          deletes: doomed.map((row) => ({
            id: row.id,
            tombstone: { id: row.id, entityType: "task" as const, deletedAt: at, updatedAt: at, rev: row.rev },
          })),
          clearTombstones: [],
          ops: doomed.map((row) => ({
            entityType: "task",
            entityId: row.id,
            op: "delete" as const,
            baseRev: row.rev,
            payload: { id: row.id },
          })),
          expect: new Map(doomed.map((row) => [row.id, row.rev])),
          result: { restore: snapshot },
        };
      });
    },

    async restore(snapshot) {
      await commit((_rows, byId) => {
        const puts: TaskRow[] = [];
        const ops: OutboxOp[] = [];
        const expect = new Map<string, number | undefined>();
        for (const item of snapshot.tasks) {
          if (byId.has(item.id)) continue; // exists again: skipped
          // rev is a placeholder here: commit() sets it from the tombstone inside the transaction (restoreIds).
          const row: TaskRow = { ...structuredClone(item), rev: 1, updatedAt: clock(), done: item.status === "done" ? 1 : 0 };
          puts.push(row);
          // The task reappears: a create (the server's earlier delete is superseded by baseRev history).
          ops.push({ entityType: "task", entityId: item.id, op: "create", payload: toTask(row) });
          expect.set(item.id, undefined);
        }
        return { puts, deletes: [], clearTombstones: puts.map((row) => row.id), restoreIds: new Set(puts.map((row) => row.id)), ops, expect, snapshot, result: undefined };
      });
    },

    async bulkUpdate(ids, patch) {
      return commit((rows, byId) => {
        const targets = uniqueRows(byId, ids);
        // Every patch is applied to copies first: one failure writes nothing.
        const plan = changePlan(targets, (copy, links) => applyPatch(rows, copy, patch, links));
        const byTask = new Map(plan.puts.map((row) => [row.id, row]));
        return lazyResult(plan, () => ids.map((id) => toTask(byTask.get(id)!)));
      });
    },

    async addNote(id, body) {
      const text = body.trim();
      if (!text) throw new RepositoryError("invalid", "A note needs text");
      return commit((_rows, byId) => {
        const plan = changePlan([rowOrThrow(byId, id)], (copy) => {
          copy.notes = [...(copy.notes ?? []), { id: newId(), body: text, createdAt: nowInstant() }];
        });
        return lazyResult(plan, () => toTask(plan.puts[0]!));
      });
    },
  };
}
