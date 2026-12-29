/*
 * PROJECT_EXTRA: attributes of Project records that only this client has (the server stores and returns them). One
 * record per kind and target; its local id is `KIND:<local id of the target>`.
 *  - A record is created only once this device holds something the target's own server record does not imply.
 *  - A creation / completion instant equal to the one the server stamped says nothing and never replaces the other's.
 *  - A target that is gone never deletes its extra: the server retires it with the parent. MILESTONE_LINK is the
 *    exception, it is the dependency itself.
 */
import { detailRows, depRows, commentRows, taskRows, taskTombstones } from "../../repos/projects/tasks/rows";
import { LOCAL_PERSON, fieldsTable, projectsTable, workflowsTable } from "../../repos/projects/core/rows";
import { documentsTable, documentVersionsTable } from "../../repos/projects/documents/rows";
import { goalsTable, milestonesTable, riskCommentsTable, risksTable, type RiskRow } from "../../repos/projects/extras/rows";
import { tasksTable, type TaskRow } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { recordsTable, scopeKey, stateTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter, Fields, LocalRecord, Ref, ScopeRow } from "../types";
import { UNPLACED } from "./projects-unplaced";
import { gate, missing, record, serverDataOf, TABLES } from "./projects-shared";
import { taskFields, workflowOf } from "./projects-work";
import { labelLocalId, labelServerId, labelsOfTask } from "./task-links";

export type ExtraKind = "PROJECT" | "TASK" | "TASK_PERSONAL" | "RISK" | "FIELD" | "WORKFLOW" | "COMMENT" | "DOCUMENT" | "DOCUMENT_VERSION" | "GOAL" | "MILESTONE_LINK";
const TYPE = "PROJECT_EXTRA";

const TARGET: Record<ExtraKind, string> = {
  PROJECT: "PROJECT", TASK: "PROJECT_TASK", TASK_PERSONAL: "PROJECT_TASK", RISK: "PROJECT_RISK", FIELD: "PROJECT_FIELD", WORKFLOW: "PROJECT_WORKFLOW",
  COMMENT: "PROJECT_COMMENT", DOCUMENT: "PROJECT_DOCUMENT", DOCUMENT_VERSION: "PROJECT_DOCUMENT_VERSION", GOAL: "PROJECT_GOAL", MILESTONE_LINK: "PROJECT_DEPENDENCY",
};
const targetLocal = (kind: ExtraKind, id: string) => (kind === "WORKFLOW" ? `board:${id}` : id);

export const extraId = (kind: ExtraKind, id: string) => `${kind}:${id}`;
const split = (localId: string) => ({ kind: localId.slice(0, localId.indexOf(":")) as ExtraKind, id: localId.slice(localId.indexOf(":") + 1) });

/** An instant as stored: text stays as written (both devices then hold the same string), a number becomes text. */
const iso = (value: unknown): string | null => (typeof value === "number" ? new Date(value).toISOString() : typeof value === "string" && value ? value : null);

interface Local {
  projectId: string;
  values: Fields;
  /** What a device that only has the server's own record of the target would hold. */
  implied: Fields;
  requires?: Ref[];
}

/** The server record of a target, when seen. */
const served = async (ctx: AdapterCtx, kind: ExtraKind, id: string) => {
  const found = await record(ctx, TARGET[kind], targetLocal(kind, id));
  return ((found?.shadow ? found.shadow.data : found?.baseData) ?? null) as Record<string, unknown> | null;
};
const createdAt = async (ctx: AdapterCtx, kind: ExtraKind, id: string, projectId: string, at: unknown): Promise<Local> => ({
  projectId,
  values: { createdAt: iso(at) },
  implied: { createdAt: iso((await served(ctx, kind, id))?.createdAt) },
});

/** Not seen on the server yet counts as the person's own: it was made here. */
async function ownProject(ctx: AdapterCtx, projectId: string): Promise<boolean> {
  const scope = (await record(ctx, "PROJECT", projectId))?.scope;
  if (!scope) return true;
  const row = (await stateTable(ctx.db).get(scopeKey(scope))) as ScopeRow | undefined;
  return !row || !!row.own;
}

const derivedInitials = (name: string) => Array.from(name.trim()).slice(0, 2).join("").toLocaleUpperCase();

type Item = { id: string; title: string; completed: boolean };

async function read(ctx: AdapterCtx, kind: ExtraKind, id: string): Promise<Local | null> {
  switch (kind) {
    case "PROJECT": {
      const row = await projectsTable(ctx.db).get(id);
      if (!row) return null;
      const data = await served(ctx, kind, id);
      return {
        projectId: id,
        values: {
          health: row.health ?? null, initials: row.initials || null, template: row.template, weeklyHours: row.capacityHours ?? null,
          createdAt: iso(row.createdAt), lifecycleAt: iso(row.lifecycleAt),
        },
        implied: { health: null, initials: derivedInitials(row.name) || null, template: "blank", weeklyHours: null, createdAt: iso(data?.createdAt), lifecycleAt: null },
      };
    }
    case "TASK": {
      const row = await taskRows(ctx.db).get(id);
      if (!row) return null;
      const data = await served(ctx, kind, id);
      return {
        projectId: row.projectId,
        values: {
          createdAt: iso(row.createdAt), startedAt: iso(row.startedAt), completedAt: iso(row.completedAt),
          showInCalendar: (await detailRows(ctx.db).get(id))?.showInCalendar ?? true,
        },
        implied: { createdAt: iso(data?.createdAt), startedAt: null, completedAt: iso(data?.completedAt), showInCalendar: true },
      };
    }
    case "TASK_PERSONAL": {
      const row = await taskRows(ctx.db).get(id);
      const personal = row ? await tasksTable(ctx.db).get(id) : undefined;
      if (!row || !personal) return null;
      const fields = await taskFields(ctx, row, personal);
      const labelIds: string[] = [];
      const requires: Ref[] = [];
      for (const name of personal.labels ?? []) {
        const label = await labelLocalId(ctx.db, name);
        labelIds.push(await labelServerId(ctx, label));
        requires.push({ type: "LABEL", localId: label });
      }
      const checklist: Item[] = (personal.checklist ?? []).map((item) => ({ id: item.id, title: item.title, completed: item.done }));
      return {
        projectId: row.projectId,
        values: {
          energy: personal.energy ?? null,
          context: personal.context ?? null,
          category: personal.category ?? null,
          labelIds,
          checklist,
          date: !personal.date && row.due ? null : "follow",
          time: personal.time && fields.time !== personal.time ? personal.time : null,
          durationMinutes: personal.durationMinutes && personal.durationMinutes !== fields.estimatedMinutes ? personal.durationMinutes : null,
        },
        implied: { energy: null, context: null, category: null, labelIds: [], checklist: [], date: "follow", time: null, durationMinutes: null },
        requires,
      };
    }
    case "RISK": {
      const row = await risksTable(ctx.db).get(id);
      if (!row) return null;
      const data = await served(ctx, kind, id);
      const requires: Ref[] = [];
      const task = async (taskId: string) => {
        if (!(await taskRows(ctx.db).get(taskId)) && !(await taskTombstones(ctx.db).get(taskId))) return null;
        requires.push({ type: "PROJECT_TASK", localId: taskId });
        return ctx.serverId("PROJECT_TASK", taskId);
      };
      const taskIds: string[] = [];
      for (const taskId of row.taskIds ?? []) {
        const found = await task(taskId);
        if (found) taskIds.push(found);
      }
      const milestone = row.milestoneId && (await milestonesTable(ctx.db).get(row.milestoneId)) ? row.milestoneId : null;
      if (milestone) requires.push({ type: "MILESTONE", localId: milestone });
      const checklist: Record<string, unknown> = {};
      for (const item of row.checklist ?? []) {
        if (!item.person && !item.doneOn && !item.due && !item.taskId) continue;
        checklist[await ctx.serverId("PROJECT_RISK_ITEM", item.id)] = {
          personIsOwner: !!item.person, doneOn: item.doneOn ?? null, due: item.due ?? null, taskId: item.taskId ? await task(item.taskId) : null,
        };
      }
      return {
        projectId: row.projectId,
        values: {
          watching: row.status === "watching", reviewBy: row.reviewBy ?? null, trigger: row.trigger ?? null,
          milestoneId: milestone ? await ctx.serverId("MILESTONE", milestone) : null, taskIds, raisedAt: iso(row.raisedAt), checklist,
        },
        implied: { watching: false, reviewBy: null, trigger: null, milestoneId: null, taskIds: [], raisedAt: iso(data?.createdAt), checklist: {} },
        requires,
      };
    }
    case "FIELD": {
      const row = await fieldsTable(ctx.db).get(id);
      if (!row) return null;
      return {
        projectId: row.projectId,
        values: {
          position: row.position >= UNPLACED ? null : row.position,
          required: row.field.required,
          appliesTo: [...row.field.appliesTo],
          url: row.field.type === "url",
        },
        implied: { position: null, required: false, appliesTo: ["tasks"], url: false },
      };
    }
    case "WORKFLOW": {
      const row = await workflowsTable(ctx.db).get(id);
      if (!row) return null;
      const states: Record<string, unknown> = {};
      const implied: Record<string, unknown> = {};
      for (const status of row.workflow.statuses.filter((s) => !s.id.startsWith("kept:"))) {
        const state = await ctx.serverId("PROJECT_STATUS", `${id}/${status.id}`);
        states[state] = { category: status.category, wipLimit: row.workflow.wipLimits?.[status.id] ?? null, transitionRole: row.workflow.transitionRoles?.[status.id] ?? null };
        implied[state] = {
          category: status.category === "review" || status.category === "blocked" ? "active" : status.category, wipLimit: null, transitionRole: null,
        };
      }
      return { projectId: row.projectId, values: { states }, implied: { states: implied } };
    }
    case "COMMENT": {
      const row = (await commentRows(ctx.db).get(id)) ?? (await riskCommentsTable(ctx.db).get(id));
      return row ? createdAt(ctx, kind, id, row.projectId, row.at) : null;
    }
    case "DOCUMENT": {
      const row = await documentsTable(ctx.db).get(id);
      return row && row.retiredAt === null ? createdAt(ctx, kind, id, row.projectId, row.createdAt) : null;
    }
    case "DOCUMENT_VERSION": {
      // Only a version the server has can carry an instant.
      const row = await documentVersionsTable(ctx.db).get(id);
      return row && (await record(ctx, "PROJECT_DOCUMENT_VERSION", id))?.rev ? createdAt(ctx, kind, id, row.projectId, row.at) : null;
    }
    case "GOAL": {
      const row = await goalsTable(ctx.db).get(id);
      return row ? createdAt(ctx, kind, id, row.projectId, row.createdAt) : null;
    }
    case "MILESTONE_LINK": {
      const row = await depRows(ctx.db).get(id);
      if (!row) return null;
      const requires: Ref[] = [];
      let milestones = 0;
      for (const end of [row.predecessorId, row.successorId]) {
        if (await milestonesTable(ctx.db).get(end)) milestones++, requires.push({ type: "MILESTONE", localId: end });
        else if (await taskRows(ctx.db).get(end)) requires.push({ type: "PROJECT_TASK", localId: end });
        else return null;
      }
      if (!milestones) return null;
      const end = async (localId: string) => ctx.serverId((await milestonesTable(ctx.db).get(localId)) ? "MILESTONE" : "PROJECT_TASK", localId);
      return {
        projectId: row.projectId,
        values: { predecessorId: await end(row.predecessorId), successorId: await end(row.successorId), type: row.type, lagDays: row.lagDays },
        implied: {},
        requires,
      };
    }
    default:
      return null;
  }
}

/** Instants the server also stamps on the record: equal to its stamp they carry nothing of this device. */
const STAMPS = ["createdAt", "completedAt", "lifecycleAt", "raisedAt"];

/** The wire form with every key present, so both sides compare equal. */
const EMPTY: Record<ExtraKind, Fields> = {
  PROJECT: { health: null, initials: null, template: null, weeklyHours: null, createdAt: null, lifecycleAt: null },
  TASK: { createdAt: null, startedAt: null, completedAt: null, showInCalendar: true },
  TASK_PERSONAL: { energy: null, context: null, category: null, labelIds: [], checklist: [], date: "follow", time: null, durationMinutes: null },
  RISK: { watching: false, reviewBy: null, trigger: null, milestoneId: null, taskIds: [], raisedAt: null, checklist: {} },
  FIELD: { position: null, required: false, appliesTo: ["tasks"], url: false },
  WORKFLOW: { states: {} },
  COMMENT: { createdAt: null },
  DOCUMENT: { createdAt: null },
  DOCUMENT_VERSION: { createdAt: null },
  GOAL: { createdAt: null },
  MILESTONE_LINK: { predecessorId: null, successorId: null, type: "FS", lagDays: 0 },
};

type ExtraData = { kind: ExtraKind; targetId: string; data: Record<string, unknown> };

async function write(ctx: AdapterCtx, kind: ExtraKind, id: string, v: Record<string, unknown>): Promise<boolean> {
  const now = ctx.now();
  const bump = <T extends { rev: number; updatedAt: number }>(row: T, patch: Partial<T>): T | null => {
    const next = { ...row, ...patch };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete (next as Record<string, unknown>)[key];
    return same(next, row) ? null : { ...next, rev: row.rev + 1, updatedAt: now };
  };
  const put = async <T extends { rev: number; updatedAt: number }>(table: { put(row: T): PromiseLike<unknown> }, row: T, patch: Partial<T>) => {
    const next = bump(row, patch);
    if (next) await table.put(next);
  };
  const instant = (key: string) => (typeof v[key] === "string" ? (v[key] as string) : undefined);
  switch (kind) {
    case "PROJECT": {
      const row = await projectsTable(ctx.db).get(id);
      if (!row) return false;
      await put(projectsTable(ctx.db), row, {
        health: v.health as never,
        initials: (v.initials as string | null) ?? row.initials,
        template: (v.template as never) ?? row.template,
        capacityHours: v.weeklyHours as number | null,
        createdAt: instant("createdAt") ? Date.parse(instant("createdAt")!) : row.createdAt,
        lifecycleAt: instant("lifecycleAt"),
      });
      return true;
    }
    case "TASK": {
      const row = await taskRows(ctx.db).get(id);
      if (!row) return false;
      const done = (await workflowOf(ctx.db, row.projectId))?.statuses.find((s) => s.id === row.statusId)?.category === "done";
      await put(taskRows(ctx.db), row, {
        createdAt: instant("createdAt") ?? row.createdAt,
        startedAt: instant("startedAt"),
        // An open task keeps none, whatever an earlier completion left behind.
        completedAt: done ? (instant("completedAt") ?? row.completedAt) : undefined,
      });
      // The Personal copy shows the same instants; no other record carries them there.
      const stored = await taskRows(ctx.db).get(id);
      const personal = await tasksTable(ctx.db).get(id);
      if (stored && personal) await put(tasksTable(ctx.db), personal, { createdAt: stored.createdAt, ...(done ? { completedAt: stored.completedAt } : {}) });
      const detail = await detailRows(ctx.db).get(id);
      if (detail) await put(detailRows(ctx.db), detail, { showInCalendar: !!v.showInCalendar });
      else if (!v.showInCalendar) await detailRows(ctx.db).put({ id, projectId: row.projectId, subtasks: [], showInCalendar: false, rev: 1, updatedAt: now });
      return true;
    }
    case "TASK_PERSONAL": {
      const row = await taskRows(ctx.db).get(id);
      const personal = row ? await tasksTable(ctx.db).get(id) : undefined;
      if (!row || !personal) return false;
      const labels = await labelsOfTask(ctx, v.labelIds as string[], personal);
      if (!labels) return false;
      const fields = await taskFields(ctx, row, personal);
      const next = structuredClone(personal) as unknown as Record<string, unknown> & TaskRow;
      const set = (key: string, value: unknown) => {
        if (value === null || (Array.isArray(value) && !value.length)) delete next[key];
        else next[key] = value;
      };
      next.energy = (v.energy ?? null) as TaskRow["energy"];
      set("context", v.context);
      set("category", v.category);
      set("labels", labels.names);
      set("labelDetails", labels.details);
      set("checklist", (v.checklist as Item[]).map((item) => ({ id: item.id, title: item.title, done: item.completed })));
      if (v.date === null) next.date = null;
      else if (!personal.date && row.due) next.date = row.due;
      if (v.time) next.time = v.time as string;
      else if (personal.time && fields.time !== personal.time) next.time = null;
      if (v.durationMinutes) next.durationMinutes = v.durationMinutes as number;
      else if (personal.durationMinutes !== null && personal.durationMinutes !== fields.estimatedMinutes) next.durationMinutes = null;
      if (!same(next, personal)) await tasksTable(ctx.db).put({ ...next, rev: personal.rev + 1, updatedAt: now });
      return true;
    }
    case "RISK": {
      const row = await risksTable(ctx.db).get(id);
      if (!row) return false;
      const local = (type: string, serverId: unknown) => ctx.localId(type, serverId as string);
      const taskIds: string[] = [];
      for (const taskId of v.taskIds as string[]) taskIds.push(await local("PROJECT_TASK", taskId));
      const details = v.checklist as Record<string, { personIsOwner?: boolean; doneOn?: string | null; due?: string | null; taskId?: string | null }>;
      const checklist: NonNullable<RiskRow["checklist"]> = [];
      for (const item of row.checklist ?? []) {
        const extra = details[await ctx.serverId("PROJECT_RISK_ITEM", item.id)];
        const next: NonNullable<RiskRow["checklist"]>[number] = { id: item.id, text: item.text, done: item.done };
        if (extra?.personIsOwner) next.person = item.person ?? LOCAL_PERSON;
        if (extra?.doneOn) next.doneOn = extra.doneOn;
        if (extra?.due) next.due = extra.due;
        if (extra?.taskId) next.taskId = await local("PROJECT_TASK", extra.taskId);
        checklist.push(next);
      }
      // A step the risk itself has not delivered yet.
      if (Object.keys(details).length > checklist.length) return false;
      await put(risksTable(ctx.db), row, {
        status: v.watching && row.status === "open" ? "watching" : !v.watching && row.status === "watching" ? "open" : row.status,
        reviewBy: (v.reviewBy as string | null) ?? undefined,
        trigger: (v.trigger as string | null) ?? undefined,
        milestoneId: v.milestoneId ? await local("MILESTONE", v.milestoneId) : undefined,
        taskIds: taskIds.length || row.taskIds ? taskIds : undefined,
        raisedAt: instant("raisedAt") ?? row.raisedAt,
        ...(row.checklist ? { checklist } : {}),
      });
      return true;
    }
    case "FIELD": {
      const row = await fieldsTable(ctx.db).get(id);
      if (!row) return false;
      const field = { ...row.field, required: !!v.required, appliesTo: v.appliesTo as never };
      if (v.url) field.type = "url";
      else if (field.type === "url") field.type = "text";
      await put(fieldsTable(ctx.db), row, { position: (v.position as number | null) ?? row.position, field });
      return true;
    }
    case "WORKFLOW": {
      const row = await workflowsTable(ctx.db).get(id);
      if (!row) return false;
      const states = v.states as Record<string, { category?: string; wipLimit?: number | null; transitionRole?: "assignee" | "manager" | null }>;
      const statuses = [...row.workflow.statuses];
      const wipLimits: Record<string, number> = { ...row.workflow.wipLimits };
      const transitionRoles: Record<string, "assignee" | "manager"> = { ...row.workflow.transitionRoles };
      let matched = 0;
      for (const [index, status] of statuses.entries()) {
        const state = states[await ctx.serverId("PROJECT_STATUS", `${id}/${status.id}`)];
        if (!state) continue;
        matched++;
        if (state.category) statuses[index] = { ...status, category: state.category as typeof status.category };
        if (state.wipLimit) wipLimits[status.id] = state.wipLimit;
        else delete wipLimits[status.id];
        if (state.transitionRole) transitionRoles[status.id] = state.transitionRole;
        else delete transitionRoles[status.id];
      }
      // The board itself has not delivered every column yet.
      if (matched < Object.keys(states).length) return false;
      const workflow = { ...row.workflow, statuses };
      if (Object.keys(wipLimits).length || row.workflow.wipLimits) workflow.wipLimits = wipLimits;
      if (Object.keys(transitionRoles).length || row.workflow.transitionRoles) workflow.transitionRoles = transitionRoles;
      // The row's revision stays: this is no change of the board to send.
      if (!same(workflow, row.workflow)) await workflowsTable(ctx.db).put({ ...row, workflow, updatedAt: now });
      return true;
    }
    case "COMMENT": {
      const at = instant("createdAt");
      const onTask = await commentRows(ctx.db).get(id);
      if (onTask) {
        if (at) await put(commentRows(ctx.db), onTask, { at, versions: onTask.versions.map((item) => (item.revision === 1 ? { ...item, at } : item)) });
        return true;
      }
      const onRisk = await riskCommentsTable(ctx.db).get(id);
      if (onRisk && at) await put(riskCommentsTable(ctx.db), onRisk, { at });
      return !!onRisk;
    }
    case "DOCUMENT": {
      const row = await documentsTable(ctx.db).get(id);
      if (row && instant("createdAt")) await put(documentsTable(ctx.db), row, { createdAt: instant("createdAt")! });
      return !!row;
    }
    case "DOCUMENT_VERSION": {
      const row = await documentVersionsTable(ctx.db).get(id);
      if (row && instant("createdAt")) await put(documentVersionsTable(ctx.db), row, { at: instant("createdAt")! });
      return !!row;
    }
    case "GOAL": {
      const row = await goalsTable(ctx.db).get(id);
      if (row && instant("createdAt")) await put(goalsTable(ctx.db), row, { createdAt: Date.parse(instant("createdAt")!) });
      return !!row;
    }
    case "MILESTONE_LINK": {
      const end = async (serverId: string) => {
        const task = await ctx.localId("PROJECT_TASK", serverId);
        if (await taskRows(ctx.db).get(task)) return task;
        const milestone = await ctx.localId("MILESTONE", serverId);
        return (await milestonesTable(ctx.db).get(milestone)) ? milestone : null;
      };
      const predecessorId = await end(v.predecessorId as string);
      const successorId = await end(v.successorId as string);
      if (!predecessorId || !successorId) return false;
      const project = (await taskRows(ctx.db).get(successorId)) ?? (await milestonesTable(ctx.db).get(successorId));
      const stored = await depRows(ctx.db).get(id);
      const next = { predecessorId, successorId, type: v.type as never, lagDays: v.lagDays as number };
      if (stored) await put(depRows(ctx.db), stored, next);
      else await depRows(ctx.db).put({ id, projectId: project!.projectId, ...next, rev: 1, updatedAt: now });
      return true;
    }
    default:
      return false;
  }
}

/** Every extra this device could hold: one kind per local table. */
const SOURCES: readonly (readonly [ExtraKind, string])[] = [
  ["PROJECT", "projects"], ["TASK", "projectTasks"], ["TASK_PERSONAL", "projectTasks"], ["RISK", "projectRisks"], ["FIELD", "projectFields"],
  ["WORKFLOW", "projectWorkflows"], ["COMMENT", "projectTaskComments"], ["COMMENT", "projectRiskComments"], ["DOCUMENT", "projectDocuments"],
  ["DOCUMENT_VERSION", "projectDocumentVersions"], ["GOAL", "projectGoals"], ["MILESTONE_LINK", "projectTaskDeps"],
];

/** The extras of one stored row (what a purge must also find on the server before it drops the row). */
export const extrasOfRow = (table: string, row: Record<string, unknown>): string[] => {
  if (table === "tasks") return [extraId("TASK_PERSONAL", String(row.id))];
  if (table === "projectTaskDetails") return [extraId("TASK", String(row.id))];
  return SOURCES.filter(([, name]) => name === table).map(([kind]) => extraId(kind, String(table === "projectWorkflows" ? row.projectId : row.id)));
};

/** Plans an extra that no local edit would bring up again (the server just took its target). */
export async function planExtra(ctx: AdapterCtx, localId: string): Promise<void> {
  const found = await record(ctx, TYPE, localId);
  if (found) return void (await recordsTable(ctx.db).put({ ...found, planned: 1 }));
  const id = await ctx.serverId(TYPE, localId);
  await recordsTable(ctx.db).put({ key: joinKey(TYPE, id), localKey: joinKey(TYPE, localId), type: TYPE, id, localId, scope: "", rev: 0, base: null, baseData: null, deleted: false, gen: 0, planned: 1 });
}

const extra: EntityAdapter<Fields> = {
  type: TYPE,
  order: 90,
  space: "project",
  tables: [...TABLES, "taskLabels"],
  important: ["health", "template", "checklist", "labelIds", "watching", "reviewBy", "trigger", "taskIds", "states", "predecessorId", "successorId", "type", "lagDays", "date", "time"],
  text: [],
  outbox: {
    project: (op) => [extraId("PROJECT", op.entityId)],
    projectTask: (op) => [extraId("TASK", op.entityId), extraId("TASK_PERSONAL", op.entityId)],
    projectTaskDetail: (op) => [extraId("TASK", op.entityId)],
    task: async (op, db) => ((await taskRows(db).get(op.entityId)) ? [extraId("TASK", op.entityId), extraId("TASK_PERSONAL", op.entityId)] : []),
    projectRisk: (op) => [extraId("RISK", op.entityId)],
    projectField: (op) => [extraId("FIELD", op.entityId)],
    projectWorkflow: (op) => [extraId("WORKFLOW", op.entityId)],
    projectTaskComment: (op) => [extraId("COMMENT", op.entityId)],
    projectRiskComment: (op) => [extraId("COMMENT", op.entityId)],
    projectDocument: (op) => [extraId("DOCUMENT", op.entityId)],
    projectGoal: (op) => [extraId("GOAL", op.entityId)],
    projectTaskDependency: (op) => [extraId("MILESTONE_LINK", op.entityId)],
  },
  // First contact with nothing of this device's own but instants: the cloud's instants are the older truth.
  async pristine(ctx, localId) {
    const { kind, id } = split(localId);
    const local = await read(ctx, kind, id);
    return !!local && Object.entries(local.values).every(([key, value]) => STAMPS.includes(key) || same(value, local.implied[key]));
  },
  async listLocal(ctx) {
    const ids: string[] = [];
    for (const [kind, name] of SOURCES) {
      for (const key of await ctx.db.table(name).toCollection().primaryKeys()) ids.push(extraId(kind, String(key)));
    }
    return ids;
  },
  async read(ctx, localId): Promise<LocalRecord | null> {
    const { kind, id } = split(localId);
    const found = await record(ctx, TYPE, localId);
    const base = found?.base as Fields | null | undefined;
    const local = await read(ctx, kind, id);
    if (!local) {
      if (!base) return null;
      const stored = await missing<Fields>(ctx, TYPE, localId, async () => false);
      // A link the person removed (or whose end is gone) is deleted explicitly.
      if (kind === "MILESTONE_LINK" && stored && !stored.waiting && ((await ctx.db.table("tombstones").get(id)) || (await depRows(ctx.db).get(id)))) {
        return { ...stored, fields: null };
      }
      return stored;
    }
    const stop = await gate<Fields>(ctx, local.projectId);
    if (stop !== undefined) return stop;
    // The same moment written in another offset is the server's stamp too.
    for (const key of STAMPS) {
      const mine = local.values[key], theirs = local.implied[key];
      if (typeof mine === "string" && typeof theirs === "string" && Date.parse(mine) === Date.parse(theirs)) local.implied[key] = mine;
    }
    if (!base && same(local.values, local.implied)) return null;
    // A Project shared with this person (never writable here): only the owner keeps extras, so there is none to send.
    if (!base && !(await ownProject(ctx, local.projectId))) return null;
    const values = { ...local.values };
    for (const key of STAMPS) if (base && values[key] !== null && values[key] !== undefined && same(values[key], local.implied[key])) values[key] = base[key] ?? null;
    return {
      fields: { kind, targetId: await ctx.serverId(TARGET[kind], targetLocal(kind, id)), ...values },
      projectLocalId: local.projectId,
      requires: [{ type: TARGET[kind] === "PROJECT_DEPENDENCY" ? "PROJECT" : TARGET[kind], localId: kind === "MILESTONE_LINK" ? local.projectId : targetLocal(kind, id) }, ...(local.requires ?? [])],
    };
  },
  async localIdOf(ctx, _serverId, data) {
    const d = data as ExtraData | null;
    if (!d) return null;
    const target = await ctx.localId(TARGET[d.kind], d.targetId);
    return extraId(d.kind, d.kind === "WORKFLOW" ? target.slice("board:".length) : target);
  },
  toFields(_ctx, data) {
    const d = data as ExtraData;
    const values: Fields = {};
    for (const [key, empty] of Object.entries(EMPTY[d.kind])) {
      const value = d.data[key];
      // `date`: absent follows the task, null means the person cleared the day.
      values[key] = value === undefined ? structuredClone(empty) : value;
    }
    return { kind: d.kind, targetId: d.targetId, ...values };
  },
  command(_ctx, { desired, server, serverData }): Command | null {
    if (!desired) return server?.kind === "MILESTONE_LINK" ? { operation: "PROJECT_EXTRA_DELETE", body: {} } : null;
    if (server && same(desired, server)) return null;
    const { kind, targetId, ...values } = desired;
    const data: Record<string, unknown> = { ...(serverData as ExtraData | null)?.data, ...values };
    if (kind === "TASK_PERSONAL" && data.date === "follow") delete data.date;
    for (const key of ["createdAt", "raisedAt", "position"]) if (data[key] === null) delete data[key];
    return { operation: "PROJECT_EXTRA_SET", ...(server ? {} : { baseRevision: 0 }), body: { kind, targetId, data } };
  },
  async write(ctx, { localId, fields }) {
    const { kind, id } = split(localId);
    const { kind: _kind, targetId: _target, ...values } = fields;
    return write(ctx, kind, id, values);
  },
  async remove(ctx, localId) {
    const { kind, id } = split(localId);
    if (kind === "MILESTONE_LINK") await depRows(ctx.db).delete(id);
  },
};

export const extraAdapters = [extra] as AnyAdapter[];
