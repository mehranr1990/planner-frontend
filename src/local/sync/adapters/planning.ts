/*
 * WORKING_HOURS, WEEKLY_PLAN, DAILY_PLAN, DAY_PRIORITIES and PLANNING_REVIEW. Not wired: nothing of these rows is
 * user-entered beyond what is listed in the fields; item ids, local revisions and timestamps stay per device.
 */
import { decodeReview, encodeReview } from "@/data/api/api-review-repository";
import type { DayPriorityRef, WeeklyReview } from "@/data/domain";
import type { WorkingHours } from "@/data/personal-services";
import type { LocalDb } from "../../db";
import { reviewTable } from "../../repos/insights/review-repo";
import { planDaysTable, planWeeksTable, type PlanItemRow } from "../../repos/plan/planning-gap";
import { blocksTable, prioritiesTable, workingHoursTable } from "../../repos/plan/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { UUID } from "../ctx";
import { same } from "../merge";
import type { AdapterCtx, Command, EntityAdapter, Ref } from "../types";
import { isProjectTaskId, placeAt } from "./record-plan";
import { forgetDeleted, freshIfDeleted, recordOf, taskRequires, taskRev } from "./task-links";

type HoursFields = { workingHours: WorkingHours | null };
const HOURS = "workingHours";

export const workingHoursAdapter: EntityAdapter<HoursFields> = {
  type: "WORKING_HOURS",
  order: 15,
  space: "personal",
  tables: ["planWorkingHours"],
  important: ["workingHours"],
  text: [],
  outbox: { workingHours: () => [HOURS] },
  listLocal: async (ctx) => ((await workingHoursTable(ctx.db).get(HOURS))?.workingHours ? [HOURS] : []),
  async read(ctx) {
    const row = await workingHoursTable(ctx.db).get(HOURS);
    if (!row || (!row.workingHours && !(await ctx.rev("WORKING_HOURS", HOURS)))) return null;
    return { fields: { workingHours: row.workingHours } };
  },
  // One per account; the server names it by the account id.
  localIdOf: () => HOURS,
  toFields: (_ctx, data) => ({ workingHours: (data as HoursFields).workingHours }),
  command: (_ctx, { desired, server }) =>
    !desired || (server && same(desired, server)) ? null : { operation: "WORKING_HOURS_SET", resourceId: null, body: { workingHours: desired.workingHours } },
  async write(ctx, { fields }) {
    const stored = await workingHoursTable(ctx.db).get(HOURS);
    if (stored && same(stored.workingHours, fields.workingHours)) return;
    await workingHoursTable(ctx.db).put({ key: HOURS, workingHours: fields.workingHours, rev: (stored?.rev ?? 1) + 1, updatedAt: ctx.now() });
  },
  remove: async (ctx) => void (await workingHoursTable(ctx.db).delete(HOURS)),
};

type WeekFields = { weekStartDate: string };

export const weeklyPlanAdapter: EntityAdapter<WeekFields> = {
  type: "WEEKLY_PLAN",
  order: 70,
  space: "personal",
  tables: ["planWeeks"],
  important: [],
  text: [],
  outbox: { planWeek: (op) => [op.entityId] },
  listLocal: async (ctx) => (await planWeeksTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await planWeeksTable(ctx.db).get(localId);
    return row ? { fields: { weekStartDate: row.weekStartDate } } : null;
  },
  localIdOf: (_ctx, _serverId, data) => (data as WeekFields | null)?.weekStartDate ?? null,
  toFields: (_ctx, data) => ({ weekStartDate: (data as WeekFields).weekStartDate }),
  async command(ctx, { localId, desired, server }): Promise<Command | null> {
    if (!desired || server) return null;
    const row = await planWeeksTable(ctx.db).get(localId);
    return { operation: "WEEK_CREATE", localDate: localId, baseRevision: 0, ...(row && UUID.test(row.id) ? { resourceId: row.id } : {}), body: {} };
  },
  async write(ctx, { localId, data }) {
    if (await planWeeksTable(ctx.db).get(localId)) return;
    const value = data as { id: string; firstDayOfWeek: number; createdAt: string };
    await planWeeksTable(ctx.db).put({ weekStartDate: localId, id: value.id, rev: 1, firstDayOfWeek: value.firstDayOfWeek, createdAt: Date.parse(value.createdAt), updatedAt: ctx.now() });
  },
  remove: async (ctx, localId) => void (await planWeeksTable(ctx.db).delete(localId)),
};

type DayItem = { taskId: string; plannedMinutes: number | null };
type DayFields = { localDate: string; items: DayItem[] };

export const dailyPlanAdapter: EntityAdapter<DayFields> = {
  type: "DAILY_PLAN",
  version: 2,
  order: 72,
  space: "personal",
  tables: ["planDays", "tasks", "projectTasks", "projectTaskTombstones", "syncOps"],
  important: ["items"],
  text: [],
  outbox: { planDay: (op) => [op.entityId] },
  listLocal: async (ctx) => (await planDaysTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await planDaysTable(ctx.db).get(localId);
    if (!row) return null;
    const sent = ((await recordOf(ctx.db, "DAILY_PLAN", localId))?.base as DayFields | null | undefined)?.items ?? [];
    const items: DayItem[] = [];
    const requires: Ref[] = [];
    for (const item of row.items) {
      // Project tasks travel in the day's private record.
      if (await isProjectTaskId(ctx.db, item.taskId)) continue;
      const taskId = await ctx.serverId("TASK", item.taskId);
      const agreed = sent.find((other) => other.taskId === taskId);
      // A selection of a task deleted before it was ever sent can not be made on the server.
      const task = await tasksTable(ctx.db).get(item.taskId);
      if (!agreed && !task) continue;
      if (!agreed || agreed.plannedMinutes !== item.plannedMinutes) requires.push(...(await taskRequires(ctx.db, item.taskId)));
      items.push({ taskId, plannedMinutes: item.plannedMinutes });
    }
    return { fields: { localDate: row.date, items }, requires };
  },
  localIdOf: (_ctx, _serverId, data) => (data as DayFields | null)?.localDate ?? null,
  toFields(_ctx, data) {
    const plan = data as { localDate: string; items: (DayItem & { position: number })[] };
    return { localDate: plan.localDate, items: [...plan.items].sort((a, b) => a.position - b.position).map((i) => ({ taskId: i.taskId, plannedMinutes: i.plannedMinutes })) };
  },
  async command(ctx, { localId, desired, server }): Promise<Command | null> {
    if (!desired) return null;
    const localDate = localId;
    if (!server) {
      const row = await planDaysTable(ctx.db).get(localId);
      return { operation: "DAY_CREATE", localDate, baseRevision: 0, ...(row && UUID.test(row.id) ? { resourceId: row.id } : {}), body: {} };
    }
    const wanted = new Set(desired.items.map((i) => i.taskId));
    const gone = server.items.find((i) => !wanted.has(i.taskId));
    // `parentId` only tells two commands apart for the engine's repeat check.
    if (gone) return { operation: "DAY_REMOVE", localDate, resourceId: gone.taskId, parentId: gone.taskId, body: {} };
    const theirs = new Map(server.items.map((i) => [i.taskId, i]));
    for (const [index, item] of desired.items.entries()) {
      const other = theirs.get(item.taskId);
      if (other && other.plannedMinutes === item.plannedMinutes) continue;
      const taskRevision = await taskRev(ctx.db, await ctx.localId("TASK", item.taskId));
      const position = Math.min(index, server.items.length - (other ? 1 : 0));
      return { operation: "DAY_SELECT", localDate, resourceId: item.taskId, parentId: item.taskId, body: { taskRevision: Math.max(1, taskRevision), plannedMinutes: item.plannedMinutes, position } };
    }
    return same(desired.items, server.items) ? null : { operation: "DAY_REORDER", localDate, body: { taskIds: desired.items.map((i) => i.taskId) } };
  },
  async write(ctx, { localId, fields, data }) {
    const value = data as { id: string; createdAt: string; items: { id: string; taskId: string; disposition: string }[] };
    const stored = await planDaysTable(ctx.db).get(localId);
    const before = new Map((stored?.items ?? []).map((item) => [item.taskId, item]));
    const items: PlanItemRow[] = [];
    for (const wanted of fields.items) {
      const taskId = await ctx.localId("TASK", wanted.taskId);
      const old = before.get(taskId);
      if (old && old.plannedMinutes === wanted.plannedMinutes) {
        items.push(old);
        continue;
      }
      const server = value.items.find((i) => i.taskId === wanted.taskId);
      const rev = (await tasksTable(ctx.db).get(taskId))?.rev ?? 1;
      items.push({
        id: old?.id ?? server?.id ?? crypto.randomUUID(),
        taskId,
        plannedMinutes: wanted.plannedMinutes,
        // Stale on the server stays stale here.
        selectedTaskRevision: server?.disposition === "STALE" ? rev - 1 : rev,
        rev: (old?.rev ?? 0) + 1,
        createdAt: old?.createdAt ?? ctx.now(),
        updatedAt: ctx.now(),
      });
    }
    // Selections of tasks deleted here before they were sent stay in the row.
    for (const old of stored?.items ?? []) if (!items.some((i) => i.taskId === old.taskId) && !(await tasksTable(ctx.db).get(old.taskId)) && !(await ctx.rev("TASK", old.taskId)) && !(await isProjectTaskId(ctx.db, old.taskId))) items.push(old);
    // Project tasks stay where they were.
    const kept: { at: number; item: PlanItemRow }[] = [];
    for (const [at, item] of (stored?.items ?? []).entries()) if (await isProjectTaskId(ctx.db, item.taskId)) kept.push({ at, item });
    const next = placeAt(items, kept);
    if (stored && same(stored.items, next)) return;
    await planDaysTable(ctx.db).put({
      date: localId,
      id: stored?.id ?? value.id,
      rev: (stored?.rev ?? 0) + 1,
      createdAt: stored?.createdAt ?? Date.parse(value.createdAt),
      updatedAt: ctx.now(),
      items: next,
    });
  },
  remove: async (ctx, localId) => void (await planDaysTable(ctx.db).delete(localId)),
};

type PriorityFields = { localDate: string; refs: DayPriorityRef[] };

/** The adapter a block ref belongs to: a stored block is either a time block or a calendar event. */
async function blockType(db: LocalDb, id: string): Promise<"TIME_BLOCK" | "CALENDAR_EVENT" | null> {
  const row = await blocksTable(db).get(id);
  if (!row) return null;
  return row.kind === "event" && row.calendarKind === "EVENT" ? "CALENDAR_EVENT" : "TIME_BLOCK";
}

async function blockLocalId(ctx: AdapterCtx, serverId: string): Promise<string> {
  const id = await ctx.localId("TIME_BLOCK", serverId);
  return id === serverId ? ctx.localId("CALENDAR_EVENT", serverId) : id;
}

export const prioritiesAdapter: EntityAdapter<PriorityFields> = {
  type: "DAY_PRIORITIES",
  version: 2,
  order: 80,
  space: "personal",
  tables: ["planPriorities", "planBlocks", "tasks", "projectTasks", "projectTaskTombstones"],
  important: ["refs"],
  text: [],
  outbox: { dayPriorities: (op) => [op.entityId] },
  listLocal: async (ctx) => (await prioritiesTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await prioritiesTable(ctx.db).get(localId);
    if (!row) return null;
    const sent = ((await recordOf(ctx.db, "DAY_PRIORITIES", localId))?.base as PriorityFields | null | undefined)?.refs ?? [];
    const refs: DayPriorityRef[] = [];
    const requires: Ref[] = [];
    for (const ref of row.refs) {
      if (ref.kind === "task" && (await isProjectTaskId(ctx.db, ref.id))) continue;
      const type = ref.kind === "task" ? "TASK" : ((await blockType(ctx.db, ref.id)) ?? "TIME_BLOCK");
      const id = await ctx.serverId(type, ref.id);
      const exists = ref.kind === "task" ? await tasksTable(ctx.db).get(ref.id) : await blocksTable(ctx.db).get(ref.id);
      // A dangling ref that was never sent would make the server refuse the whole list.
      if (!exists && !sent.some((other) => other.id === id)) continue;
      if (exists) requires.push({ type, localId: ref.id });
      refs.push({ kind: ref.kind, id });
    }
    return { fields: { localDate: row.day, refs }, requires };
  },
  localIdOf: (_ctx, _serverId, data) => (data as PriorityFields | null)?.localDate ?? null,
  toFields(_ctx, data) {
    const value = data as PriorityFields;
    return { localDate: value.localDate, refs: value.refs.map((r) => ({ kind: r.kind, id: r.id })) };
  },
  command: (_ctx, { localId, desired, server }) =>
    !desired || (server && same(desired, server)) ? null : { operation: "DAY_PRIORITIES_PUT", localDate: localId, body: { refs: desired.refs } },
  async write(ctx, { localId, fields }) {
    const stored = await prioritiesTable(ctx.db).get(localId);
    const refs: DayPriorityRef[] = [];
    for (const ref of fields.refs) refs.push({ kind: ref.kind, id: ref.kind === "task" ? await ctx.localId("TASK", ref.id) : await blockLocalId(ctx, ref.id) });
    const kept: { at: number; item: DayPriorityRef }[] = [];
    for (const [at, ref] of (stored?.refs ?? []).entries()) if (ref.kind === "task" && (await isProjectTaskId(ctx.db, ref.id))) kept.push({ at, item: ref });
    const next = placeAt(refs, kept);
    if (stored && same(stored.refs, next)) return;
    await prioritiesTable(ctx.db).put({ day: localId, refs: next, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() });
  },
  remove: async (ctx, localId) => void (await prioritiesTable(ctx.db).delete(localId)),
};

type ReviewFields = Omit<WeeklyReview, "week" | "updatedAt"> & { kind: string; localDate: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** What a review reads as after the round trip through the one `reflection` text of the server. */
const reviewFields = (localDate: string, reflection: string): ReviewFields => ({ kind: "WEEKLY", localDate, ...decodeReview(reflection) });
const reflectionOf = ({ kind: _kind, localDate: _date, ...review }: ReviewFields) => encodeReview(review);

export const planningReviewAdapter: EntityAdapter<ReviewFields> = {
  type: "PLANNING_REVIEW",
  order: 74,
  space: "personal",
  tables: ["reviewWeekly"],
  important: ["wins", "priorities", "routes", "completedAt"],
  text: ["wentWell", "slipped", "change"],
  outbox: { weeklyReview: (op) => [op.entityId] },
  listLocal: async (ctx) => (await reviewTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    // Morning / evening reviews have no local form: remembered as they are, never edited or deleted from here.
    if (!DATE.test(localId)) {
      const base = (await recordOf(ctx.db, "PLANNING_REVIEW", localId))?.base as ReviewFields | null | undefined;
      return base ? { fields: base } : null;
    }
    const row = await reviewTable(ctx.db).get(localId);
    if (!row) return null;
    const { week: _week, updatedAt: _updatedAt, ...review } = row.review;
    return { fields: reviewFields(localId, encodeReview(review)) };
  },
  async localIdOf(ctx, _serverId, data) {
    const value = data as { kind: string; localDate: string } | null;
    if (value?.kind !== "WEEKLY") return null;
    await forgetDeleted(ctx.db, "PLANNING_REVIEW", value.localDate);
    return value.localDate;
  },
  toFields(_ctx, data) {
    const value = data as { kind: string; localDate: string; reflection: string };
    return { ...reviewFields(value.localDate, value.reflection), kind: value.kind };
  },
  command(_ctx, { desired, server, serverDeleted }): Command | null {
    if (!desired) return server && server.kind === "WEEKLY" ? { operation: "PLANNING_REVIEW_DELETE", body: {} } : null;
    if (desired.kind !== "WEEKLY") return null;
    if (!server) return { operation: "PLANNING_REVIEW_CREATE", ...freshIfDeleted(serverDeleted), baseRevision: 0, body: { kind: "WEEKLY", localDate: desired.localDate, reflection: reflectionOf(desired) } };
    return reflectionOf(desired) === reflectionOf(server) ? null : { operation: "PLANNING_REVIEW_PATCH", body: { reflection: reflectionOf(desired) } };
  },
  async write(ctx, { localId, fields, data }) {
    if (!DATE.test(localId)) return;
    const { kind: _kind, localDate: _date, ...review } = fields;
    const stored = await reviewTable(ctx.db).get(localId);
    const updatedAt = (data as { updatedAt: string }).updatedAt;
    await reviewTable(ctx.db).put({ id: localId, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now(), review: { ...review, week: localId, updatedAt } });
  },
  async remove(ctx, localId) {
    await reviewTable(ctx.db).delete(localId);
  },
};
