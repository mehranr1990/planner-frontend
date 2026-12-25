import type { Goal, GoalLifecycle, GoalMeasure, Task } from "@/data/domain";
import { RepositoryError, type GoalInput, type GoalPatch, type GoalsRepository } from "@/data/repositories";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import type { TaskCouplingPart } from "../shared/coupling";
import { putTaskUpdate, tasksTable, toTask } from "../shared/task-rows";
import { checkDay, checkMeasure, milestoneShare } from "@/data/mock/mock-goals";
import { ensureLifeArea, finalizeGoal, goalTables, logGoal, putGoal, readGoal } from "./goals-store";
import { atomic, goalsTable, toGoal, type GoalMetricRow, type GoalRow } from "./rows";

/*
 * Local Goals (P11). Goals own their milestones (inside the goal row); tasks point at goals (Task.goalId), so
 * "linked tasks" is a read over the tasks table and a renamed goal copies `goalTitle` onto them in the SAME
 * transaction (one task update op each, plus the goal's own op). Rules mirror src/data/mock/mock-goals.ts.
 */

const LIFECYCLES: readonly GoalLifecycle[] = ["active", "completed", "archived"];

/** Goal links for the Tasks repository: the title a task copies when it links to a goal. */
export function createGoalsCouplingPart(): TaskCouplingPart {
  return {
    tableNames: ["captureGoals"],
    async resolveGoal(db, goalId) {
      const goal = await goalsTable(db).get(goalId);
      return goal ? { title: goal.title } : null;
    },
  };
}

export function createLocalGoalsRepository(db: LocalDb, ctx: LocalRepoContext): GoalsRepository {
  const table = () => goalsTable(db);

  /** One goal read + changed + stored inside the writing transaction (rev + 1, one update op). */
  async function change(id: string, apply: (goal: GoalRow, emit: EmitOp) => Promise<void> | void): Promise<Goal> {
    return atomic(db, goalTables(db), async (emit) => {
      const stored = await table().get(id);
      if (!stored) throw new RepositoryError("not-found", `No goal "${id}"`);
      const goal = structuredClone(stored);
      await apply(goal, emit);
      return toGoal(await putGoal(db, ctx, emit, stored, goal));
    });
  }

  /** The goal card's measure lives in its primary metric (so the management panel and the card never disagree). */
  function setPrimaryMetric(goal: GoalRow, measure: GoalMeasure | null | undefined): void {
    const metrics = goal.metrics ?? [];
    const at = metrics.findIndex((metric) => metric.primary);
    if (!measure) {
      if (at >= 0) metrics.splice(at, 1);
      if (goal.metrics || metrics.length) goal.metrics = metrics;
      return;
    }
    const now = ctx.now();
    const text = (value: number) => String(Math.round(value * 1e6) / 1e6);
    const next: GoalMetricRow = {
      ...(at >= 0 ? metrics[at]! : { id: ctx.newId(), title: goal.title, baseline: "0", contributes: true, weight: "1", createdAt: now }),
      unit: measure.unit.trim().slice(0, 30),
      target: text(measure.target),
      current: text(measure.current),
      primary: true,
      updatedAt: now,
    } as GoalMetricRow;
    if (at >= 0) metrics[at] = next;
    else metrics.unshift(next);
    goal.metrics = metrics;
  }

  function milestoneId(): string {
    return ctx.newId();
  }

  return {
    async list(lifecycle = "active") {
      const rows = await table().where("lifecycle").equals(lifecycle).toArray();
      rows.sort((a, b) => b.order - a.order);
      return Promise.all(rows.map(async (row) => toGoal(await readGoal(db, ctx, row))));
    },

    async get(id) {
      const row = await table().get(id);
      return row ? toGoal(await readGoal(db, ctx, row)) : null;
    },

    async create(input: GoalInput) {
      const title = input.title.trim();
      if (!title) throw new RepositoryError("invalid", "A goal needs a title");
      checkDay(input.dueDay);
      checkMeasure(input.measure);
      for (const item of input.milestones ?? []) {
        if (!item.title.trim()) throw new RepositoryError("invalid", "A milestone needs a title");
        checkDay(item.dueDay);
      }
      return atomic(db, goalTables(db), async (emit) => {
        const last = await table().orderBy("order").last();
        const goal: GoalRow = {
          order: (last?.order ?? 0) + 1,
          rev: 1,
          updatedAt: ctx.clock(), id: ctx.newId(), title, progress: 0, status: "on-track", nextStep: null, nextStepDay: null, lifecycle: "active" };
        if (input.area?.trim()) goal.area = input.area.trim();
        if (input.target?.trim()) goal.target = input.target.trim();
        if (input.dueDay) goal.dueDay = input.dueDay;
        if (input.measure) setPrimaryMetric(goal, input.measure);
        if (input.notes?.trim()) goal.notes = input.notes.trim();
        const milestones = (input.milestones ?? []).map((item) => ({ id: milestoneId(), title: item.title.trim(), dueDay: item.dueDay, doneDay: null }));
        if (milestones.length) goal.milestones = milestones;
        await finalizeGoal(db, ctx, goal);
        const row = goal;
        await table().add(row);
        emit({ entityType: "goal", entityId: row.id, op: "create", payload: toGoal(row) });
        // The goal's area becomes a Life area on first use (online client does the same), and a first target is the first history entry.
        await ensureLifeArea(db, ctx, emit, row.area);
        if (row.target) await logGoal(db, ctx, emit, row, { kind: "TARGET", targetText: row.target });
        return toGoal(row);
      });
    },

    async update(id, patch: GoalPatch) {
      if (patch.title !== undefined && !patch.title.trim()) throw new RepositoryError("invalid", "A goal needs a title");
      checkDay(patch.dueDay);
      checkMeasure(patch.measure);
      return change(id, async (goal, emit) => {
          const target = goal.target ?? null;
          if (patch.title !== undefined) {
            const title = patch.title.trim();
            goal.title = title;
            // Linked tasks follow the new name in this same transaction (read now, so a link made a moment ago is included).
            const now = ctx.clock();
            for (const row of (await tasksTable(db).toArray()).filter((task) => task.goalId === id && task.goalTitle !== title)) {
              await putTaskUpdate(db, row, { ...toTask(row), goalTitle: title }, now, emit);
            }
          }
          const text = (key: "area" | "target", value: string | null | undefined) => {
            if (value === undefined) return;
            if (value?.trim()) goal[key] = value.trim();
            else delete goal[key];
          };
          text("area", patch.area);
          text("target", patch.target);
          if (patch.dueDay !== undefined) goal.dueDay = patch.dueDay;
          if (patch.measure !== undefined) setPrimaryMetric(goal, patch.measure);
          if (patch.notes !== undefined) {
            if (patch.notes.trim()) goal.notes = patch.notes.trim();
            else delete goal.notes;
          }
          await finalizeGoal(db, ctx, goal);
          await ensureLifeArea(db, ctx, emit, patch.area);
          // The target text keeps a history: one entry per change (what the goal's "Target history" lists).
          if ((goal.target ?? null) !== target) await logGoal(db, ctx, emit, { ...goal, rev: goal.rev + 1 }, { kind: "TARGET", targetText: goal.target ?? null });
      });
    },

    async setLifecycle(id, lifecycle) {
      if (!LIFECYCLES.includes(lifecycle)) throw new RepositoryError("invalid", `Bad lifecycle "${lifecycle}"`);
      return change(id, async (goal) => {
        goal.lifecycle = lifecycle;
        if (lifecycle === "completed") {
          goal.completedDay ??= ctx.today();
          goal.progress = 1;
        } else {
          delete goal.completedDay;
          // Reopened: the card's own rule applies again (a managed goal goes back to its weighted share).
          if (goal.managed) await finalizeGoal(db, ctx, goal);
        }
      });
    },

    async addMilestone(goalId, input, index) {
      if (!input.title.trim()) throw new RepositoryError("invalid", "A milestone needs a title");
      checkDay(input.dueDay);
      return change(goalId, async (goal) => {
        const list = goal.milestones ?? [];
        const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, index));
        list.splice(at, 0, { id: milestoneId(), title: input.title.trim(), dueDay: input.dueDay, doneDay: null });
        goal.milestones = list;
        await finalizeGoal(db, ctx, goal);
      });
    },

    async setMilestoneDone(goalId, milestoneId, done) {
      return change(goalId, async (goal) => {
        const milestone = goal.milestones?.find((item) => item.id === milestoneId);
        if (!milestone) throw new RepositoryError("not-found", `No milestone "${milestoneId}"`);
        milestone.doneDay = done ? (milestone.doneDay ?? ctx.today()) : null;
        const share = milestoneShare(goal);
        goal.progress = done ? Math.max(goal.progress, share) : Math.min(goal.progress, share);
        await finalizeGoal(db, ctx, goal);
      });
    },

    async tasks(goalId) {
      if (!(await table().get(goalId))) throw new RepositoryError("not-found", `No goal "${goalId}"`);
      const linked: Task[] = (await tasksTable(db).toArray()).filter((row) => row.goalId === goalId).map(toTask);
      const rank = (task: Task) => (task.status === "done" ? 2 : task.date ? 0 : 1);
      linked.sort((a, b) => rank(a) - rank(b) || (a.date ?? "").localeCompare(b.date ?? "") || (a.time ?? "").localeCompare(b.time ?? ""));
      return linked;
    },
  };
}
