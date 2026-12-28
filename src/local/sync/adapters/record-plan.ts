/*
 * The CLIENT_RECORD kinds of planning: BLOCK (energy, done mark, routine/break, the Project task it plans) and DAY
 * (Project tasks in the day plan and in the day's priorities; the server's plan and priorities take Personal tasks only).
 */
import type { DayPriorityRef } from "@/data/domain";
import type { LocalDb } from "../../db";
import { planDaysTable, type PlanItemRow } from "../../repos/plan/planning-gap";
import { blocksTable, blockTombstones, prioritiesTable, type BlockRow } from "../../repos/plan/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { same } from "../merge";
import type { AdapterCtx, Fields, Ref } from "../types";
import type { RecordKind } from "./client-record";
import { isProjectTask, recordOf } from "./task-links";

type ProjectTaskRef = { projectId: string; taskId: string };

/** Server ids of the Project task behind a local task id, or null when it is a Personal task. */
async function projectRef(ctx: AdapterCtx, id: string): Promise<{ server: ProjectTaskRef; local: string } | null> {
  const task = (await tasksTable(ctx.db).get(id)) as ({ projectId?: string; projectTaskId?: string } & Parameters<typeof isProjectTask>[2]) | undefined;
  if (!(await isProjectTask(ctx.db, id, task))) return null;
  const local = task?.projectTaskId ?? id;
  const row = (await ctx.db.table("projectTasks").get(local)) as { projectId: string } | undefined;
  const projectId = row?.projectId ?? task?.projectId;
  if (!projectId) return null;
  return { server: { projectId: await ctx.serverId("PROJECT", projectId), taskId: await ctx.serverId("PROJECT_TASK", local) }, local };
}
export const isProjectTaskId = async (db: LocalDb, id: string) => isProjectTask(db, id, await tasksTable(db).get(id));

/** Puts `entries` back at their places among `others`. */
export function placeAt<T>(others: T[], entries: readonly { at: number; item: T }[]): T[] {
  const out = [...others];
  for (const { at, item } of [...entries].sort((a, b) => a.at - b.at)) out.splice(Math.min(at, out.length), 0, item);
  return out;
}

// ── blocks ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A stored block is a calendar event or a time block (routine and break blocks are time blocks). */
async function blockType(db: LocalDb, id: string): Promise<"TIME_BLOCK" | "CALENDAR_EVENT"> {
  const row = await blocksTable(db).get(id);
  if (row) return row.kind === "event" && row.calendarKind === "EVENT" ? "CALENDAR_EVENT" : "TIME_BLOCK";
  return (await recordOf(db, "CALENDAR_EVENT", id)) ? "CALENDAR_EVENT" : "TIME_BLOCK";
}
const SPECIAL = (row: BlockRow) => (row.kind === "routine" || row.kind === "break" ? row.kind : null);
const BLOCK = ["energy", "done", "blockKind", "projectTask"] as const;

export const blockRecordKind: RecordKind = {
  kind: "BLOCK",
  tables: ["planBlocks", "planTombstones", "tasks", "projectTasks", "projectTaskTombstones"],
  shape: BLOCK,
  important: ["energy", "done", "blockKind", "projectTask"],
  outbox: { block: (op) => [op.entityId] },
  keys: async (ctx) => (await blocksTable(ctx.db).toCollection().primaryKeys()) as string[],
  key: async (ctx, target) => ctx.serverId(await blockType(ctx.db, target), target),
  async target(ctx, key) {
    const id = await ctx.localId("TIME_BLOCK", key);
    return id === key ? ctx.localId("CALENDAR_EVENT", key) : id;
  },
  async read(ctx, { target, base }) {
    const row = await blocksTable(ctx.db).get(target);
    if (!row) return base ? { fields: base } : null;
    const linked = row.taskId ? await projectRef(ctx, row.taskId) : null;
    const requires: Ref[] = [{ type: await blockType(ctx.db, target), localId: target }];
    if (linked) requires.push({ type: "PROJECT_TASK", localId: linked.local });
    return {
      fields: {
        energy: row.energy ?? null,
        // A Personal task's block follows the task itself.
        done: row.done && (!row.taskId || linked) ? true : null,
        blockKind: SPECIAL(row),
        projectTask: linked?.server ?? null,
      },
      requires,
    };
  },
  async write(ctx, { target, base }, fields) {
    const stored = await blocksTable(ctx.db).get(target);
    if (!stored) return !!(await blockTombstones(ctx.db).get(target));
    const next: BlockRow = structuredClone(stored);
    if (fields.energy) next.energy = fields.energy as BlockRow["energy"];
    else delete next.energy;
    const linked = fields.projectTask as ProjectTaskRef | null;
    if (linked) {
      const local = await ctx.localId("PROJECT_TASK", linked.taskId);
      if (!(await isProjectTaskId(ctx.db, local))) return false;
      next.taskId = local;
      next.kind = "task";
      const task = await tasksTable(ctx.db).get(local);
      if (task) next.scope = task.scope;
    } else if (base?.projectTask && next.taskId) {
      delete next.taskId;
      next.kind = "event";
      next.calendarKind = "TIME_BLOCK";
    }
    if (fields.blockKind) {
      next.kind = fields.blockKind as BlockRow["kind"];
      next.calendarKind = "EVENT";
      delete next.calendarResourceId;
    } else if (SPECIAL(next)) {
      next.kind = "event";
      next.calendarKind = "TIME_BLOCK";
    }
    if (!next.taskId || linked) {
      if (fields.done) next.done = true;
      else delete next.done;
    }
    if (same(stored, next)) return;
    await blocksTable(ctx.db).put({ ...next, rev: stored.rev + 1, updatedAt: ctx.now() });
  },
};

// ── day plan and priorities ────────────────────────────────────────────────────────────────────────────────────

type DayItem = ProjectTaskRef & { plannedMinutes: number | null; position: number };
type DayPriority = ProjectTaskRef & { rank: number };
const DAY = ["projectTaskItems", "projectTaskPriorities"] as const;

export const dayRecordKind: RecordKind = {
  kind: "DAY",
  tables: ["planDays", "planPriorities", "tasks", "projectTasks", "projectTaskTombstones"],
  shape: DAY,
  important: ["projectTaskItems", "projectTaskPriorities"],
  outbox: { planDay: (op) => [op.entityId], dayPriorities: (op) => [op.entityId] },
  async keys(ctx) {
    const days = [...(await planDaysTable(ctx.db).toCollection().primaryKeys()), ...(await prioritiesTable(ctx.db).toCollection().primaryKeys())] as string[];
    return [...new Set(days)];
  },
  key: async (_ctx, target) => target,
  target: async (_ctx, key) => key,
  async read(ctx, { target, base }) {
    const plan = await planDaysTable(ctx.db).get(target);
    const priorities = await prioritiesTable(ctx.db).get(target);
    if (!plan && !priorities) return base ? { fields: base } : null;
    const requires: Ref[] = [];
    const items: DayItem[] = [];
    for (const [position, item] of (plan?.items ?? []).entries()) {
      const linked = await projectRef(ctx, item.taskId);
      if (!linked) continue;
      items.push({ ...linked.server, plannedMinutes: item.plannedMinutes, position });
      requires.push({ type: "PROJECT_TASK", localId: linked.local });
    }
    const ranked: DayPriority[] = [];
    for (const [index, ref] of (priorities?.refs ?? []).entries()) {
      const linked = ref.kind === "task" ? await projectRef(ctx, ref.id) : null;
      if (!linked) continue;
      ranked.push({ ...linked.server, rank: index + 1 });
      requires.push({ type: "PROJECT_TASK", localId: linked.local });
    }
    return { fields: { projectTaskItems: items.length ? items : null, projectTaskPriorities: ranked.length ? ranked : null }, requires };
  },
  async write(ctx, { target }, fields: Fields) {
    const items = (fields.projectTaskItems ?? []) as DayItem[];
    const ranked = (fields.projectTaskPriorities ?? []) as DayPriority[];
    // Every task named must be here before anything is written.
    const locals = new Map<string, string>();
    for (const entry of [...items, ...ranked]) {
      const local = await ctx.localId("PROJECT_TASK", entry.taskId);
      if (!(await isProjectTaskId(ctx.db, local))) return false;
      locals.set(entry.taskId, local);
    }
    const plan = await planDaysTable(ctx.db).get(target);
    if (!plan && items.length) return false;
    if (plan) {
      const personal: PlanItemRow[] = [];
      const before = new Map<string, PlanItemRow>();
      for (const item of plan.items) {
        if (await isProjectTaskId(ctx.db, item.taskId)) before.set(item.taskId, item);
        else personal.push(item);
      }
      const added = [];
      for (const entry of items) {
        const taskId = locals.get(entry.taskId)!;
        const old = before.get(taskId);
        const rev = (await tasksTable(ctx.db).get(taskId))?.rev ?? 1;
        const item: PlanItemRow =
          old && old.plannedMinutes === entry.plannedMinutes
            ? old
            : { id: old?.id ?? crypto.randomUUID(), taskId, plannedMinutes: entry.plannedMinutes, selectedTaskRevision: rev, rev: (old?.rev ?? 0) + 1, createdAt: old?.createdAt ?? ctx.now(), updatedAt: ctx.now() };
        added.push({ at: entry.position, item });
      }
      const next = placeAt(personal, added);
      if (!same(next, plan.items)) await planDaysTable(ctx.db).put({ ...plan, items: next, rev: plan.rev + 1, updatedAt: ctx.now() });
    }
    const stored = await prioritiesTable(ctx.db).get(target);
    if (!stored && !ranked.length) return;
    const others: DayPriorityRef[] = [];
    for (const ref of stored?.refs ?? []) if (ref.kind !== "task" || !(await isProjectTaskId(ctx.db, ref.id))) others.push(ref);
    const refs = placeAt(others, ranked.map((entry) => ({ at: entry.rank - 1, item: { kind: "task" as const, id: locals.get(entry.taskId)! } })));
    if (!stored || !same(stored.refs, refs)) await prioritiesTable(ctx.db).put({ day: target, refs, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() });
  },
};

export const planRecordKinds: readonly RecordKind[] = [blockRecordKind, dayRecordKind];
