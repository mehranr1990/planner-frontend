/* GOAL (with milestones) and LIFE_AREA. Not wired: metrics, task/habit links, reviews (they stay on this device). */
import { makeRepoContext } from "../../repos/shared/context";
import { finalizeGoal } from "../../repos/capture/goals-store";
import { goalsTable, lifeAreasTable, type GoalMilestoneRow, type GoalRow, type LifeAreaRow } from "../../repos/capture/rows";
import { same } from "../merge";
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

type Milestone = { id: string; title: string; targetDate: string | null; done: boolean };
type GoalFields = {
  title: string;
  description: string | null;
  targetText: string | null;
  targetDate: string | null;
  status: "ACTIVE" | "COMPLETED" | "ABANDONED";
  lifeAreaId: string | null;
  /** Sorted by id; the local list order is kept, not synced. */
  milestones: Milestone[];
};

/** The online client's mapping: active = PLANNED / ACTIVE / PAUSED. */
const STATUS = { active: "ACTIVE", completed: "COMPLETED", archived: "ABANDONED" } as const;
const byId = (a: Milestone, b: Milestone) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

async function areaByTitle(ctx: AdapterCtx, title: string | undefined): Promise<LifeAreaRow | undefined> {
  const name = title?.trim().toLowerCase();
  if (!name) return undefined;
  const all = await lifeAreasTable(ctx.db).toArray();
  return all.find((a) => a.status === "ACTIVE" && a.title.trim().toLowerCase() === name) ?? all.find((a) => a.title.trim().toLowerCase() === name);
}

export const goalAdapter: EntityAdapter<GoalFields> = {
  type: "GOAL",
  order: 20,
  space: "personal",
  tables: ["captureGoals", "tasks", "captureGoalLog", "captureLifeAreas", "habits"],
  important: ["title", "status", "targetDate", "targetText", "milestones"],
  text: ["description"],
  outbox: { goal: (op) => [op.entityId] },
  listLocal: async (ctx) => (await goalsTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await goalsTable(ctx.db).get(localId);
    if (!row) return null;
    const area = await areaByTitle(ctx, row.area);
    const milestones: Milestone[] = [];
    for (const m of row.milestones ?? [])
      milestones.push({ id: await ctx.serverId("GOAL_MILESTONE", m.id), title: m.title.trim(), targetDate: m.dueDay ?? null, done: m.doneDay !== null });
    return {
      fields: {
        title: row.title.trim(),
        description: row.notes?.trim() || null,
        targetText: row.target?.trim() || null,
        targetDate: row.dueDay ?? null,
        status: STATUS[row.lifecycle],
        lifeAreaId: area ? await ctx.serverId("LIFE_AREA", area.id) : null,
        milestones: milestones.sort(byId),
      },
      requires: area ? [{ type: "LIFE_AREA", localId: area.id }] : [],
    };
  },
  toFields(_ctx, data) {
    const goal = data as {
      title: string;
      description: string | null;
      targetText: string | null;
      targetDate: string | null;
      status: string;
      lifeAreaId: string | null;
      milestones: { id: string; title: string; targetDate: string | null; status: string }[];
    };
    return {
      title: goal.title,
      description: goal.description?.trim() || null,
      targetText: goal.targetText ?? null,
      targetDate: goal.targetDate,
      status: goal.status === "COMPLETED" ? "COMPLETED" : goal.status === "ABANDONED" ? "ABANDONED" : "ACTIVE",
      lifeAreaId: goal.lifeAreaId,
      milestones: goal.milestones.map((m) => ({ id: m.id, title: m.title, targetDate: m.targetDate, done: m.status === "COMPLETED" })).sort(byId),
    };
  },
  command(_ctx, { id, desired, server }): Command | null {
    if (!desired) return null; // goals are archived, never deleted
    const { milestones, ...scalar } = desired;
    if (!server) {
      const year = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
      return { operation: "GOAL_CREATE", baseRevision: 0, body: { ...scalar, horizon: scalar.targetDate && scalar.targetDate <= year ? "SHORT_TERM" : "LONG_TERM" } };
    }
    const body = changed(scalar, server as Omit<GoalFields, "milestones">);
    if (body) return { operation: "GOAL_PATCH", body };
    const theirs = new Map(server.milestones.map((m) => [m.id, m]));
    const payload = (m: Milestone) => ({ title: m.title, targetDate: m.targetDate, status: m.done ? "COMPLETED" : "OPEN" });
    for (const [position, m] of milestones.entries()) {
      const other = theirs.get(m.id);
      if (!other) return { operation: "GOAL_MILESTONE_ADD", parentId: id, resourceId: m.id, body: { ...payload(m), position } };
      if (!same(m, other)) return { operation: "GOAL_MILESTONE_PATCH", parentId: id, resourceId: m.id, body: payload(m) };
    }
    const mine = new Set(milestones.map((m) => m.id));
    const gone = server.milestones.find((m) => !mine.has(m.id));
    return gone ? { operation: "GOAL_MILESTONE_REMOVE", parentId: id, resourceId: gone.id, body: {} } : null;
  },
  async write(ctx, { localId, fields }) {
    const stored = await goalsTable(ctx.db).get(localId);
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
    if (fields.lifeAreaId) {
      const area = await lifeAreasTable(ctx.db).get(await ctx.localId("LIFE_AREA", fields.lifeAreaId));
      if (!area) return false;
      goal.area = area.title;
    } else if (stored && (await areaByTitle(ctx, stored.area))) delete goal.area;
    const incoming = new Map<string, Milestone>();
    for (const m of fields.milestones) incoming.set(await ctx.localId("GOAL_MILESTONE", m.id), m);
    const day = makeRepoContext().today();
    const merge = (local: GoalMilestoneRow, m: Milestone): GoalMilestoneRow => ({ ...local, title: m.title, dueDay: m.targetDate, doneDay: m.done ? (local.doneDay ?? day) : null });
    const kept = (goal.milestones ?? []).filter((m) => incoming.has(m.id)).map((m) => merge(m, incoming.get(m.id)!));
    for (const [id, m] of incoming) if (!kept.some((k) => k.id === id)) kept.push(merge({ id, title: m.title, dueDay: m.targetDate, doneDay: null }, m));
    if (kept.length || stored?.milestones) goal.milestones = kept;
    goal.rev = (stored?.rev ?? 0) + 1;
    goal.updatedAt = ctx.now();
    await finalizeGoal(ctx.db, makeRepoContext(), goal);
    await goalsTable(ctx.db).put(goal);
  },
  async remove(ctx, localId) {
    await goalsTable(ctx.db).delete(localId);
  },
};

