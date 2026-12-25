import { isHiddenRecurrenceMaster } from "../tasks/recurrence-markers";
import type { Table } from "dexie";
import type { RequestInitFor, ResponseData } from "@/api/client";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { instantAtTime, parseDay, weekdayOfDay, addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable, type TaskRow } from "../shared/task-rows";
import { bad, guarded, ifMatch, missing, page, stale } from "./calendar-gap";
import { scheduleCapacity } from "./capacity";
import { transact, workingHoursTable } from "./rows";
import { createLocalPlanningReviews } from "./planning-reviews-gap";
import { createLocalWorkingHoursRepository } from "./working-hours-repo";

/*
 * The day-plan, week-plan, capacity, rollover and task-record members of the HTTP-shaped `personalGap` client that
 * the Shutdown rollover dialog, the Planning screen and the Calendar's task picker call
 * (src/data/api/api-personal-gap-services.ts). Same method names, `{ path, query, header, body }` inits and DTOs as
 * the API; failures are ApiHttpError(400 | 404 | 409), like repos/plan/calendar-gap.ts.
 *
 * Storage: `planDays` (one row per planned day: the ordered task selections, each with the task revision it was
 * selected at) and `planWeeks` (a created week plan; its day list is derived). Capacity is derived (capacity.ts).
 * Every write is ONE transaction: the plan rows and one outbox op per changed plan.
 *
 * The rollover commit moves PLAN SELECTIONS only; it never writes a task. The tasks' own date/time (and their
 * blocks) move afterwards through `tasks.updateScheduleAtRevision` with the revision the user confirmed, so a task
 * edited in between refuses instead of being overwritten. Local differences: `Idempotency-Key` is ignored (a local
 * call is not retried), spaceId / createdByUserId have no honest value ("local"), nothing is ever BLOCKED (no shared
 * assignments offline: `blockedItems` is [] and `blockedCount` 0), a plan that does not exist yet has revision 0 in a
 * rollover preview.
 */

const LOCAL_ID = "local";
const MAX_ITEMS = 500;
const MAX_ROLLOVER = 200;

type DayDto = ResponseData<"/api/v1/planning/days/{date}", "get">;
type WeekDto = ResponseData<"/api/v1/planning/weeks/{date}", "get">;
type TaskDto = ResponseData<"/api/v1/tasks/{id}", "get">;
type Disposition = DayDto["items"][number]["disposition"];
type CommitBody = Parameters<PersonalGapServices["rollover"]["createPlanningRolloverCommit"]>[0]["body"];

export interface PlanItemRow {
  id: string;
  taskId: string;
  /** Task revision the selection was made at: a later task edit makes it STALE. */
  selectedTaskRevision: number;
  plannedMinutes: number | null;
  rev: number;
  createdAt: number;
  updatedAt: number;
}

/** One planned day; array order of `items` is the manual order (position = index). */
export interface PlanDayRow {
  date: string;
  id: string;
  rev: number;
  createdAt: number;
  updatedAt: number;
  items: PlanItemRow[];
}

export interface PlanWeekRow {
  weekStartDate: string;
  id: string;
  rev: number;
  firstDayOfWeek: number;
  createdAt: number;
  updatedAt: number;
}

export const planDaysTable = (db: LocalDb): Table<PlanDayRow, string> => db.table("planDays");
export const planWeeksTable = (db: LocalDb): Table<PlanWeekRow, string> => db.table("planWeeks");
export const PLAN_DAY_ENTITY = "planDay";
export const PLAN_WEEK_ENTITY = "planWeek";

const isoOf = (ms: number) => new Date(ms).toISOString();

function checkDay(day: unknown): string {
  if (typeof day !== "string" || parseDay(day) === null) throw bad();
  return day;
}

function cleanMinutes(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1440) throw bad();
  return value;
}

function cleanRevision(value: unknown, min = 1): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) throw bad();
  return value;
}

const payloadOf = (row: PlanDayRow) => ({ date: row.date, id: row.id, items: structuredClone(row.items) });

function dispositionOf(item: PlanItemRow, task: TaskRow | undefined): Disposition {
  if (!task) return "DELETED";
  if (task.status === "done") return "COMPLETED";
  if (task.rev !== item.selectedTaskRevision) return "STALE";
  return "READY";
}

function taskSummary(task: TaskRow | undefined): DayDto["items"][number]["task"] {
  if (!task) return null;
  return { id: task.id, revision: task.rev, title: task.title, status: task.status === "done" ? "DONE" : "OPEN", dueAt: task.deadline ?? null, scheduledDate: task.date, deleted: false, isMaster: false, occurrenceState: null };
}

const PRIORITY = { urgent: "URGENT", high: "HIGH", medium: "MEDIUM", low: "LOW" } as const;

function taskDto(task: TaskRow): TaskDto {
  return {
    id: task.id,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    title: task.title,
    description: task.description ? { format: "MARKDOWN", version: 1, content: task.description } : null,
    status: task.status === "done" ? "DONE" : "OPEN",
    priority: task.priority ? PRIORITY[task.priority] : "NONE",
    energy: task.energy === "low" ? "LOW" : task.energy === "medium" ? "MEDIUM" : task.energy === "high" ? "HIGH" : null,
    context: task.context ?? null,
    parentTaskId: task.parentTaskId ?? null,
    plannedStartAt: task.date && task.time ? instantAtTime(task.date, task.time) : null,
    dueAt: task.deadline ?? null,
    scheduledDate: task.date,
    completedAt: task.completedAt ?? null,
    createdAt: task.createdAt ?? isoOf(task.updatedAt),
    updatedAt: isoOf(task.updatedAt),
    revision: task.rev,
    deletedAt: null,
    restoreUntil: null,
  };
}

export function createLocalPlanningGap(db: LocalDb, ctx: LocalRepoContext) {
  const hours = createLocalWorkingHoursRepository(db, ctx);

  async function dayDto(row: PlanDayRow): Promise<DayDto> {
    const tasks = new Map((await tasksTable(db).bulkGet(row.items.map((item) => item.taskId))).filter((task): task is TaskRow => !!task).map((task) => [task.id, task]));
    return {
      id: row.id,
      spaceId: LOCAL_ID,
      createdByUserId: LOCAL_ID,
      revision: row.rev,
      createdAt: isoOf(row.createdAt),
      updatedAt: isoOf(row.updatedAt),
      localDate: row.date,
      timezone: getPlannerTimeZone(),
      items: row.items.map((item, position) => {
        const task = tasks.get(item.taskId);
        return {
          id: item.id,
          taskId: item.taskId,
          position,
          plannedMinutes: item.plannedMinutes,
          selectedTaskRevision: item.selectedTaskRevision,
          revision: item.rev,
          createdAt: isoOf(item.createdAt),
          updatedAt: isoOf(item.updatedAt),
          disposition: dispositionOf(item, task),
          task: taskSummary(task),
        };
      }),
      blockedItems: [],
    };
  }

  async function weekDto(row: PlanWeekRow): Promise<WeekDto> {
    const dates = Array.from({ length: 7 }, (_, n) => addDaysToDay(row.weekStartDate, n));
    const plans = await planDaysTable(db).bulkGet(dates);
    return {
      id: row.id,
      spaceId: LOCAL_ID,
      createdByUserId: LOCAL_ID,
      revision: row.rev,
      createdAt: isoOf(row.createdAt),
      updatedAt: isoOf(row.updatedAt),
      weekStartDate: row.weekStartDate,
      timezone: getPlannerTimeZone(),
      firstDayOfWeek: row.firstDayOfWeek,
      days: dates.map((localDate, n) => {
        const plan = plans[n];
        return { localDate, planId: plan?.id ?? null, revision: plan?.rev ?? 0, timezone: plan ? getPlannerTimeZone() : null, selectionCount: plan?.items.length ?? 0, blockedCount: 0 };
      }),
    };
  }

  /** The plan on `date` at `expected`, read inside the writing transaction (the check and the write cannot be separated). */
  async function dayAtRevision(date: string, expected: number): Promise<PlanDayRow> {
    const row = await planDaysTable(db).get(date);
    if (!row) throw missing();
    if (row.rev !== expected) throw stale();
    return row;
  }

  /** Stores the day (rev + 1) with its one outbox op. */
  async function saveDay(emit: EmitOp, before: PlanDayRow, items: PlanItemRow[]): Promise<PlanDayRow> {
    const row: PlanDayRow = { ...before, items, rev: before.rev + 1, updatedAt: ctx.clock() };
    await planDaysTable(db).put(row);
    emit({ entityType: PLAN_DAY_ENTITY, entityId: row.date, op: "update", baseRev: before.rev, payload: payloadOf(row) });
    return row;
  }

  const planning = {
    getDaysByDate: guarded(async (init: RequestInitFor<"/api/v1/planning/days/{date}", "get">) => {
      const row = await planDaysTable(db).get(checkDay(init.path.date));
      if (!row) throw missing();
      return dayDto(row);
    }),

    createDaysByDate: guarded(async (init: RequestInitFor<"/api/v1/planning/days/{date}", "post">) => {
      const date = checkDay(init.path.date);
      const row = await transact(db, [planDaysTable(db)], async (emit) => {
        if (await planDaysTable(db).get(date)) throw stale();
        const now = ctx.clock();
        const created: PlanDayRow = { date, id: ctx.newId(), rev: 1, createdAt: now, updatedAt: now, items: [] };
        await planDaysTable(db).add(created);
        emit({ entityType: PLAN_DAY_ENTITY, entityId: date, op: "create", payload: payloadOf(created) });
        return created;
      });
      return dayDto(row);
    }),

    /** Reorders the day's selections: `taskIds` must be exactly the planned tasks (manual order). */
    updateDaysByDate: guarded(async (init: RequestInitFor<"/api/v1/planning/days/{date}", "patch">) => {
      const date = checkDay(init.path.date);
      const expected = ifMatch(init.header);
      const taskIds = init.body.taskIds;
      if (!Array.isArray(taskIds) || new Set(taskIds).size !== taskIds.length) throw bad();
      const row = await transact(db, [planDaysTable(db)], async (emit) => {
        const day = await dayAtRevision(date, expected);
        const byTask = new Map(day.items.map((item) => [item.taskId, item]));
        if (taskIds.length !== byTask.size || taskIds.some((id) => !byTask.has(id))) throw bad();
        if (taskIds.every((id, index) => day.items[index]!.taskId === id)) return day;
        return saveDay(emit, day, taskIds.map((id) => byTask.get(id)!));
      });
      return dayDto(row);
    }),

    setDaysByDateItemsByTaskId: guarded(async (init: RequestInitFor<"/api/v1/planning/days/{date}/items/{taskId}", "put">) => {
      const date = checkDay(init.path.date);
      const taskId = init.path.taskId;
      const expected = ifMatch(init.header);
      const taskRevision = cleanRevision(init.body.taskRevision);
      const plannedMinutes = cleanMinutes(init.body.plannedMinutes);
      const position = init.body.position;
      if (position !== undefined && (!Number.isInteger(position) || position < 0)) throw bad();
      const row = await transact(db, [planDaysTable(db), tasksTable(db)], async (emit) => {
        const day = await dayAtRevision(date, expected);
        const task = await tasksTable(db).get(taskId);
        if (!task) throw missing();
        // The caller names the task revision it looked at: a task edited since is stale, never silently adopted.
        if (task.rev !== taskRevision) throw stale();
        const now = ctx.clock();
        const existing = day.items.find((item) => item.taskId === taskId);
        if (!existing && day.items.length >= MAX_ITEMS) throw bad();
        const item: PlanItemRow = existing
          ? existing.selectedTaskRevision === taskRevision && existing.plannedMinutes === plannedMinutes
            ? existing
            : { ...existing, selectedTaskRevision: taskRevision, plannedMinutes, rev: existing.rev + 1, updatedAt: now }
          : { id: ctx.newId(), taskId, selectedTaskRevision: taskRevision, plannedMinutes, rev: 1, createdAt: now, updatedAt: now };
        const others = day.items.filter((candidate) => candidate.taskId !== taskId);
        const at = position === undefined ? (existing ? day.items.indexOf(existing) : others.length) : Math.min(position, others.length);
        const items = [...others.slice(0, at), item, ...others.slice(at)];
        if (existing && item === existing && items.every((candidate, index) => candidate === day.items[index])) return day;
        return saveDay(emit, day, items);
      });
      return dayDto(row);
    }),

    removeDaysByDateItemsByTaskId: guarded(async (init: RequestInitFor<"/api/v1/planning/days/{date}/items/{taskId}", "delete">) => {
      const date = checkDay(init.path.date);
      const expected = ifMatch(init.header);
      const row = await transact(db, [planDaysTable(db)], async (emit) => {
        const day = await dayAtRevision(date, expected);
        if (!day.items.some((item) => item.taskId === init.path.taskId)) throw missing();
        return saveDay(emit, day, day.items.filter((item) => item.taskId !== init.path.taskId));
      });
      return dayDto(row);
    }),

    getWeeksByDate: guarded(async (init: RequestInitFor<"/api/v1/planning/weeks/{date}", "get">) => {
      const date = checkDay(init.path.date);
      const row = await planWeeksTable(db).get(date);
      if (!row) {
        // A day that is not the account's week start is a bad request, not a missing plan.
        if (weekdayOfDay(date) !== (await hours.get()).firstDayOfWeek) throw bad();
        throw missing();
      }
      return weekDto(row);
    }),

    createWeeksByDate: guarded(async (init: RequestInitFor<"/api/v1/planning/weeks/{date}", "post">) => {
      const date = checkDay(init.path.date);
      const firstDayOfWeek = (await hours.get()).firstDayOfWeek;
      if (weekdayOfDay(date) !== firstDayOfWeek) throw bad();
      const row = await transact(db, [planWeeksTable(db)], async (emit) => {
        if (await planWeeksTable(db).get(date)) throw stale();
        const now = ctx.clock();
        const created: PlanWeekRow = { weekStartDate: date, id: ctx.newId(), rev: 1, firstDayOfWeek, createdAt: now, updatedAt: now };
        await planWeeksTable(db).add(created);
        emit({ entityType: PLAN_WEEK_ENTITY, entityId: date, op: "create", payload: { ...created } });
        return created;
      });
      return weekDto(row);
    }),

    getCapacitySchedule: guarded(async (init: RequestInitFor<"/api/v1/planning/capacity/schedule", "get">) => {
      const { date, weekStartDate } = init.query ?? {};
      const start = date ?? weekStartDate;
      if (!start || parseDay(start) === null) throw bad();
      const state = await hours.get();
      if (weekStartDate && weekdayOfDay(start) !== state.firstDayOfWeek) throw bad();
      return scheduleCapacity(db, state, start, weekStartDate ? 7 : 1);
    }),
  } satisfies Partial<PersonalGapServices["planning"]>;

  // ── Rollover ───────────────────────────────────────────────────────────

  function rolloverDays(fromDate: unknown, toDate: unknown): [string, string] {
    const from = checkDay(fromDate);
    const to = checkDay(toDate);
    if (from === to) throw bad();
    return [from, to];
  }

  const settingsRevision = async () => (await workingHoursTable(db).get("workingHours"))?.rev ?? 1;

  const rollover = {
    createPlanningRolloverPreview: guarded(async (init: RequestInitFor<"/api/v1/planning/rollover/preview", "post">) => {
      const [fromDate, toDate] = rolloverDays(init.body.fromDate, init.body.toDate);
      return db.transaction("r", [planDaysTable(db), tasksTable(db), workingHoursTable(db)], async () => {
        const source = await planDaysTable(db).get(fromDate);
        const target = await planDaysTable(db).get(toDate);
        const inTarget = new Set(target?.items.map((item) => item.taskId));
        const items = [];
        for (const item of source?.items ?? []) {
          const task = await tasksTable(db).get(item.taskId);
          const disposition = dispositionOf(item, task);
          items.push({
            taskId: item.taskId,
            taskRevision: task?.rev ?? null,
            itemRevision: item.rev,
            disposition: disposition !== "READY" ? disposition : inTarget.has(item.taskId) ? ("ALREADY_SELECTED" as const) : disposition,
            plannedMinutes: item.plannedMinutes,
          });
        }
        return { fromDate, toDate, sourceRevision: source?.rev ?? 0, targetRevision: target?.rev ?? 0, settingsRevision: await settingsRevision(), items };
      });
    }),

    /**
     * Applies the confirmed selections. Every revision the user confirmed (both plans, the working-hours settings,
     * each task and plan item) is checked INSIDE the writing transaction; a moved plan is a 409 and a moved task or
     * item is a per-item STALE outcome. Nothing is retried against a newer revision.
     */
    createPlanningRolloverCommit: guarded(async (init: RequestInitFor<"/api/v1/planning/rollover/commit", "post">) => {
      const body: CommitBody = init.body;
      const [fromDate, toDate] = rolloverDays(body.fromDate, body.toDate);
      if (body.mode !== "COPY" && body.mode !== "MOVE") throw bad();
      const sourceRevision = cleanRevision(body.sourceRevision, 0);
      const targetRevision = cleanRevision(body.targetRevision, 0);
      const settings = cleanRevision(body.settingsRevision, 1);
      if (!Array.isArray(body.items) || body.items.length > MAX_ROLLOVER || new Set(body.items.map((item) => item.taskId)).size !== body.items.length) throw bad();
      const requested = body.items.map((item) => ({ taskId: String(item.taskId), taskRevision: cleanRevision(item.taskRevision), itemRevision: cleanRevision(item.itemRevision) }));

      const result = await transact(db, [planDaysTable(db), tasksTable(db), workingHoursTable(db)], async (emit) => {
        const source = await planDaysTable(db).get(fromDate);
        const target = await planDaysTable(db).get(toDate);
        if (!source) throw missing();
        if (source.rev !== sourceRevision || (target?.rev ?? 0) !== targetRevision || (await settingsRevision()) !== settings) throw stale();
        const now = ctx.clock();
        const outcomes: { taskId: string; outcome: "APPLIED" | "SKIPPED" | "STALE" | "BLOCKED"; reason: Disposition | null }[] = [];
        const moved: PlanItemRow[] = [];
        const inTarget = new Set(target?.items.map((item) => item.taskId));
        for (const want of requested) {
          const item = source.items.find((candidate) => candidate.taskId === want.taskId);
          const task = await tasksTable(db).get(want.taskId);
          if (!item || item.rev !== want.itemRevision) outcomes.push({ taskId: want.taskId, outcome: "STALE", reason: "STALE" });
          else if (!task) outcomes.push({ taskId: want.taskId, outcome: "SKIPPED", reason: "DELETED" });
          else if (task.status === "done") outcomes.push({ taskId: want.taskId, outcome: "SKIPPED", reason: "COMPLETED" });
          else if (inTarget.has(want.taskId)) outcomes.push({ taskId: want.taskId, outcome: "SKIPPED", reason: "ALREADY_SELECTED" });
          else if (task.rev !== want.taskRevision || item.selectedTaskRevision !== task.rev) outcomes.push({ taskId: want.taskId, outcome: "STALE", reason: "STALE" });
          else {
            outcomes.push({ taskId: want.taskId, outcome: "APPLIED", reason: null });
            moved.push(item);
          }
        }
        let nextSource = source;
        let nextTarget = target;
        if (moved.length > 0) {
          if (target && target.items.length + moved.length > MAX_ITEMS) throw bad();
          const copies = moved.map((item): PlanItemRow => ({ id: ctx.newId(), taskId: item.taskId, selectedTaskRevision: item.selectedTaskRevision, plannedMinutes: item.plannedMinutes, rev: 1, createdAt: now, updatedAt: now }));
          if (target) nextTarget = await saveDay(emit, target, [...target.items, ...copies]);
          else {
            nextTarget = { date: toDate, id: ctx.newId(), rev: 1, createdAt: now, updatedAt: now, items: copies };
            await planDaysTable(db).add(nextTarget);
            emit({ entityType: PLAN_DAY_ENTITY, entityId: toDate, op: "create", payload: payloadOf(nextTarget) });
          }
          if (body.mode === "MOVE") {
            const gone = new Set(moved.map((item) => item.taskId));
            nextSource = await saveDay(emit, source, source.items.filter((item) => !gone.has(item.taskId)));
          }
        }
        return { source: nextSource, target: nextTarget, outcomes };
      });

      return {
        source: await dayDto(result.source),
        target: result.target ? await dayDto(result.target) : null,
        mode: body.mode,
        succeeded: result.outcomes.filter((item) => item.outcome === "APPLIED").length,
        skipped: result.outcomes.filter((item) => item.outcome !== "APPLIED").length,
        items: result.outcomes,
      };
    }),
  } satisfies Partial<PersonalGapServices["rollover"]>;

  // ── Task records (read-only over the tasks table; the revision token is the local rev) ──

  const taskRecords = {
    getById: guarded(async (init: RequestInitFor<"/api/v1/tasks/{id}", "get">) => {
      const row = await tasksTable(db).get(init.path.id);
      if (!row) throw missing();
      return taskDto(row);
    }),

    getAll: guarded(async (init: RequestInitFor<"/api/v1/tasks", "get">) => {
      const query = init.query;
      // Deleted tasks are tombstoned, not listed.
      if (query?.deleted === "true") return page<TaskDto>([], query);
      const wanted = (row: TaskRow) =>
        (!query?.status || (query.status === "DONE" && row.status === "done") || (query.status === "OPEN" && row.status === "open")) &&
        (!query?.parentTaskId || row.parentTaskId === query.parentTaskId) &&
        !isHiddenRecurrenceMaster(row) &&
        (query?.rootOnly !== "true" || !row.parentTaskId) &&
        (!query?.scheduledDate || row.date === query.scheduledDate);
      const rows = (await tasksTable(db).toArray()).filter(wanted).sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
      return page(rows.map(taskDto), query);
    }),
  } satisfies Partial<PersonalGapServices["taskRecords"]>;

  return { planning: { ...planning, ...createLocalPlanningReviews(db, ctx) }, rollover, taskRecords };
}
