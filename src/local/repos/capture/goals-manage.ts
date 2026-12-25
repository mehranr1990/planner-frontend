import type { RequestBody, RequestInitFor } from "@/api/client";
import { checkDay } from "@/data/mock/mock-goals";
import { RepositoryError } from "@/data/repositories";
import { instantAt } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { EmitOp, LocalDb } from "../../db";
import { habitsTable } from "../habits/rows";
import { guarded, ifMatch, LOCAL_ID, page, type ListQuery } from "../plan/calendar-gap";
import type { LocalRepoContext } from "../shared/context";
import { putTaskUpdate, tasksTable, toTask } from "../shared/task-rows";
import { percentText, progressSources, weightedShare } from "./goals-progress";
import { finalizeGoal, goalTables, logGoal, putGoal, readGoal } from "./goals-store";
import { atomic, goalLogTable, goalsTable, lifeAreasTable, type GoalLogRow, type GoalMetricRow, type GoalRow, type LifeAreaRow } from "./rows";

/*
 * The goal-management and Life-areas members of the HTTP-shaped `personalGap` client (src/features/goals/
 * goal-management.tsx, life-areas-panel.tsx): milestones, metrics, task and habit links, progress snapshots, reviews,
 * target history, Life areas. Same style as repos/plan/calendar-gap.ts: the screens' method names and
 * `{ path, query, header, body }` inits, DTOs with the fields the panels read.
 *
 * Storage: the goal row is the aggregate (milestones, metrics, habit links inside it; a task link IS the task's
 * `goalId`, its weighting lives on the goal). Every child write checks `If-Match` against the goal's local rev (stale ->
 * 409) and bumps it, like the API, and is ONE transaction: the goal row's op (+ the task's op for a task link, + the
 * other goal's op when a task moves from one goal to another). Reviews / snapshots only append history.
 * Local differences: `Idempotency-Key` is ignored (a local call is not retried); a task belongs to one goal, so linking
 * it here moves it; progress follows goals-progress.ts once a part is managed.
 */

const DECIMAL = /^-?\d+(\.\d{1,6})?$/;
const TITLE_MAX = 300;
const REFLECTION_MAX = 10000;
const UNIT_MAX = 30;
const iso = (ms: number) => new Date(ms).toISOString();

const invalid = (message: string) => new RepositoryError("invalid", message);
const missing = (what: string) => new RepositoryError("not-found", `No ${what}`);
const stale = () => new RepositoryError("conflict", "Changed elsewhere");

function cleanTitle(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > TITLE_MAX) throw invalid("A title is 1-300 characters");
  return value.trim();
}

function cleanWeight(value: unknown): string {
  if (typeof value !== "string" || !DECIMAL.test(value) || !(Number(value) > 0)) throw invalid("A weight is a positive decimal");
  return value;
}

function cleanDecimal(value: unknown): string {
  if (typeof value !== "string" || !DECIMAL.test(value)) throw invalid("Not a decimal");
  return value;
}

function cleanDay(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid("Not a day");
  checkDay(value);
  return value;
}

type MilestoneBody = RequestBody<"/api/v1/goals/{id}/milestones", "post">;
type MetricBody = RequestBody<"/api/v1/goals/{id}/metrics", "post">;
type TaskLinkBody = RequestBody<"/api/v1/goals/{id}/links/tasks", "post">;
type HabitLinkBody = RequestBody<"/api/v1/goals/{id}/links/habits", "post">;
type Header = Record<string, string> | undefined;
type HabitLink = NonNullable<GoalRow["habitLinks"]>[number];
type LogSources = NonNullable<GoalLogRow["sources"]>;

export function createLocalGoalManagement(db: LocalDb, ctx: LocalRepoContext) {
  const goalOf = async (id: string): Promise<GoalRow> => {
    const row = await goalsTable(db).get(id);
    if (!row) throw missing("goal");
    return row;
  };

  const goalDto = (row: GoalRow) => ({
    id: row.id,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: row.rev,
    createdAt: iso(row.updatedAt),
    updatedAt: iso(row.updatedAt),
    title: row.title,
    description: row.notes ?? null,
    targetText: row.target ?? null,
    horizon: row.dueDay && Date.parse(row.dueDay) - Date.parse(ctx.today()) > 366 * 86_400_000 ? ("LONG_TERM" as const) : ("SHORT_TERM" as const),
    status: row.lifecycle === "completed" ? ("COMPLETED" as const) : row.lifecycle === "archived" ? ("ABANDONED" as const) : ("ACTIVE" as const),
    lifeAreaId: null,
    parentGoalId: null,
    startDate: null,
    targetDate: row.dueDay ?? null,
    progressMode: row.managed ? ("WEIGHTED" as const) : row.measure ? ("METRIC" as const) : ("MANUAL" as const),
    manualProgress: percentText(row.progress),
    metricId: row.metrics?.find((metric) => metric.primary)?.id ?? null,
    timezone: getPlannerTimeZone(),
  });

  const milestoneDtos = (row: GoalRow) =>
    (row.milestones ?? []).map((item, position) => ({
      id: item.id,
      goalId: row.id,
      createdAt: iso(row.updatedAt),
      updatedAt: iso(row.updatedAt),
      title: item.title,
      position,
      targetDate: item.dueDay,
      status: item.doneDay ? ("COMPLETED" as const) : ("OPEN" as const),
      contributes: item.contributes ?? true,
      weight: item.weight ?? "1",
      completedAt: item.doneDay ? instantAt(item.doneDay, 0) : null,
    }));

  const metricDto = (row: GoalRow, metric: GoalMetricRow) => ({
    id: metric.id,
    goalId: row.id,
    createdAt: metric.createdAt,
    updatedAt: metric.updatedAt,
    title: metric.title,
    unit: metric.unit,
    baseline: metric.baseline,
    target: metric.target,
    current: metric.current,
    contributes: metric.contributes,
    weight: metric.weight,
  });

  /** A write at the goal's revision: the goal (and whatever `apply` touches) commit together; returns the stored goal. */
  async function mutate<R>(id: string, header: Header, apply: (goal: GoalRow, emit: EmitOp) => Promise<R> | R): Promise<{ row: GoalRow; result: R }> {
    const expected = ifMatch(header);
    return atomic(db, goalTables(db), async (emit) => {
      const stored = await goalOf(id);
      if (stored.rev !== expected) throw stale();
      const goal = structuredClone(stored);
      const result = await apply(goal, emit);
      goal.managed = true;
      await finalizeGoal(db, ctx, goal);
      return { row: await putGoal(db, ctx, emit, stored, goal), result };
    });
  }

  const created = <T extends { id: string }>(row: GoalRow, item: T) => ({ id: item.id, revision: row.rev, item });

  // ── Milestones ────────────────────────────────────────────────────────
  const milestones = {
    getByIdMilestones: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/milestones", "get">) => {
      const row = await goalOf(init.path.id);
      return { goalRevision: row.rev, items: milestoneDtos(row) };
    }),
    createByIdMilestones: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/milestones", "post">) => {
      const body = init.body as MilestoneBody;
      const title = cleanTitle(body.title);
      const dueDay = cleanDay(body.targetDate);
      const weight = body.weight === undefined ? "1" : cleanWeight(body.weight);
      const { row, result } = await mutate(init.path.id, init.header as Header, (goal) => {
        const list = goal.milestones ?? [];
        const at = body.position === undefined ? list.length : Math.max(0, Math.min(list.length, Math.trunc(Number(body.position))));
        const item = { id: ctx.newId(), title, dueDay, doneDay: body.status === "COMPLETED" ? ctx.today() : null, weight, contributes: body.contributes ?? true };
        list.splice(at, 0, item);
        goal.milestones = list;
        return item.id;
      });
      return created(row, milestoneDtos(row).find((entry) => entry.id === result)!);
    }),
    updateByIdMilestonesByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/milestones/{childId}", "patch">) => {
      const body = init.body as Partial<MilestoneBody>;
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        const list = goal.milestones ?? [];
        const from = list.findIndex((item) => item.id === init.path.childId);
        if (from < 0) throw missing("milestone");
        const item = list[from]!;
        if (body.title !== undefined) item.title = cleanTitle(body.title);
        if (body.targetDate !== undefined) item.dueDay = cleanDay(body.targetDate);
        if (body.weight !== undefined) item.weight = cleanWeight(body.weight);
        if (body.contributes !== undefined) item.contributes = body.contributes;
        if (body.status !== undefined) item.doneDay = body.status === "COMPLETED" ? (item.doneDay ?? ctx.today()) : null;
        if (body.position !== undefined) {
          list.splice(from, 1);
          list.splice(Math.max(0, Math.min(list.length, Math.trunc(Number(body.position)))), 0, item);
        }
      });
      return created(row, milestoneDtos(row).find((entry) => entry.id === init.path.childId)!);
    }),
    removeByIdMilestonesByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/milestones/{childId}", "delete">) => {
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        const list = goal.milestones ?? [];
        if (!list.some((item) => item.id === init.path.childId)) throw missing("milestone");
        goal.milestones = list.filter((item) => item.id !== init.path.childId);
        if (!goal.milestones.length) delete goal.milestones;
      });
      return goalDto(row);
    }),
  };

  // ── Metrics ───────────────────────────────────────────────────────────
  function metricFields(body: Partial<MetricBody>, into: Partial<GoalMetricRow>): void {
    if (body.title !== undefined) into.title = cleanTitle(body.title);
    if (body.unit !== undefined) {
      const unit = typeof body.unit === "string" ? body.unit.trim() : "";
      if (!unit || unit.length > UNIT_MAX) throw invalid("A unit is 1-30 characters");
      into.unit = unit;
    }
    if (body.baseline !== undefined) into.baseline = cleanDecimal(body.baseline);
    if (body.target !== undefined) into.target = cleanDecimal(body.target);
    if (body.current !== undefined) into.current = cleanDecimal(body.current);
    if (body.weight !== undefined) into.weight = cleanWeight(body.weight);
    if (body.contributes !== undefined) into.contributes = body.contributes;
  }

  const metrics = {
    getByIdMetrics: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/metrics", "get">) => {
      const row = await goalOf(init.path.id);
      return { goalRevision: row.rev, items: (row.metrics ?? []).map((metric) => metricDto(row, metric)) };
    }),
    createByIdMetrics: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/metrics", "post">) => {
      const body = init.body as MetricBody;
      const now = ctx.now();
      const fresh: Partial<GoalMetricRow> = { id: ctx.newId(), contributes: true, weight: "1", createdAt: now, updatedAt: now };
      metricFields(body, fresh);
      for (const key of ["title", "unit", "baseline", "target", "current"] as const) if (fresh[key] === undefined) throw invalid(`A metric needs ${key}`);
      if (Number(fresh.target) === Number(fresh.baseline)) throw invalid("The target must differ from the baseline");
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        goal.metrics = [...(goal.metrics ?? []), fresh as GoalMetricRow];
      });
      return created(row, metricDto(row, row.metrics!.find((metric) => metric.id === fresh.id)!));
    }),
    updateByIdMetricsByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/metrics/{childId}", "patch">) => {
      const body = init.body as Partial<MetricBody>;
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        const metric = goal.metrics?.find((item) => item.id === init.path.childId);
        if (!metric) throw missing("metric");
        metricFields(body, metric);
        if (Number(metric.target) === Number(metric.baseline)) throw invalid("The target must differ from the baseline");
        metric.updatedAt = ctx.now();
      });
      return created(row, metricDto(row, row.metrics!.find((metric) => metric.id === init.path.childId)!));
    }),
    removeByIdMetricsByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/metrics/{childId}", "delete">) => {
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        if (!goal.metrics?.some((item) => item.id === init.path.childId)) throw missing("metric");
        goal.metrics = goal.metrics.filter((item) => item.id !== init.path.childId);
        // An emptied list clears the card's measure (finalizeGoal only syncs goals that still have metrics).
        if (!goal.metrics.length) {
          delete goal.metrics;
          delete goal.measure;
        }
      });
      return goalDto(row);
    }),
  };

  // ── Task links (the link is the task's goalId) ────────────────────────
  const taskLinkDto = (goal: GoalRow, taskId: string, rev: number) => {
    const meta = goal.taskLinks?.[taskId];
    return {
      id: taskId,
      goalId: goal.id,
      createdAt: meta?.createdAt ?? iso(goal.updatedAt),
      updatedAt: meta?.updatedAt ?? iso(goal.updatedAt),
      taskId,
      selectedSourceRevision: meta?.sourceRevision ?? rev,
      contributes: meta?.contributes ?? false,
      weight: meta?.weight ?? "1",
    };
  };

  const taskLinks = {
    getByIdLinksTasks: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/tasks", "get">) => {
      const row = await goalOf(init.path.id);
      const tasks = (await tasksTable(db).toArray()).filter((task) => task.goalId === row.id).sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
      return { goalRevision: row.rev, items: tasks.map((task) => taskLinkDto(row, task.id, task.rev)) };
    }),
    createByIdLinksTasks: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/tasks", "post">) => {
      const body = init.body as TaskLinkBody;
      const weight = body.weight === undefined ? "1" : cleanWeight(body.weight);
      const { row } = await mutate(init.path.id, init.header as Header, async (goal, emit) => {
        const task = await tasksTable(db).get(body.taskId);
        if (!task) throw missing("task");
        if (task.scope !== "personal") throw invalid("Only Personal tasks can be linked to a Personal goal");
        if (task.rev !== body.sourceRevision) throw stale();
        if (task.goalId === goal.id) throw stale();
        if (task.goalId) {
          // One goal per task locally: the link moves, so the other goal drops its weighting for it in the same transaction.
          const other = await goalsTable(db).get(task.goalId);
          if (other?.taskLinks?.[task.id]) {
            const next = structuredClone(other);
            delete next.taskLinks![task.id];
            if (!Object.keys(next.taskLinks!).length) delete next.taskLinks;
            await finalizeGoal(db, ctx, next);
            await putGoal(db, ctx, emit, other, next);
          }
        }
        await putTaskUpdate(db, task, { ...toTask(task), goalId: goal.id, goalTitle: goal.title }, ctx.clock(), emit);
        const now = ctx.now();
        goal.taskLinks = { ...(goal.taskLinks ?? {}), [task.id]: { weight, contributes: body.contributes ?? false, sourceRevision: body.sourceRevision, createdAt: now, updatedAt: now } };
      });
      return created(row, taskLinkDto(row, body.taskId, body.sourceRevision));
    }),
    updateByIdLinksTasksByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/tasks/{childId}", "patch">) => {
      const body = init.body as { weight?: string; contributes?: boolean };
      const { row } = await mutate(init.path.id, init.header as Header, async (goal) => {
        const task = await tasksTable(db).get(init.path.childId);
        if (!task || task.goalId !== goal.id) throw missing("link");
        const before = goal.taskLinks?.[task.id];
        const now = ctx.now();
        goal.taskLinks = {
          ...(goal.taskLinks ?? {}),
          [task.id]: {
            weight: body.weight === undefined ? (before?.weight ?? "1") : cleanWeight(body.weight),
            contributes: body.contributes ?? before?.contributes ?? false,
            sourceRevision: before?.sourceRevision ?? task.rev,
            createdAt: before?.createdAt ?? now,
            updatedAt: now,
          },
        };
      });
      const task = (await tasksTable(db).get(init.path.childId))!;
      return created(row, taskLinkDto(row, task.id, task.rev));
    }),
    removeByIdLinksTasksByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/tasks/{childId}", "delete">) => {
      const { row } = await mutate(init.path.id, init.header as Header, async (goal, emit) => {
        const task = await tasksTable(db).get(init.path.childId);
        if (!task || task.goalId !== goal.id) throw missing("link");
        const next = toTask(task);
        delete next.goalId;
        delete next.goalTitle;
        await putTaskUpdate(db, task, next, ctx.clock(), emit);
        if (goal.taskLinks) {
          delete goal.taskLinks[task.id];
          if (!Object.keys(goal.taskLinks).length) delete goal.taskLinks;
        }
      });
      return goalDto(row);
    }),
  };

  // ── Habit links ───────────────────────────────────────────────────────
  const habitLinkDto = (goal: GoalRow, link: HabitLink) => ({
    id: link.id,
    goalId: goal.id,
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
    habitId: link.habitId,
    selectedSourceRevision: link.sourceRevision,
    from: link.from,
    to: link.to,
    contributes: link.contributes,
    weight: link.weight,
  });

  function checkRange(from: unknown, to: unknown): { from: string; to: string } {
    if (typeof from !== "string" || typeof to !== "string") throw invalid("A habit link needs a range");
    checkDay(from);
    checkDay(to);
    if (to < from) throw invalid("The range must not end before it starts");
    return { from, to };
  }

  const habitLinks = {
    getByIdLinksHabits: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/habits", "get">) => {
      const row = await goalOf(init.path.id);
      return { goalRevision: row.rev, items: (row.habitLinks ?? []).map((link) => habitLinkDto(row, link)) };
    }),
    createByIdLinksHabits: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/habits", "post">) => {
      const body = init.body as HabitLinkBody;
      const range = checkRange(body.from, body.to);
      const weight = body.weight === undefined ? "1" : cleanWeight(body.weight);
      const { row, result } = await mutate(init.path.id, init.header as Header, async (goal) => {
        const habit = await habitsTable(db).get(body.habitId);
        if (!habit || habit.archived) throw missing("habit");
        if (habit.rev !== body.sourceRevision) throw stale();
        if (goal.habitLinks?.some((link) => link.habitId === habit.id)) throw stale();
        const now = ctx.now();
        const link: HabitLink = { id: ctx.newId(), habitId: habit.id, sourceRevision: body.sourceRevision, ...range, weight, contributes: body.contributes ?? false, createdAt: now, updatedAt: now };
        goal.habitLinks = [...(goal.habitLinks ?? []), link];
        return link.id;
      });
      return created(row, habitLinkDto(row, row.habitLinks!.find((link) => link.id === result)!));
    }),
    updateByIdLinksHabitsByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/habits/{childId}", "patch">) => {
      const body = init.body as { from?: string; to?: string; weight?: string; contributes?: boolean };
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        const link = goal.habitLinks?.find((item) => item.id === init.path.childId);
        if (!link) throw missing("link");
        const range = checkRange(body.from ?? link.from, body.to ?? link.to);
        link.from = range.from;
        link.to = range.to;
        if (body.weight !== undefined) link.weight = cleanWeight(body.weight);
        if (body.contributes !== undefined) link.contributes = body.contributes;
        link.updatedAt = ctx.now();
      });
      return created(row, habitLinkDto(row, row.habitLinks!.find((link) => link.id === init.path.childId)!));
    }),
    removeByIdLinksHabitsByChildId: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/links/habits/{childId}", "delete">) => {
      const { row } = await mutate(init.path.id, init.header as Header, (goal) => {
        if (!goal.habitLinks?.some((link) => link.id === init.path.childId)) throw missing("link");
        goal.habitLinks = goal.habitLinks.filter((link) => link.id !== init.path.childId);
        if (!goal.habitLinks.length) delete goal.habitLinks;
      });
      return goalDto(row);
    }),
  };

  // ── Progress, reviews, target history ─────────────────────────────────
  const sourceDto = (source: LogSources[number]) => ({
    id: source.id,
    sourceId: source.sourceId,
    kind: source.kind,
    weight: String(source.weight),
    rawPercentage: percentText(source.raw),
    metric: null,
    numerator: String(source.numerator),
    denominator: String(source.denominator),
    disposition: "AVAILABLE" as const,
    revision: null,
    timezone: null,
    from: null,
    to: null,
    asOfDate: null,
    scheduleIds: [] as string[],
    entries: [] as never[],
  });

  const snapshotDto = (goal: GoalRow, percentage: string, sources: LogSources, computedAt: string, goalRevision: number) => ({
    ruleVersion: 1 as const,
    goalId: goal.id,
    goalRevision,
    mode: goal.managed ? ("WEIGHTED" as const) : goal.measure ? ("METRIC" as const) : ("MANUAL" as const),
    timezone: getPlannerTimeZone(),
    computedAt,
    rawPercentage: percentage,
    percentage,
    weightSum: String(sources.reduce((sum, source) => sum + source.weight, 0)),
    reason: sources.length ? ("CALCULATED" as const) : ("NO_SOURCES" as const),
    sources: sources.map(sourceDto),
  });

  const logDto = (goal: GoalRow, row: GoalLogRow) => ({
    id: row.id,
    goalId: row.goalId,
    kind: row.kind === "REVIEW" ? ("REVIEW" as const) : ("SNAPSHOT" as const),
    reflection: row.reflection,
    snapshot: snapshotDto(goal, row.percentage, row.sources ?? [], row.createdAt, row.goalRevision),
    createdAt: row.createdAt,
    revision: row.rev,
  });

  /** A history entry at the goal's revision (the goal itself is not changed); it records the progress the card shows. */
  async function append(id: string, header: Header, kind: "REVIEW" | "SNAPSHOT", reflection: string | null) {
    const expected = ifMatch(header);
    return atomic(db, goalTables(db), async (emit) => {
      const stored = await goalOf(id);
      if (stored.rev !== expected) throw stale();
      const sources = await progressSources(db, stored, ctx.today());
      const shown = stored.managed && stored.lifecycle !== "completed" ? { ...stored, progress: weightedShare(sources) } : stored;
      return logDto(stored, await logGoal(db, ctx, emit, shown, { kind, reflection, sources }));
    });
  }

  const newestFirst = (a: GoalLogRow, b: GoalLogRow) => b.updatedAt - a.updatedAt || Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : -1);

  const history = {
    getByIdProgress: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/progress", "get">) => {
      const goal = await goalOf(init.path.id);
      const sources = await progressSources(db, goal, ctx.today());
      const shown = await readGoal(db, ctx, goal);
      return snapshotDto(goal, percentText(shown.progress), sources, ctx.now(), goal.rev);
    }),
    createByIdProgress: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/progress", "post">) => append(init.path.id, init.header as Header, "SNAPSHOT", null)),
    createByIdReviews: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/reviews", "post">) => {
      const reflection = (init.body as { reflection: string }).reflection;
      if (typeof reflection !== "string" || !reflection.trim() || reflection.length > REFLECTION_MAX) throw invalid("A review needs a reflection (up to 10000 characters)");
      return append(init.path.id, init.header as Header, "REVIEW", reflection.trim());
    }),
    getByIdReviews: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/reviews", "get">) => {
      const goal = await goalOf(init.path.id);
      const kind = init.query?.kind;
      const rows = (await goalLogTable(db).where("goalId").equals(goal.id).toArray()).filter((row) => row.kind !== "TARGET" && (!kind || row.kind === kind)).sort(newestFirst);
      return page(rows.map((row) => logDto(goal, row)), init.query as ListQuery);
    }),
    getByIdTargetHistory: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}/target-history", "get">) => {
      const goal = await goalOf(init.path.id);
      const rows = (await goalLogTable(db).where("goalId").equals(goal.id).toArray()).filter((row) => row.kind === "TARGET").sort(newestFirst);
      return page(rows.map((row) => ({ id: row.id, goalId: row.goalId, revision: row.goalRevision, targetText: row.targetText, recordedAt: row.createdAt })), init.query as ListQuery);
    }),
  };

  const goals = {
    getById: guarded(async (init: RequestInitFor<"/api/v1/goals/{id}", "get">) => goalDto(await goalOf(init.path.id))),
    ...milestones,
    ...metrics,
    ...taskLinks,
    ...habitLinks,
    ...history,
  };

  // ── Life areas ────────────────────────────────────────────────────────
  const areaDto = (row: LifeAreaRow) => ({
    id: row.id,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: row.rev,
    createdAt: row.createdAt,
    updatedAt: iso(row.updatedAt),
    title: row.title,
    position: row.position,
    status: row.status,
  });
  const areaOf = async (id: string): Promise<LifeAreaRow> => {
    const row = await lifeAreasTable(db).get(id);
    if (!row) throw missing("life area");
    return row;
  };
  const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const cleanPosition = (value: unknown): number => {
    const position = Number(value);
    if (!Number.isInteger(position) || position < 0 || position > 9999) throw invalid("A position is 0-9999");
    return position;
  };
  const areaTables = () => [lifeAreasTable(db), goalsTable(db)];

  async function changeArea(id: string, header: Header, patch: { title?: string; position?: number; status?: "ACTIVE" | "ARCHIVED" }) {
    const expected = ifMatch(header);
    const title = patch.title === undefined ? undefined : cleanTitle(patch.title);
    const position = patch.position === undefined ? undefined : cleanPosition(patch.position);
    if (patch.status !== undefined && patch.status !== "ACTIVE" && patch.status !== "ARCHIVED") throw invalid("Bad status");
    return atomic(db, areaTables(), async (emit) => {
      const stored = await areaOf(id);
      if (stored.rev !== expected) throw stale();
      const status = patch.status ?? stored.status;
      const name = title ?? stored.title;
      if (status === "ACTIVE" && (await lifeAreasTable(db).toArray()).some((area) => area.id !== id && area.status === "ACTIVE" && sameTitle(area.title, name))) throw stale();
      const row: LifeAreaRow = { ...stored, title: name, position: position ?? stored.position, status, rev: stored.rev + 1, updatedAt: ctx.clock() };
      await lifeAreasTable(db).put(row);
      const { rev: _rev, updatedAt: _updatedAt, ...payload } = row;
      emit({ entityType: "lifeArea", entityId: id, op: "update", baseRev: stored.rev, payload });
      // A renamed area renames the label on its goals in the same transaction (one goal op each).
      if (title !== undefined && title !== stored.title) {
        for (const goal of await goalsTable(db).toArray()) {
          if (goal.area && sameTitle(goal.area, stored.title)) {
            const next = structuredClone(goal);
            next.area = title;
            await putGoal(db, ctx, emit, goal, next);
          }
        }
      }
      return areaDto(row);
    });
  }

  const lifeAreas = {
    getAll: guarded(async (init: RequestInitFor<"/api/v1/life-areas", "get"> = {}) => {
      const rows = (await lifeAreasTable(db).toArray()).sort((a, b) => a.position - b.position || Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1));
      return page(rows.map(areaDto), init.query as ListQuery);
    }),
    getById: guarded(async (init: RequestInitFor<"/api/v1/life-areas/{id}", "get">) => areaDto(await areaOf(init.path.id))),
    create: guarded(async (init: RequestInitFor<"/api/v1/life-areas", "post">) => {
      const body = init.body as { title: string; position?: number };
      const title = cleanTitle(body.title);
      const position = body.position === undefined ? 0 : cleanPosition(body.position);
      return atomic(db, areaTables(), async (emit) => {
        const all = await lifeAreasTable(db).toArray();
        if (all.some((area) => area.status === "ACTIVE" && sameTitle(area.title, title))) throw stale();
        const row: LifeAreaRow = { id: ctx.newId(), title, position, status: "ACTIVE", createdAt: ctx.now(), rev: 1, updatedAt: ctx.clock() };
        await lifeAreasTable(db).add(row);
        const { rev: _rev, updatedAt: _updatedAt, ...payload } = row;
        emit({ entityType: "lifeArea", entityId: row.id, op: "create", payload });
        return areaDto(row);
      });
    }),
    updateById: guarded(async (init: RequestInitFor<"/api/v1/life-areas/{id}", "patch">) => changeArea(init.path.id, init.header as Header, init.body as { title?: string; position?: number; status?: "ACTIVE" | "ARCHIVED" })),
    // DELETE archives (the area stays listed as archived, its goals keep the name), like the API.
    removeById: guarded(async (init: RequestInitFor<"/api/v1/life-areas/{id}", "delete">) => changeArea(init.path.id, init.header as Header, { status: "ARCHIVED" })),
  };

  // ── Habit catalog (the habit-link picker) ─────────────────────────────
  const habits = {
    getAll: guarded(async (init: RequestInitFor<"/api/v1/habits", "get"> = {}) => {
      const rows = (await habitsTable(db).toArray()).filter((habit) => !habit.archived).sort((a, b) => a.rank - b.rank);
      return page(rows.map((habit) => ({ id: habit.id, title: habit.title, revision: habit.rev })), init.query as ListQuery);
    }),
  };

  return { goals, lifeAreas, habits };
}
