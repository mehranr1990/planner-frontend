/*
 * PROJECT_WORKFLOW: the columns of a Project board and the allowed moves between them. The server knows a column by
 * name and one of four statuses; the finer category, the translation key, WIP limits and roles stay per device.
 * Not carried: unpublished drafts, and which of two columns with the same status a task is in.
 */
import type { ProjectWorkflow, WorkflowStatus } from "@/data/project-domain";
import { projectsTable, workflowsTable } from "../../repos/projects/core/rows";
import { seedWorkflow } from "../../repos/projects/core/seed";
import { initialStatusId } from "../../repos/projects/tasks/kit";
import { taskRows } from "../../repos/projects/tasks/rows";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { idsTable, recordsTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter } from "../types";
import { gate, TABLES } from "./projects-shared";
import { KEPT } from "./projects-work";

type ServerStatus = "OPEN" | "IN_PROGRESS" | "DONE" | "CANCELED";
type State = { id: string; label: string; status: ServerStatus };
type Fields = { name: string; states: State[]; edges: string[] };
type Edge = { id: string; fromStateId: string; toStateId: string; requiresApproval: boolean; approvers: unknown[] };
type Data = { scopeId: string; name: string; definition: { states: State[]; edges: Edge[] } };

const TYPE = "PROJECT_WORKFLOW";
// Not the Project's own id: the server wants one of its own for the board (and a non-UUID gets one allocated).
const boardId = (projectId: string) => `board:${projectId}`;
const projectOf = (localId: string) => localId.slice("board:".length);
const STATUS: Record<WorkflowStatus["category"], ServerStatus> = { todo: "OPEN", active: "IN_PROGRESS", review: "IN_PROGRESS", blocked: "IN_PROGRESS", done: "DONE", canceled: "CANCELED" };
const CATEGORY: Record<ServerStatus, WorkflowStatus["category"]> = { OPEN: "todo", IN_PROGRESS: "active", DONE: "done", CANCELED: "canceled" };
const sorted = (states: State[]) => [...states].sort((a, b) => a.id.localeCompare(b.id));

/** Status ids repeat between projects here ("done"): the server id is kept per project. */
const stateId = (ctx: AdapterCtx, projectId: string, statusId: string) => ctx.serverId("PROJECT_STATUS", `${projectId}/${statusId}`);

const projectOfScope = async (ctx: AdapterCtx, scopeId: string) =>
  (await recordsTable(ctx.db).where("type").equals("PROJECT").filter((r) => r.scope === scopeId).first())?.localId ?? null;

const workflow: EntityAdapter<Fields> = {
  type: TYPE,
  order: 63,
  space: "project",
  tables: TABLES,
  important: ["states", "edges"],
  text: [],
  outbox: { projectWorkflow: (op) => [boardId(op.entityId)] },
  listLocal: async (ctx) => ((await workflowsTable(ctx.db).toCollection().primaryKeys()) as string[]).map(boardId),
  async read(ctx, localId) {
    const projectId = projectOf(localId);
    const row = await workflowsTable(ctx.db).get(projectId);
    if (!row) return null;
    const stop = await gate<Fields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    const found = await recordsTable(ctx.db).where("localKey").equals(joinKey(TYPE, localId)).first();
    const ids = new Map<string, string>();
    const states: State[] = [];
    for (const status of row.workflow.statuses.filter((s) => !s.id.startsWith(KEPT))) {
      const id = await stateId(ctx, projectId, status.id);
      ids.set(status.id, id);
      states.push({ id, label: status.name.trim(), status: STATUS[status.category] });
    }
    const edges = Object.entries(row.workflow.transitions).flatMap(([from, list]) => list.flatMap((to) => (ids.has(from) && ids.has(to) ? [`${ids.get(from)}>${ids.get(to)}`] : [])));
    const name = row.workflow.name ?? (found?.base as Fields | null | undefined)?.name ?? (await projectsTable(ctx.db).get(projectId))?.name ?? "Workflow";
    return { fields: { name, states: sorted(states), edges: edges.sort() }, projectLocalId: projectId, requires: [{ type: "PROJECT", localId: projectId }] };
  },
  // A board nobody changed takes the one the account already has.
  pristine: async (ctx, localId) => (await workflowsTable(ctx.db).get(projectOf(localId)))?.rev === 1,
  async localIdOf(ctx, serverId, data) {
    const projectId = data ? await projectOfScope(ctx, (data as Data).scopeId) : null;
    if (!projectId) return null;
    // A Project has one board here: a second one made online is left in the cloud.
    const other = await recordsTable(ctx.db).where("localKey").equals(joinKey(TYPE, boardId(projectId))).first();
    return other?.rev && other.id !== serverId ? null : boardId(projectId);
  },
  toFields(_ctx, data) {
    const d = data as Data;
    return {
      name: d.name,
      states: sorted(d.definition.states.map(({ id, label, status }) => ({ id, label, status }))),
      edges: d.definition.edges.map((e) => `${e.fromStateId}>${e.toStateId}`).sort(),
    };
  },
  async command(ctx, { localId, desired, server, serverData }): Promise<Command | null> {
    if (!desired || (server && same(desired, server))) return null;
    // Approvals are set up online only: an edge that stays keeps them.
    const known = new Map(((serverData as Data | null)?.definition.edges ?? []).map((e) => [`${e.fromStateId}>${e.toStateId}`, e]));
    const edges: Edge[] = [];
    for (const pair of desired.edges) {
      const [fromStateId, toStateId] = pair.split(">") as [string, string];
      const old = known.get(pair);
      edges.push({ id: old?.id ?? (await ctx.serverId("PROJECT_EDGE", `${projectOf(localId)}/${pair}`)), fromStateId, toStateId, requiresApproval: old?.requiresApproval ?? false, approvers: old?.approvers ?? [] });
    }
    const body = { name: desired.name, states: desired.states, edges };
    return server ? { operation: "PROJECT_WORKFLOW_PATCH", body } : { operation: "PROJECT_WORKFLOW_CREATE", baseRevision: 0, body };
  },
  async write(ctx, { localId: board, fields }) {
    const localId = projectOf(board);
    const project = board.startsWith("board:") ? await projectsTable(ctx.db).get(localId) : undefined;
    const row = await workflowsTable(ctx.db).get(localId);
    // A second board of a Project (see `localIdOf`) has no home here and waits, as does one whose Project is not here.
    if (!project || !row) return false;
    const old = row.workflow;
    const free = new Map(old.statuses.filter((status) => !status.id.startsWith(KEPT)).map((status) => [status.id, status]));
    const ids = new Map<string, string>();
    const statuses: WorkflowStatus[] = [];
    // The columns already known by id first, then by name (a new device's board was seeded with the same ones).
    const matched = new Map<string, WorkflowStatus>();
    for (const state of fields.states) {
      const local = free.get((await ctx.localId("PROJECT_STATUS", state.id)).replace(`${localId}/`, ""));
      if (local) free.delete(local.id), matched.set(state.id, local);
    }
    for (const state of fields.states) {
      if (matched.has(state.id)) continue;
      const local = [...free.values()].find((s) => s.name.trim() === state.label && STATUS[s.category] === state.status);
      if (local) free.delete(local.id), matched.set(state.id, local);
    }
    // A column every new Project can have gets its usual id, kind and translation back.
    const defaults = seedWorkflow("kanban", "").statuses;
    for (const state of fields.states) {
      const local = matched.get(state.id) ?? defaults.find((s) => s.name === state.label && STATUS[s.category] === state.status && !old.statuses.some((o) => o.id === s.id));
      const id = local?.id ?? state.id;
      await idsTable(ctx.db).put({ key: joinKey("PROJECT_STATUS", `${localId}/${id}`), server: joinKey("PROJECT_STATUS", state.id) });
      ids.set(state.id, id);
      const category = local && STATUS[local.category] === state.status ? local.category : CATEGORY[state.status];
      const key = local?.name.trim() === state.label ? local.key : undefined;
      statuses.push({ id, name: state.label, category, ...(key ? { key } : {}) });
    }
    // The server keeps no column order: a board that gained columns is laid out by kind, else the order here stays.
    const order = ["todo", "active", "review", "done", "blocked", "canceled"];
    const position = (s: WorkflowStatus) => old.statuses.findIndex((other) => other.id === s.id);
    if (statuses.every((s) => position(s) >= 0)) statuses.sort((a, b) => position(a) - position(b));
    else statuses.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || position(a) - position(b));
    const transitions: Record<string, string[]> = Object.fromEntries(statuses.map((s) => [s.id, []]));
    for (const pair of fields.edges) {
      const [from, to] = pair.split(">") as [string, string];
      if (ids.has(from) && ids.has(to)) transitions[ids.get(from)!]!.push(ids.get(to)!);
    }
    // A task keeps its server status through a board change: it moves to a column of the same one, and where the new
    // board has none its column stays, on this device only.
    const tasks = await taskRows(ctx.db).where("projectId").equals(localId).toArray();
    const moves = new Map<string, string>();
    for (const task of tasks) {
      if (statuses.some((s) => s.id === task.statusId) || moves.has(task.statusId)) continue;
      const was = old.statuses.find((s) => s.id === task.statusId);
      if (!was) {
        moves.set(task.statusId, initialStatusId({ ...old, statuses }));
        continue;
      }
      const same = statuses.find((s) => s.category === was.category) ?? statuses.find((s) => STATUS[s.category] === STATUS[was.category]);
      if (same) moves.set(was.id, same.id);
      else {
        const kept = { ...was, id: was.id.startsWith(KEPT) ? was.id : `${KEPT}${was.id}` };
        statuses.push(kept);
        transitions[kept.id] = statuses[0] ? [statuses[0].id] : [];
        moves.set(was.id, kept.id);
      }
    }
    const next: ProjectWorkflow = {
      ...old,
      statuses,
      transitions,
      ...(old.name !== undefined || fields.name !== project.name ? { name: fields.name } : {}),
    };
    if (same(next, old)) return;
    await workflowsTable(ctx.db).put({ ...row, workflow: { ...next, version: old.version + 1 }, rev: row.rev + 1, updatedAt: ctx.now() });
    for (const task of tasks) {
      const statusId = moves.get(task.statusId);
      if (statusId && statusId !== task.statusId) await taskRows(ctx.db).put({ ...task, statusId, rev: task.rev + 1, updatedAt: ctx.now() });
    }
  },
  async remove() {},
};

export const workflowAdapters = [workflow] as AnyAdapter[];
