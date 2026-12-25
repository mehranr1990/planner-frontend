import type { Table } from "dexie";
import { refresh } from "@/data/mock/mock-goals";
import type { EmitOp, LocalDb } from "../../db";
import { habitsTable } from "../habits/rows";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { percentText, progressSources, weightedShare } from "./goals-progress";
import { goalLogTable, goalsTable, lifeAreasTable, toGoal, type GoalLogRow, type GoalRow, type LifeAreaRow } from "./rows";

/*
 * Pieces shared by the Goals repository and the goal-management / life-areas services: the tables a goal write must
 * declare, progress, the Life-area upsert and the append-only history. Everything here runs inside a writeAtomic
 * transaction that declares `goalTables(db)`.
 */
export const goalTables = (db: LocalDb): Table[] => [goalsTable(db), tasksTable(db), goalLogTable(db), lifeAreasTable(db), habitsTable(db)];

/** The goal card's `measure` follows its primary metric (the one the goal sheet edits), else the first contributing one. */
export function syncMeasure(goal: GoalRow): void {
  if (!goal.metrics) return;
  const primary = goal.metrics.find((metric) => metric.primary) ?? goal.metrics.find((metric) => metric.contributes) ?? goal.metrics[0];
  if (!primary) delete goal.measure;
  else goal.measure = { current: Number(primary.current), target: Number(primary.target), unit: primary.unit };
}

/** Progress of a managed goal (weighted share of its contributing sources). Completed goals stay at 100%. */
export async function managedProgress(db: LocalDb, goal: GoalRow, today: string): Promise<number> {
  return weightedShare(await progressSources(db, goal, today));
}

/** The summary fields (progress, next step) recomputed from the goal's own data, inside the writing transaction. */
export async function finalizeGoal(db: LocalDb, ctx: LocalRepoContext, goal: GoalRow): Promise<void> {
  syncMeasure(goal);
  refresh(goal);
  if (goal.managed && goal.lifecycle !== "completed") goal.progress = await managedProgress(db, goal, ctx.today());
}

/** The Life area with that title (case-insensitive, ACTIVE), created on first use like the online client; blank -> nothing. */
export async function ensureLifeArea(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, title: string | null | undefined): Promise<void> {
  const name = title?.trim();
  if (!name) return;
  const all = await lifeAreasTable(db).toArray();
  if (all.some((area) => area.status === "ACTIVE" && area.title.trim().toLowerCase() === name.toLowerCase())) return;
  const row: LifeAreaRow = {
    id: ctx.newId(),
    title: name,
    position: all.length ? Math.max(...all.map((area) => area.position)) + 1 : 0,
    status: "ACTIVE",
    createdAt: ctx.now(),
    rev: 1,
    updatedAt: ctx.clock(),
  };
  await lifeAreasTable(db).add(row);
  const { rev: _rev, updatedAt: _updatedAt, ...payload } = row;
  emit({ entityType: "lifeArea", entityId: row.id, op: "create", payload });
}

/** Appends one history row (review / snapshot / target text) and its create op. */
export async function logGoal(
  db: LocalDb,
  ctx: LocalRepoContext,
  emit: EmitOp,
  goal: GoalRow,
  entry: { kind: GoalLogRow["kind"]; reflection?: string | null; targetText?: string | null; sources?: GoalLogRow["sources"] },
): Promise<GoalLogRow> {
  const row: GoalLogRow = {
    id: ctx.newId(),
    goalId: goal.id,
    kind: entry.kind,
    reflection: entry.reflection ?? null,
    percentage: percentText(goal.progress),
    goalRevision: goal.rev,
    ...(entry.sources ? { sources: entry.sources } : {}),
    targetText: entry.targetText ?? null,
    createdAt: ctx.now(),
    rev: 1,
    updatedAt: ctx.clock(),
  };
  await goalLogTable(db).add(row);
  const { rev: _rev, updatedAt: _updatedAt, ...payload } = row;
  emit({ entityType: "goalLog", entityId: row.id, op: "create", payload });
  return row;
}

/** Stores `next` over `stored` (rev + 1, one goal update op) and returns the stored row. */
export async function putGoal(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, stored: GoalRow, next: GoalRow): Promise<GoalRow> {
  const row: GoalRow = { ...next, rev: stored.rev + 1, updatedAt: ctx.clock() };
  await goalsTable(db).put(row);
  emit({ entityType: "goal", entityId: row.id, op: "update", baseRev: stored.rev, payload: toGoal(row) });
  return row;
}

/** A goal as read: a managed goal's progress follows its linked tasks / habits (which change without a goal write). */
export async function readGoal(db: LocalDb, ctx: LocalRepoContext, row: GoalRow): Promise<GoalRow> {
  if (!row.managed || row.lifecycle === "completed") return row;
  return { ...row, progress: await managedProgress(db, row, ctx.today()) };
}
