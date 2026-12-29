/*
 * LIFE_AREA, GOAL (milestones, metrics, task and habit links) and GOAL_REVIEW. Order, own days, next actions, history
 * and the links the server refuses are the goal's private records (record-goals.ts).
 */
import { refillRecords } from "./client-record";
import { goalLogRecordKind } from "./record-goals";
import { dayOfInstant } from "@/lib/dates/clock-time";
import { makeRepoContext } from "../../repos/shared/context";
import { finalizeGoal } from "../../repos/capture/goals-store";
import { goalLogTable, goalsTable, lifeAreasTable, type GoalLogRow, type GoalMetricRow, type GoalMilestoneRow, type GoalRow, type LifeAreaRow } from "../../repos/capture/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { isPrivateLink } from "./record-goals";
import { same } from "../merge";
import { idsTable, opsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter } from "../types";

type AreaFields = { title: string; position: number; status: string };

export const lifeAreaAdapter: EntityAdapter<AreaFields> = {
  type: "LIFE_AREA",
  order: 10,
  space: "personal",
  tables: ["captureLifeAreas"],
  important: ["title"],
  text: [],
  outbox: { lifeArea: (op) => [op.entityId] },
  // Goals name their area by title, so dropping the duplicate row is enough.
  merge: async (ctx, from) => void (await lifeAreasTable(ctx.db).delete(from)),
  listLocal: async (ctx) => (await lifeAreasTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await lifeAreasTable(ctx.db).get(localId);
    return row ? { fields: { title: row.title.trim(), position: row.position, status: row.status } } : null;
  },
  toFields(_ctx, data) {
    const area = data as AreaFields;
    return { title: area.title, position: area.position, status: area.status };
  },
  command(_ctx, { desired, server }) {
    if (!desired) return null;
    if (!server) return { operation: "LIFE_AREA_CREATE", baseRevision: 0, body: { title: desired.title, position: desired.position } };
    const body = changed(desired, server);
    return body ? { operation: "LIFE_AREA_PATCH", body } : null;
  },
  async write(ctx, { localId, fields }) {
    const stored = await lifeAreasTable(ctx.db).get(localId);
    const row: LifeAreaRow = {
      createdAt: new Date(ctx.now()).toISOString(),
      ...stored,
      id: localId,
      title: fields.title,
      position: fields.position,
      status: fields.status as LifeAreaRow["status"],
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    };
    await lifeAreasTable(ctx.db).put(row);
  },
  async remove(ctx, localId) {
    await lifeAreasTable(ctx.db).delete(localId);
  },
};

export function changed<T extends Record<string, unknown>>(desired: T, server: T, skip: string[] = []): Partial<T> | null {
  const body = Object.fromEntries(Object.entries(desired).filter(([key, value]) => !skip.includes(key) && !same(value, server[key]))) as Partial<T>;
  return Object.keys(body).length ? body : null;
}

type Milestone = { id: string; title: string; targetDate: string | null; done: boolean; position: number; contributes: boolean; weight: string };
type Metric = { id: string; title: string; unit: string; baseline: string; target: string; current: string; contributes: boolean; weight: string };
type TaskLink = { taskId: string; contributes: boolean; weight: string };
type HabitLink = { habitId: string; contributes: boolean; weight: string; from: string; to: string };
type Mode = "MANUAL" | "METRIC" | "WEIGHTED";
type GoalFields = {
  title: string;
  description: string | null;
  targetText: string | null;
  targetDate: string | null;
  status: "ACTIVE" | "COMPLETED" | "ABANDONED";
  lifeAreaId: string | null;
  /** WEIGHTED = the management panel owns progress; METRIC = the primary metric does. */
  mode: Mode;
  /** 0-100, only for MANUAL goals (otherwise progress is derived). */
  manualProgress: string | null;
  metricId: string | null;
  /** Sorted by id; `position` carries the list order. */
  milestones: Milestone[];
  /** Sorted by id; the local list order is kept, not synced. */
  metrics: Metric[];
  taskLinks: TaskLink[];
  habitLinks: HabitLink[];
};

/** The server's decimal form (no trailing zeros), so both sides compare equal. */
function decimal(value: string): string {
  const out = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  return out === "-0" ? "0" : out;
}

/** The online client's mapping: active = PLANNED / ACTIVE / PAUSED. */
const STATUS = { active: "ACTIVE", completed: "COMPLETED", archived: "ABANDONED" } as const;
const sortBy = <T>(list: T[], key: (item: T) => string): T[] => list.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
const SCALARS = ["title", "description", "targetText", "targetDate", "status", "lifeAreaId"] as const;
const scalars = (fields: GoalFields) => Object.fromEntries(SCALARS.map((key) => [key, fields[key]]));

async function areaByTitle(ctx: AdapterCtx, title: string | undefined): Promise<LifeAreaRow | undefined> {
  const name = title?.trim().toLowerCase();
  if (!name) return undefined;
  const all = await lifeAreasTable(ctx.db).toArray();
  return all.find((a) => a.status === "ACTIVE" && a.title.trim().toLowerCase() === name) ?? all.find((a) => a.title.trim().toLowerCase() === name);
}

/** The tasks linked to a goal: the link IS the task's `goalId` (Project tasks belong to their Project). */
const linkedTasks = async (ctx: AdapterCtx, goalId: string) =>
  (await tasksTable(ctx.db).toArray()).filter((task) => task.goalId === goalId && task.scope === "personal" && !(task as { projectTaskId?: string }).projectTaskId);

/**
 * The cloud may link one task to several goals; a task row names one. The goals that do not hold the row keep the link
 * under this mark, so it is never read as unlinked here.
 */
type LinkMeta = NonNullable<GoalRow["taskLinks"]>[string] & { shared?: boolean };

async function goalTaskRows(ctx: AdapterCtx, row: GoalRow) {
  const tasks = await linkedTasks(ctx, row.id);
  for (const [taskId, meta] of Object.entries(row.taskLinks ?? {})) {
    if (!(meta as LinkMeta).shared || tasks.some((task) => task.id === taskId)) continue;
    const task = await tasksTable(ctx.db).get(taskId);
    if (task) tasks.push(task);
  }
  return tasks;
}

type ServerLink = { id: string; selectedSourceRevision?: number; createdAt?: string; updatedAt?: string };
type ServerGoal = {
  title: string;
  description: string | null;
  targetText: string | null;
  targetDate: string | null;
  status: string;
  lifeAreaId: string | null;
  progressMode?: Mode;
  manualProgress?: string;
  metricId?: string | null;
  milestones: { id: string; title: string; targetDate: string | null; status: string; position?: number; createdAt?: string; completedAt?: string | null; contributes?: boolean; weight?: string }[];
  metrics?: (Metric & { createdAt?: string; updatedAt?: string })[];
  taskLinks?: (TaskLink & ServerLink)[];
  habitLinks?: (HabitLink & ServerLink)[];
};

/** First difference of one child collection, per kind of command. */
function childStep<T>(mine: T[], theirs: T[], key: (item: T) => string): { add?: T; patch?: T; remove?: T } {
  const server = new Map(theirs.map((item) => [key(item), item]));
  const local = new Set(mine.map(key));
  return {
    remove: theirs.find((item) => !local.has(key(item))),
    patch: mine.find((item) => server.has(key(item)) && !same(item, server.get(key(item)))),
    add: mine.find((item) => !server.has(key(item))),
  };
}

export const goalAdapter: EntityAdapter<GoalFields> = {
  type: "GOAL",
  version: 3,
  order: 20,
  space: "personal",
  tables: ["captureGoals", "tasks", "captureGoalLog", "captureLifeAreas", "habits", "taskRecurrences", "projectTasks", "projectTaskTombstones"],
  important: ["title", "status", "targetDate", "targetText", "mode", "metricId", "milestones", "metrics", "taskLinks", "habitLinks"],
  text: ["description"],
  outbox: {
    goal: (op) => [op.entityId],
    // The task form links and unlinks a task without writing the goal: the goals it is in now, and was in.
    async task(op, db) {
      const ids = new Set<string>();
      const goalId = (await tasksTable(db).get(op.entityId))?.goalId;
      if (goalId) ids.add(goalId);
      const mapped = await idsTable(db).get(joinKey("TASK", op.entityId));
      const serverId = mapped ? mapped.server.slice("TASK|".length) : op.entityId.toLowerCase();
      for (const record of await recordsTable(db).where("type").equals("GOAL").toArray())
        if ((record.base as GoalFields | null)?.taskLinks?.some((link) => link.taskId === serverId)) ids.add(record.localId);
      return [...ids];
    },
  },
  listLocal: async (ctx) => (await goalsTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await goalsTable(ctx.db).get(localId);
    if (!row) return null;
    const area = await areaByTitle(ctx, row.area);
    const milestones: Milestone[] = [];
    for (const [position, m] of (row.milestones ?? []).entries())
      milestones.push({
        id: await ctx.serverId("GOAL_MILESTONE", m.id),
        title: m.title.trim(),
        targetDate: m.dueDay ?? null,
        done: m.doneDay !== null,
        position,
        contributes: m.contributes ?? true,
        weight: decimal(m.weight ?? "1"),
      });
    const metrics: Metric[] = [];
    for (const m of row.metrics ?? [])
      metrics.push({
        id: await ctx.serverId("GOAL_METRIC", m.id),
        title: m.title.trim(),
        unit: m.unit.trim(),
        baseline: decimal(m.baseline),
        target: decimal(m.target),
        current: decimal(m.current),
        contributes: m.contributes,
        weight: decimal(m.weight),
      });
    const taskLinks: TaskLink[] = [];
    const sources: { type: string; localId: string }[] = [];
    for (const task of await goalTaskRows(ctx, row)) {
      if (await isPrivateLink(ctx, localId, task)) continue;
      const meta = row.taskLinks?.[task.id];
      taskLinks.push({ taskId: await ctx.serverId("TASK", task.id), contributes: meta?.contributes ?? false, weight: decimal(meta?.weight ?? "1") });
      sources.push({ type: "TASK", localId: task.id });
    }
    const habitLinks: HabitLink[] = [];
    for (const link of row.habitLinks ?? []) {
      habitLinks.push({ habitId: await ctx.serverId("HABIT", link.habitId), contributes: link.contributes, weight: decimal(link.weight), from: link.from, to: link.to });
      sources.push({ type: "HABIT", localId: link.habitId });
    }
    const primary = row.metrics?.find((metric) => metric.primary);
    const mode: Mode = row.managed ? "WEIGHTED" : primary ? "METRIC" : "MANUAL";
    const fields: GoalFields = {
      title: row.title.trim(),
      description: row.notes?.trim() || null,
      targetText: row.target?.trim() || null,
      targetDate: row.dueDay ?? null,
      status: STATUS[row.lifecycle],
      lifeAreaId: area ? await ctx.serverId("LIFE_AREA", area.id) : null,
      mode,
      // With metrics the card computes the progress itself.
      manualProgress: mode === "MANUAL" && !metrics.length ? decimal((Math.round(row.progress * 10000) / 100).toFixed(2)) : null,
      metricId: mode === "METRIC" ? await ctx.serverId("GOAL_METRIC", primary!.id) : null,
      milestones: sortBy(milestones, (m) => m.id),
      metrics: sortBy(metrics, (m) => m.id),
      taskLinks: sortBy(taskLinks, (l) => l.taskId),
      habitLinks: sortBy(habitLinks, (l) => l.habitId),
    };
    const requires = area ? [{ type: "LIFE_AREA", localId: area.id }] : [];
    // `requires` holds back every command, and a task may itself wait for this goal: links only hold the goal back
    // once it is on the server and nothing but the links is left to send.
    const record = await recordsTable(ctx.db).where("localKey").equals(joinKey("GOAL", localId)).first();
    if (record?.rev) {
      const server = record.shadow && !record.shadow.deleted ? await goalAdapter.toFields(ctx, record.shadow.data) : (record.base as GoalFields | null);
      const rest = (value: GoalFields) => {
        const { taskLinks: _tasks, habitLinks: _habits, ...other } = value;
        return other;
      };
      if (server && same(rest(fields), rest(server))) requires.push(...sources);
    }
    return { fields, requires };
  },
  toFields(_ctx, data) {
    const goal = data as ServerGoal;
    const mode = goal.progressMode ?? "MANUAL";
    // Positions made online can repeat: the rank is what orders the list.
    const ordered = [...goal.milestones].sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id));
    return {
      title: goal.title,
      description: goal.description?.trim() || null,
      targetText: goal.targetText ?? null,
      targetDate: goal.targetDate,
      status: goal.status === "COMPLETED" ? "COMPLETED" : goal.status === "ABANDONED" ? "ABANDONED" : "ACTIVE",
      lifeAreaId: goal.lifeAreaId,
      mode,
      manualProgress: mode === "MANUAL" && !goal.metrics?.length ? decimal(goal.manualProgress ?? "0") : null,
      metricId: goal.metricId ?? null,
      milestones: sortBy(
        ordered.map((m, position) => ({ id: m.id, title: m.title, targetDate: m.targetDate, done: m.status === "COMPLETED", position, contributes: m.contributes ?? false, weight: decimal(m.weight ?? "1") })),
        (m) => m.id,
      ),
      metrics: sortBy(
        (goal.metrics ?? []).map((m) => ({ id: m.id, title: m.title, unit: m.unit, baseline: decimal(m.baseline), target: decimal(m.target), current: decimal(m.current), contributes: m.contributes, weight: decimal(m.weight) })),
        (m) => m.id,
      ),
      taskLinks: sortBy((goal.taskLinks ?? []).map((l) => ({ taskId: l.taskId, contributes: l.contributes, weight: decimal(l.weight) })), (l) => l.taskId),
      habitLinks: sortBy((goal.habitLinks ?? []).map((l) => ({ habitId: l.habitId, contributes: l.contributes, weight: decimal(l.weight), from: l.from, to: l.to })), (l) => l.habitId),
    };
  },
  async command(ctx, { id, desired, server, serverData }): Promise<Command | null> {
    if (!desired) return null; // goals are archived, never deleted
    const progress = desired.manualProgress === null ? {} : { manualProgress: desired.manualProgress };
    if (!server) {
      const year = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
      return {
        operation: "GOAL_CREATE",
        baseRevision: 0,
        body: {
          ...scalars(desired),
          // A metric can only be chosen once it exists.
          progressMode: desired.mode === "METRIC" ? "MANUAL" : desired.mode,
          ...progress,
          horizon: desired.targetDate && desired.targetDate <= year ? "SHORT_TERM" : "LONG_TERM",
        },
      };
    }
    const patch = (body: unknown): Command => ({ operation: "GOAL_PATCH", body });
    const child = (operation: string, resourceId: string | null, body: unknown): Command => ({ operation, parentId: id, resourceId, body });
    const body = changed(scalars(desired), scalars(server));
    if (body) return patch(body);
    // Leave METRIC before its metric goes away (the server refuses to remove a metric in use).
    if (server.metricId && (desired.mode !== "METRIC" || !desired.metrics.some((m) => m.id === server.metricId)))
      return patch({ progressMode: desired.mode === "METRIC" ? "MANUAL" : desired.mode, metricId: null, ...progress });

    const metrics = childStep(desired.metrics, server.metrics, (m) => m.id);
    const metricBody = ({ id: _id, ...rest }: Metric) => rest;
    if (metrics.add) return child("GOAL_METRIC_ADD", metrics.add.id, metricBody(metrics.add));
    if (metrics.patch) return child("GOAL_METRIC_PATCH", metrics.patch.id, metricBody(metrics.patch));
    if (metrics.remove) return child("GOAL_METRIC_REMOVE", metrics.remove.id, {});
    if (desired.mode !== server.mode || desired.metricId !== server.metricId || desired.manualProgress !== server.manualProgress)
      return patch({ progressMode: desired.mode, metricId: desired.metricId, ...progress });

    const data = serverData as ServerGoal;
    // The server stores positions as sent and does not renumber: compare those, not the rank, so reorders converge.
    const stored = server.milestones.map((m) => ({ ...m, position: data.milestones.find((raw) => raw.id === m.id)?.position ?? m.position }));
    const milestones = childStep(desired.milestones, stored, (m) => m.id);
    const milestoneBody = (m: Milestone) => ({ title: m.title, targetDate: m.targetDate, status: m.done ? "COMPLETED" : "OPEN", position: m.position, contributes: m.contributes, weight: m.weight });
    if (milestones.remove) return child("GOAL_MILESTONE_REMOVE", milestones.remove.id, {});
    if (milestones.add) return child("GOAL_MILESTONE_ADD", milestones.add.id, milestoneBody(milestones.add));
    if (milestones.patch) return child("GOAL_MILESTONE_PATCH", milestones.patch.id, milestoneBody(milestones.patch));

    // Links are addressed by the server's own link id.
    const revision = async (type: string, serverId: string) => ctx.rev(type, await ctx.localId(type, serverId));
    const tasks = childStep(desired.taskLinks, server.taskLinks, (l) => l.taskId);
    const taskLinkId = (taskId: string) => data.taskLinks!.find((l) => l.taskId === taskId)!.id;
    if (tasks.remove) return child("GOAL_TASK_LINK_REMOVE", taskLinkId(tasks.remove.taskId), {});
    if (tasks.patch) return child("GOAL_TASK_LINK_PATCH", taskLinkId(tasks.patch.taskId), { contributes: tasks.patch.contributes, weight: tasks.patch.weight });
    const habits = childStep(desired.habitLinks, server.habitLinks, (l) => l.habitId);
    const habitLinkId = (habitId: string) => data.habitLinks!.find((l) => l.habitId === habitId)!.id;
    if (habits.remove) return child("GOAL_HABIT_LINK_REMOVE", habitLinkId(habits.remove.habitId), {});
    if (habits.patch) {
      const { habitId, ...rest } = habits.patch;
      return child("GOAL_HABIT_LINK_PATCH", habitLinkId(habitId), rest);
    }
    // The server refuses an empty or over-a-year habit range. Those are sent last and show up as refused, after every
    // link it does accept.
    const theirTasks = new Set(server.taskLinks.map((l) => l.taskId));
    const theirHabits = new Set(server.habitLinks.map((l) => l.habitId));
    const addTask = async (link: TaskLink) => child("GOAL_TASK_LINK_ADD", null, { ...link, sourceRevision: await revision("TASK", link.taskId) });
    const addHabit = async (link: HabitLink) => child("GOAL_HABIT_LINK_ADD", null, { ...link, sourceRevision: await revision("HABIT", link.habitId) });
    const link = desired.taskLinks.find((l) => !theirTasks.has(l.taskId));
    if (link) return addTask(link);
    const habitAdds = desired.habitLinks.filter((l) => !theirHabits.has(l.habitId));
    const accepted = habitAdds.find((l) => l.to > l.from && Date.parse(l.to) - Date.parse(l.from) <= 366 * 86_400_000);
    if (accepted) return addHabit(accepted);
    return habitAdds[0] ? addHabit(habitAdds[0]) : null;
  },
  async write(ctx, { localId, fields, data }) {
    const server = (data ?? {}) as Partial<ServerGoal>;
    const stored = await goalsTable(ctx.db).get(localId);
    // Everything that can be missing is checked before the first write.
    let areaTitle: string | undefined;
    if (fields.lifeAreaId) {
      const area = await lifeAreasTable(ctx.db).get(await ctx.localId("LIFE_AREA", fields.lifeAreaId));
      if (!area) return false;
      areaTitle = area.title;
    }
    const tasks = new Map<string, TaskLink>();
    for (const link of fields.taskLinks) {
      const taskId = await ctx.localId("TASK", link.taskId);
      if (await tasksTable(ctx.db).get(taskId)) tasks.set(taskId, link);
      // A deleted task has no row and no link; one that has not arrived yet is waited for.
      else if (!(await recordsTable(ctx.db).get(joinKey("TASK", link.taskId)))?.deleted) return false;
    }
    const last = stored ? undefined : await goalsTable(ctx.db).orderBy("order").last();
    const goal: GoalRow = stored
      ? structuredClone(stored)
      : { id: localId, title: fields.title, progress: 0, status: "on-track", nextStep: null, nextStepDay: null, lifecycle: "active", order: (last?.order ?? 0) + 1, rev: 0, updatedAt: 0 };
    goal.title = fields.title;
    const set = (key: "notes" | "target", value: string | null) => {
      if (value) goal[key] = value;
      else delete goal[key];
    };
    set("notes", fields.description);
    set("target", fields.targetText);
    if (fields.targetDate) goal.dueDay = fields.targetDate;
    else delete goal.dueDay;
    goal.lifecycle = fields.status === "COMPLETED" ? "completed" : fields.status === "ABANDONED" ? "archived" : "active";
    if (areaTitle !== undefined) goal.area = areaTitle;
    else if (stored && (await areaByTitle(ctx, stored.area))) delete goal.area;
    const day = makeRepoContext().today();
    const now = new Date(ctx.now()).toISOString();

    const incoming = new Map<string, Milestone>();
    for (const m of [...fields.milestones].sort((a, b) => a.position - b.position)) incoming.set(await ctx.localId("GOAL_MILESTONE", m.id), m);
    const known = new Map((goal.milestones ?? []).map((m) => [m.id, m]));
    const agreed = (await recordsTable(ctx.db).where("localKey").equals(joinKey("GOAL", localId)).first())?.baseData as ServerGoal | null | undefined;
    const milestones: GoalMilestoneRow[] = [...incoming].map(([id, m]) => {
      const before = known.get(id);
      const completedAt = server.milestones?.find((theirs) => theirs.id === m.id)?.completedAt;
      // A new server stamp means reopened and reached again elsewhere: the old day is over.
      const was = agreed?.milestones?.find((theirs) => theirs.id === m.id)?.completedAt;
      const kept = completedAt && was && was !== completedAt ? null : before?.doneDay;
      const row: GoalMilestoneRow = { ...before, id, title: m.title, dueDay: m.targetDate, doneDay: m.done ? (kept ?? (completedAt ? dayOfInstant(completedAt) : day)) : null };
      if (row.contributes !== undefined || !m.contributes) row.contributes = m.contributes;
      if (row.weight !== undefined || m.weight !== "1") row.weight = m.weight;
      return row;
    });
    if (milestones.length || stored?.milestones) goal.milestones = milestones;

    const primaryId = fields.metricId ? await ctx.localId("GOAL_METRIC", fields.metricId) : null;
    const metricsIn = new Map<string, Metric>();
    for (const m of fields.metrics) metricsIn.set(await ctx.localId("GOAL_METRIC", m.id), m);
    const kept = (goal.metrics ?? []).map((m) => m.id).filter((id) => metricsIn.has(id));
    const metrics = [...kept, ...[...metricsIn.keys()].filter((id) => !kept.includes(id))].map((id): GoalMetricRow => {
      const { id: serverId, ...values } = metricsIn.get(id)!;
      const before = goal.metrics?.find((m) => m.id === id);
      const theirs = server.metrics?.find((m) => m.id === serverId);
      const row: GoalMetricRow = { createdAt: theirs?.createdAt ?? now, updatedAt: theirs?.updatedAt ?? now, ...before, ...values, id };
      if (fields.mode === "METRIC" && id === primaryId) row.primary = true;
      else if (fields.mode !== "WEIGHTED") delete row.primary;
      return row;
    });
    if (metrics.length) goal.metrics = metrics;
    else {
      if (stored?.metrics?.length) delete goal.measure;
      delete goal.metrics;
    }
    if (fields.mode === "WEIGHTED") goal.managed = true;
    else delete goal.managed;

    const meta: NonNullable<GoalRow["taskLinks"]> = {};
    for (const [taskId, link] of tasks) {
      const { shared: _shared, ...kept } = (goal.taskLinks?.[taskId] ?? {}) as Partial<LinkMeta>;
      const before = goal.taskLinks?.[taskId] ? kept : undefined;
      if (!before && !link.contributes && link.weight === "1") continue;
      const theirs = server.taskLinks?.find((l) => l.taskId === link.taskId);
      meta[taskId] = {
        sourceRevision: theirs?.selectedSourceRevision ?? 1,
        createdAt: theirs?.createdAt ?? now,
        updatedAt: theirs?.updatedAt ?? now,
        ...before,
        weight: link.weight,
        contributes: link.contributes,
      };
    }
    // The weighting of a privately linked task is not the server's to drop.
    for (const [taskId, before] of Object.entries(goal.taskLinks ?? {})) {
      const task = meta[taskId] ? undefined : await tasksTable(ctx.db).get(taskId);
      if (task?.goalId === localId && (await isPrivateLink(ctx, localId, task))) meta[taskId] = before;
    }
    if (Object.keys(meta).length) goal.taskLinks = meta;
    else delete goal.taskLinks;

    const habits: NonNullable<GoalRow["habitLinks"]> = [];
    for (const link of fields.habitLinks) {
      const habitId = await ctx.localId("HABIT", link.habitId);
      const before = goal.habitLinks?.find((l) => l.habitId === habitId);
      const theirs = server.habitLinks?.find((l) => l.habitId === link.habitId);
      habits.push({
        id: theirs?.id ?? link.habitId,
        sourceRevision: theirs?.selectedSourceRevision ?? 1,
        createdAt: theirs?.createdAt ?? now,
        updatedAt: theirs?.updatedAt ?? now,
        ...before,
        habitId,
        weight: link.weight,
        contributes: link.contributes,
        from: link.from,
        to: link.to,
      });
    }
    if (habits.length) goal.habitLinks = habits;
    else delete goal.habitLinks;

    // The link itself is the task row.
    for (const task of await linkedTasks(ctx, localId))
      if (!tasks.has(task.id)) {
        if (await isPrivateLink(ctx, localId, task)) {
          continue;
        }
        delete task.goalId;
        delete task.goalTitle;
        await tasksTable(ctx.db).put(task);
      }
    for (const [taskId, link] of tasks) {
      const task = (await tasksTable(ctx.db).get(taskId))!;
      // Taking the row from a goal the cloud also links it to must not read as an unlink there.
      const other = task.goalId && task.goalId !== localId ? await goalsTable(ctx.db).get(task.goalId) : undefined;
      if (other) {
        const theirs = await recordsTable(ctx.db).where("localKey").equals(joinKey("GOAL", other.id)).first();
        const held = (theirs?.base as GoalFields | null | undefined)?.taskLinks.find((l) => l.taskId === link.taskId);
        if (held) {
          const meta = { sourceRevision: 1, createdAt: now, updatedAt: now, ...other.taskLinks?.[taskId], weight: held.weight, contributes: held.contributes, shared: true };
          await goalsTable(ctx.db).put({ ...other, taskLinks: { ...other.taskLinks, [taskId]: meta } });
        }
      }
      if (task.goalId !== localId || task.goalTitle !== goal.title) await tasksTable(ctx.db).put({ ...task, goalId: localId, goalTitle: goal.title });
    }

    if (fields.mode === "MANUAL" && fields.manualProgress !== null) goal.progress = Number(fields.manualProgress) / 100;
    if (fields.status === "COMPLETED") {
      goal.completedDay ??= day;
      goal.progress = 1;
    } else delete goal.completedDay;
    goal.rev = (stored?.rev ?? 0) + 1;
    goal.updatedAt = ctx.now();
    await finalizeGoal(ctx.db, makeRepoContext(), goal);
    await goalsTable(ctx.db).put(goal);
  },
  async remove(ctx, localId) {
    await goalsTable(ctx.db).delete(localId);
  },
};

type ReviewFields = { goalId: string; reflection: string | null };

type ServerReview = {
  goalId: string;
  kind: "REVIEW" | "SNAPSHOT";
  reflection: string | null;
  createdAt: string;
  snapshot?: { percentage: string; goalRevision: number; sources: { id: string; sourceId: string; kind: "METRIC" | "MILESTONE" | "TASK" | "HABIT"; weight: string; rawPercentage: string; numerator: string; denominator: string }[] };
};

/** Written reviews (create only). Progress snapshots and target history are computed by the server and stay online. */
export const goalReviewAdapter: EntityAdapter<ReviewFields> = {
  type: "GOAL_REVIEW",
  order: 26,
  space: "personal",
  tables: ["captureGoalLog", "captureGoals", "syncOps"],
  important: [],
  text: ["reflection"],
  outbox: { goalLog: async (op, db) => ((await goalLogTable(db).get(op.entityId))?.kind === "REVIEW" ? [op.entityId] : []) },
  listLocal: async (ctx) => (await goalLogTable(ctx.db).where("kind").equals("REVIEW").primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await goalLogTable(ctx.db).get(localId);
    // A snapshot is only ever a copy of a server one.
    if (!row || row.kind === "TARGET" || (row.kind === "SNAPSHOT" && !(await ctx.rev("GOAL_REVIEW", localId)))) return null;
    return { fields: { goalId: await ctx.serverId("GOAL", row.goalId), reflection: row.reflection }, requires: [{ type: "GOAL", localId: row.goalId }] };
  },
  toFields(_ctx, data) {
    const review = data as ServerReview;
    return { goalId: review.goalId, reflection: review.reflection ?? null };
  },
  async command(ctx, { desired, server }) {
    if (!desired || server) return null;
    // Every goal command (a review included) moves the goal's revision: one at a time, the rest stay planned.
    const busy = (await opsTable(ctx.db).toArray()).some((op) => op.state !== "rejected" && op.bytes.includes(desired.goalId));
    if (busy) return null;
    const goal = await recordsTable(ctx.db).get(joinKey("GOAL", desired.goalId));
    return {
      operation: "GOAL_REVIEW_CREATE",
      parentId: desired.goalId,
      // The newest revision seen: a goal held by its own refusal or conflict keeps an older one as its base.
      baseRevision: Math.max(goal?.rev ?? 0, goal?.shadow?.rev ?? 0),
      body: { reflection: desired.reflection },
    };
  },
  async write(ctx, { localId, fields, data }) {
    const review = data as ServerReview;
    const goalId = await ctx.localId("GOAL", fields.goalId);
    if (!(await goalsTable(ctx.db).get(goalId))) return false;
    const stored = await goalLogTable(ctx.db).get(localId);
    const shares = review.snapshot?.sources.map((s) => ({ id: s.id, sourceId: s.sourceId, kind: s.kind, weight: Number(s.weight), raw: Number(s.rawPercentage) / 100, numerator: Number(s.numerator), denominator: Number(s.denominator) }));
    const row: GoalLogRow = stored
      ? { ...stored, goalId, reflection: fields.reflection }
      : {
          id: localId,
          goalId,
          kind: review.kind,
          reflection: fields.reflection,
          percentage: Number(review.snapshot?.percentage ?? 0).toFixed(2),
          goalRevision: review.snapshot?.goalRevision ?? 1,
          ...(shares?.length ? { sources: shares } : {}),
          targetText: null,
          createdAt: review.createdAt,
          rev: 1,
          updatedAt: Date.parse(review.createdAt),
        };
    await goalLogTable(ctx.db).put(row);
    // The time and figures a device recorded for this review go back over the server's.
    if (!stored) await refillRecords(ctx, [goalLogRecordKind], goalId);
  },
  async remove(ctx, localId) {
    await goalLogTable(ctx.db).delete(localId);
  },
};
