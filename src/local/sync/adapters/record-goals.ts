/*
 * The CLIENT_RECORD kinds of a goal and its history.
 *  GOAL      order, completion day, primary metric of a weighted goal, metric order, a milestone's next action and own
 *            completion day, and the task links the server refuses (a repeating task or a Project task).
 *  GOAL_LOG  progress snapshots and target-text history made on a device.
 * GOAL_TARGET (pull only) is the server's own target-text history, written into the same local history.
 */
import { dayOfInstant } from "@/lib/dates/clock-time";
import type { LocalDb, OutboxRecord } from "../../db";
import { finalizeGoal } from "../../repos/capture/goals-store";
import { goalLogTable, goalsTable, type GoalLogRow, type GoalRow } from "../../repos/capture/rows";
import { makeRepoContext } from "../../repos/shared/context";
import { tasksTable, type TaskRow } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { idsTable, recordsTable } from "../tables";
import type { AdapterCtx, EntityAdapter, Fields, Ref } from "../types";
import type { RecordKind } from "./client-record";
import { WAIT, isProjectTask, recordOf } from "./task-links";

type ServerGoal = { status?: string; milestones?: { id: string; completedAt?: string | null }[]; taskLinks?: { taskId: string }[] } | null | undefined;
type Link = { taskId: string; projectId: string | null; weight: string; contributes: boolean };
type Milestone = { id: string; nextAction?: string | null; doneDay?: string | null; serverDoneDay?: string | null };

async function serverGoal(ctx: AdapterCtx, goalId: string): Promise<ServerGoal> {
  const record = await recordOf(ctx.db, "GOAL", goalId);
  return (record?.shadow && !record.shadow.deleted ? record.shadow.data : record?.baseData) as ServerGoal;
}

/** A link the server's goal cannot hold (and does not): it lives in the goal's private record. */
export async function isPrivateLink(ctx: AdapterCtx, goalId: string, task: TaskRow): Promise<boolean> {
  if (await isProjectTask(ctx.db, task.id, task)) return true;
  if (!(await ctx.db.table("taskRecurrences").where("taskId").equals(task.id).count())) return false;
  const base = (await recordOf(ctx.db, "GOAL", goalId))?.base as { taskLinks?: { taskId: string }[] } | null | undefined;
  const id = await ctx.serverId("TASK", task.id);
  return !base?.taskLinks?.some((link) => link.taskId === id);
}

async function linkedRows(ctx: AdapterCtx, row: GoalRow): Promise<TaskRow[]> {
  const out = (await tasksTable(ctx.db).toArray()).filter((task) => task.goalId === row.id);
  for (const [id, meta] of Object.entries(row.taskLinks ?? {})) {
    if (!(meta as { shared?: boolean }).shared || out.some((task) => task.id === id)) continue;
    const task = await tasksTable(ctx.db).get(id);
    if (task) out.push(task);
  }
  return out;
}

async function localTask(ctx: AdapterCtx, link: Link): Promise<TaskRow | undefined> {
  return tasksTable(ctx.db).get(await ctx.localId(link.projectId ? "PROJECT_TASK" : "TASK", link.taskId));
}
/** The task of a link is gone for good (as opposed to not arrived yet). */
async function deletedTask(ctx: AdapterCtx, link: Link): Promise<boolean> {
  const type = link.projectId ? "PROJECT_TASK" : "TASK";
  const local = await ctx.localId(type, link.taskId);
  if (await ctx.db.table(link.projectId ? "projectTaskTombstones" : "tombstones").get(local)) return true;
  return !!(await recordsTable(ctx.db).get(joinKey(type, link.taskId)))?.deleted;
}

const GOAL = ["order", "completedDay", "primaryMetricId", "metricOrder", "milestones", "taskLinks"] as const;

export const goalRecordKind: RecordKind = {
  kind: "GOAL",
  tables: ["captureGoals", "captureGoalLog", "tasks", "habits", "captureLifeAreas", "taskRecurrences", "projectTasks", "projectTaskTombstones"],
  shape: GOAL,
  important: ["completedDay", "primaryMetricId", "milestones", "taskLinks"],
  outbox: {
    goal: (op) => [op.entityId],
    // The task form links and unlinks a task without writing the goal.
    async task(op: OutboxRecord, db: LocalDb) {
      const ids = new Set<string>();
      const goalId = (await tasksTable(db).get(op.entityId))?.goalId;
      if (goalId) ids.add(goalId);
      const mapped = await idsTable(db).get(joinKey("TASK", op.entityId));
      const serverId = mapped ? mapped.server.slice("TASK|".length) : op.entityId.toLowerCase();
      for (const record of await recordsTable(db).where("localKey").startsWith(joinKey("CLIENT_RECORD", "GOAL/")).toArray())
        if ((record.base as { taskLinks?: Link[] } | null)?.taskLinks?.some((link) => link.taskId === serverId)) ids.add(record.localId.slice("GOAL/".length));
      return [...ids];
    },
  },
  keys: async (ctx) => (await goalsTable(ctx.db).toCollection().primaryKeys()) as string[],
  key: (ctx, target) => ctx.serverId("GOAL", target),
  target: (ctx, key) => ctx.localId("GOAL", key),
  async read(ctx, { target, base }) {
    const row = await goalsTable(ctx.db).get(target);
    if (!row) return base ? { fields: base } : null;
    const server = await serverGoal(ctx, target);
    const requires: Ref[] = [{ type: "GOAL", localId: target }];
    const agreed = (base?.milestones ?? []) as Milestone[];
    const milestones: Milestone[] = [];
    for (const m of row.milestones ?? []) {
      const id = await ctx.serverId("GOAL_MILESTONE", m.id);
      const stamp = server?.milestones?.find((theirs) => theirs.id === id)?.completedAt;
      const serverDay = stamp ? dayOfInstant(stamp) : null;
      const entry: Milestone = { id };
      if (m.nextAction) entry.nextAction = m.nextAction;
      const before = agreed.find((other) => other.id === id);
      // Reopened and reached again elsewhere: the old day is over.
      const stale = before?.doneDay === m.doneDay && !!before?.serverDoneDay && !!serverDay && before.serverDoneDay !== serverDay;
      if (m.doneDay && m.doneDay !== serverDay && !stale) {
        entry.doneDay = m.doneDay;
        if (serverDay) entry.serverDoneDay = serverDay;
        else requires.push(WAIT(target));
      }
      if (Object.keys(entry).length > 1) milestones.push(entry);
    }
    const taskLinks: Link[] = [];
    for (const task of await linkedRows(ctx, row)) {
      if (!(await isPrivateLink(ctx, target, task))) continue;
      const project = await isProjectTask(ctx.db, task.id, task);
      const meta = row.taskLinks?.[task.id];
      const local = (task as { projectTaskId?: string }).projectTaskId ?? task.id;
      const projectLocal = project ? ((await ctx.db.table("projectTasks").get(local)) as { projectId?: string } | undefined)?.projectId : undefined;
      if (project && !projectLocal) continue;
      const type = project ? "PROJECT_TASK" : "TASK";
      taskLinks.push({ taskId: await ctx.serverId(type, local), projectId: projectLocal ? await ctx.serverId("PROJECT", projectLocal) : null, weight: meta?.weight ?? "1", contributes: meta?.contributes ?? false });
      requires.push({ type, localId: local });
    }
    // A link of a task that is not on this device is still the goal's.
    for (const link of (base?.taskLinks ?? []) as Link[]) if (!taskLinks.some((l) => l.taskId === link.taskId) && !(await localTask(ctx, link))) taskLinks.push(link);
    const primary = row.managed ? row.metrics?.find((metric) => metric.primary) : undefined;
    const metricOrder: string[] = [];
    if ((row.metrics?.length ?? 0) > 1) for (const metric of row.metrics!) metricOrder.push(await ctx.serverId("GOAL_METRIC", metric.id));
    const byId = <T>(list: T[], key: (item: T) => string) => (list.length ? [...list].sort((a, b) => key(a).localeCompare(key(b))) : null);
    return {
      fields: {
        order: row.order,
        completedDay: row.completedDay ?? null,
        primaryMetricId: primary ? await ctx.serverId("GOAL_METRIC", primary.id) : null,
        metricOrder: metricOrder.length ? metricOrder : null,
        milestones: byId(milestones, (m) => m.id),
        taskLinks: byId(taskLinks, (l) => l.taskId),
      },
      requires,
    };
  },
  async write(ctx, { target }, fields: Fields) {
    const stored = await goalsTable(ctx.db).get(target);
    if (!stored) return false;
    const goal = structuredClone(stored);
    const server = await serverGoal(ctx, target);
    if (typeof fields.order === "number") goal.order = fields.order;
    if (typeof fields.completedDay === "string") {
      // The completion itself has not arrived yet.
      if (goal.lifecycle !== "completed" && server?.status === "COMPLETED") return false;
      if (goal.lifecycle === "completed") goal.completedDay = fields.completedDay;
    }
    const entries = (fields.milestones ?? []) as Milestone[];
    const known = new Set<string>();
    for (const m of goal.milestones ?? []) {
      const id = await ctx.serverId("GOAL_MILESTONE", m.id);
      const entry = entries.find((other) => other.id === id);
      known.add(id);
      if (entry?.nextAction) m.nextAction = entry.nextAction;
      else delete m.nextAction;
      if (!entry?.doneDay || m.doneDay === null) continue;
      const stamp = server?.milestones?.find((theirs) => theirs.id === id)?.completedAt;
      if (!entry.serverDoneDay || (stamp && entry.serverDoneDay === dayOfInstant(stamp))) m.doneDay = entry.doneDay;
    }
    // Wait only for a milestone the server still has: one removed online leaves a stale entry behind.
    if (entries.some((entry) => !known.has(entry.id) && server?.milestones?.some((theirs) => theirs.id === entry.id))) return false;
    if (goal.metrics) {
      const order = (fields.metricOrder ?? []) as string[];
      const ids = new Map<string, string>();
      for (const metric of goal.metrics) ids.set(metric.id, await ctx.serverId("GOAL_METRIC", metric.id));
      const at = (id: string) => {
        const index = order.indexOf(ids.get(id)!);
        return index < 0 ? order.length : index;
      };
      goal.metrics.sort((a, b) => at(a.id) - at(b.id));
      if (goal.managed)
        for (const metric of goal.metrics) {
          if (ids.get(metric.id) === fields.primaryMetricId) metric.primary = true;
          else delete metric.primary;
        }
    }
    const wanted = new Map<string, { task: TaskRow; link: Link }>();
    for (const link of (fields.taskLinks ?? []) as Link[]) {
      const task = await localTask(ctx, link);
      if (task) wanted.set(task.id, { task, link });
      // Projects are pulled after this record: writing without the link would later unlink it everywhere.
      else if (!(await deletedTask(ctx, link))) return false;
    }
    const now = new Date(ctx.now()).toISOString();
    for (const task of await linkedRows(ctx, stored)) {
      if (wanted.has(task.id) || !(await isPrivateLink(ctx, target, task))) continue;
      const next = { ...task };
      delete next.goalId;
      delete next.goalTitle;
      await tasksTable(ctx.db).put(next);
      delete goal.taskLinks?.[task.id];
    }
    for (const [taskId, { task, link }] of wanted) {
      // A plain link is the task row alone.
      if (goal.taskLinks?.[taskId] || link.contributes || link.weight !== "1") goal.taskLinks = { ...goal.taskLinks, [taskId]: { sourceRevision: 1, createdAt: now, updatedAt: now, ...goal.taskLinks?.[taskId], weight: link.weight, contributes: link.contributes } };
      if (task.goalId !== target || task.goalTitle !== goal.title) await tasksTable(ctx.db).put({ ...task, goalId: target, goalTitle: goal.title });
    }
    if (goal.taskLinks && !Object.keys(goal.taskLinks).length) delete goal.taskLinks;
    await finalizeGoal(ctx.db, makeRepoContext(), goal);
    if (!same(goal, stored)) await goalsTable(ctx.db).put({ ...goal, rev: stored.rev + 1, updatedAt: ctx.now() });
  },
};

// ── history ────────────────────────────────────────────────────────────────────────────────────────────────────

const LOG = ["kind", "reflection", "percentage", "goalRevision", "sources", "targetText", "createdAt"] as const;

/** A history row the server made itself keeps the server's id. */
async function fromServer(db: LocalDb, id: string): Promise<boolean> {
  const record = await recordOf(db, "GOAL_TARGET", id);
  return !!record && record.id === id;
}
type ServerReview = { createdAt?: string; snapshot?: { percentage?: string; goalRevision?: number } } | null | undefined;
/** The server's review carries its own time and figures: this device's differ. */
async function ownFigures(ctx: AdapterCtx, row: GoalLogRow): Promise<boolean> {
  const record = await recordOf(ctx.db, "GOAL_REVIEW", row.id);
  const theirs = (record?.shadow && !record.shadow.deleted ? record.shadow.data : record?.baseData) as ServerReview;
  // Not on the server yet: told once it is.
  if (!record?.rev || !theirs) return true;
  const percentage = Number(theirs.snapshot?.percentage ?? 0).toFixed(2);
  const revision = theirs.snapshot?.goalRevision;
  return !(Math.abs(Date.parse(row.createdAt) - Date.parse(theirs.createdAt ?? "")) < 1000) || row.percentage !== percentage || (revision !== undefined && row.goalRevision !== revision);
}
/** Snapshots and target texts made on a device; a written review itself is GOAL_REVIEW's, its own time and figures are told here. */
async function ownHistory(ctx: AdapterCtx, row: GoalLogRow): Promise<boolean> {
  if (row.kind === "REVIEW") return ownFigures(ctx, row);
  if (row.kind === "SNAPSHOT") return !(await ctx.rev("GOAL_REVIEW", row.id));
  return !(await fromServer(ctx.db, row.id));
}

export const goalLogRecordKind: RecordKind = {
  kind: "GOAL_LOG",
  tables: ["captureGoalLog", "captureGoals", "syncRecords", "syncIds"],
  list: true,
  shape: LOG,
  important: [],
  outbox: {
    goalLog: async (op, db) => {
      const row = await goalLogTable(db).get(op.entityId);
      return row ? [`${row.goalId}/${row.id}`] : [];
    },
  },
  async keys(ctx) {
    const out: string[] = [];
    // A review is named by the server's id of it, so both devices name one record.
    for (const row of await goalLogTable(ctx.db).toArray()) if (await ownHistory(ctx, row)) out.push(`${row.goalId}/${row.kind === "REVIEW" ? await ctx.serverId("GOAL_REVIEW", row.id) : row.id}`);
    return out;
  },
  key: (ctx, target) => ctx.serverId("GOAL", target),
  target: (ctx, key) => ctx.localId("GOAL", key),
  async read(ctx, { target, slot, base }) {
    const row = (await goalLogTable(ctx.db).get(slot)) ?? (await goalLogTable(ctx.db).get(await ctx.localId("GOAL_REVIEW", slot)));
    if (!row) return base ? { fields: base } : null;
    if (!(await ownHistory(ctx, row))) return base ? { fields: base } : null;
    return {
      fields: { kind: row.kind, reflection: row.reflection, percentage: row.percentage, goalRevision: row.goalRevision, sources: row.sources ?? null, targetText: row.targetText, createdAt: row.createdAt },
      requires: [{ type: "GOAL", localId: target }, ...(row.kind === "REVIEW" ? [{ type: "GOAL_REVIEW", localId: row.id }] : [])],
    };
  },
  // The server wants the empty texts named.
  value: ({ sources, ...rest }) => ({ ...rest, ...(sources ? { sources } : {}) }),
  async write(ctx, { target, slot }, fields) {
    if (!(await goalsTable(ctx.db).get(target))) return false;
    const table = goalLogTable(ctx.db);
    if (fields.kind === "REVIEW") {
      const row = await table.get(await ctx.localId("GOAL_REVIEW", slot));
      // The review itself has not arrived yet.
      if (!row) return false;
      const { createdAt, percentage, goalRevision, sources } = fields as unknown as GoalLogRow;
      const next = { ...row, createdAt, percentage, goalRevision, ...(sources ? { sources } : {}) };
      if (!same(next, row)) await table.put(next);
      return;
    }
    if (await table.get(slot)) return;
    if (fields.kind === "TARGET") {
      // The server's copy of this very text arrived first: the device's own row takes its place.
      for (const other of await table.where("goalId").equals(target).toArray()) {
        if (other.kind !== "TARGET" || other.targetText !== fields.targetText || !(await fromServer(ctx.db, other.id))) continue;
        const record = (await recordOf(ctx.db, "GOAL_TARGET", other.id))!;
        await recordsTable(ctx.db).put({ ...record, localId: slot, localKey: joinKey("GOAL_TARGET", slot) });
        await idsTable(ctx.db).put({ key: joinKey("GOAL_TARGET", slot), server: record.key });
        await table.delete(other.id);
        break;
      }
    }
    const { sources, ...rest } = fields;
    await table.put({ ...(rest as unknown as GoalLogRow), ...(sources ? { sources: sources as GoalLogRow["sources"] } : {}), id: slot, goalId: target, rev: 1, updatedAt: Date.parse(fields.createdAt as string) });
  },
  // Removing what was told about a review leaves the review.
  remove: async (ctx, { slot }) => {
    if ((await goalLogTable(ctx.db).get(slot))?.kind !== "REVIEW") await goalLogTable(ctx.db).delete(slot);
  },
};

type ServerTarget = { goalId: string; revision: number; targetText: string | null; createdAt: string };

export const goalTargetAdapter: EntityAdapter<Record<string, never>> = {
  type: "GOAL_TARGET",
  order: 27,
  space: "personal",
  tables: ["captureGoalLog", "captureGoals", "syncRecords", "syncIds"],
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  async read(ctx, localId) {
    return (await recordOf(ctx.db, "GOAL_TARGET", localId))?.base ? { fields: {} } : null;
  },
  /** The row this device wrote the same text in, when the server's version is that write coming back. */
  async localIdOf(ctx, _serverId, data) {
    const value = data as ServerTarget | null;
    if (!value) return null;
    const goalId = await ctx.localId("GOAL", value.goalId);
    for (const row of await goalLogTable(ctx.db).where("goalId").equals(goalId).toArray())
      if (row.kind === "TARGET" && row.targetText === value.targetText && !(await recordOf(ctx.db, "GOAL_TARGET", row.id))) return row.id;
    return null;
  },
  toFields: () => ({}),
  command: () => null,
  async write(ctx, { localId, data }) {
    const value = data as ServerTarget;
    const goalId = await ctx.localId("GOAL", value.goalId);
    if (!(await goalsTable(ctx.db).get(goalId))) return false;
    if (await goalLogTable(ctx.db).get(localId)) return;
    await goalLogTable(ctx.db).put({ id: localId, goalId, kind: "TARGET", reflection: null, percentage: "0.00", goalRevision: value.revision, targetText: value.targetText, createdAt: value.createdAt, rev: 1, updatedAt: Date.parse(value.createdAt) });
  },
  remove: async () => {},
};

export const goalRecordKinds: readonly RecordKind[] = [goalRecordKind, goalLogRecordKind];
