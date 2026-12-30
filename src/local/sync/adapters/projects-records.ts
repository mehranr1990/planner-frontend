/*
 * Project structure and content: PHASE, SECTION, MILESTONE, PROJECT_DEPENDENCY, PROJECT_RISK, PROJECT_COMMENT,
 * PROJECT_DOCUMENT(_VERSION), PROJECT_GOAL, PROJECT_CAPACITY_TEMPLATE, PROJECT_MEMBER_ASSIGNMENT.
 */
import type { Table } from "dexie";
import { joinKey } from "../ctx";
import { documentsTable, documentVersionsTable, type DocumentRow } from "../../repos/projects/documents/rows";
import {
  assignmentsTable, capacityTable, goalsTable, milestonesTable, phasesTable, riskCommentsTable, riskHistoryTable, risksTable, type RiskHistoryRow,
  type CapacityRow, type GoalRow, type MemberAssignmentRow, type MilestoneRow, type PhaseRow, type RiskRow,
} from "../../repos/projects/extras/rows";
import { commentRows, depRows, taskRows, taskTombstones, type ProjectTaskDepRow } from "../../repos/projects/tasks/rows";
import { LOCAL_PERSON } from "../../repos/projects/core/rows";
import { riskProbabilityLevel } from "@/data/project-domain";
import { same } from "../merge";
import { recordsTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter, LocalRecord } from "../types";
import { authorOf, busy, checklistChange, gate, missing, ownerMember, phaseOfSection, record, sectionOf, serverDataOf, servedRevision, TABLES, keptForUndo } from "./projects-shared";
import { changed } from "./goals";
import { extraId, planExtra } from "./projects-extras";
import { retiredId } from "./projects-retired";

const byEntity = (...types: string[]): AnyAdapter["outbox"] => Object.fromEntries(types.map((type) => [type, (op) => [op.entityId]]));
const keys = async (table: Table<unknown, string>) => (await table.toCollection().primaryKeys()) as string[];
const exists = async (table: Table<unknown, string>, id: string) => (await table.get(id)) !== undefined;
const put = async <T extends { rev: number; updatedAt: number }>(ctx: AdapterCtx, table: Table<T, string>, stored: T | undefined, row: T) =>
  void (await table.put({ ...row, rev: (stored?.rev ?? 0) + 1, updatedAt: ctx.now() }));
const local = (ctx: AdapterCtx, type: string, serverId: string | null) => (serverId ? ctx.localId(type, serverId) : Promise.resolve(null));
const server = (ctx: AdapterCtx, type: string, localId: string | null | undefined) => (localId ? ctx.serverId(type, localId) : Promise.resolve(null));
const projectOf = async (ctx: AdapterCtx, data: unknown) => ctx.localId("PROJECT", (data as { projectId: string }).projectId);
const at = (ctx: AdapterCtx) => new Date(ctx.now()).toISOString();

/** The usual shape of a Project row adapter. */
function rowAdapter<F extends Record<string, unknown>, R extends { id: string; projectId: string; rev: number; updatedAt: number }>(spec: {
  type: string;
  order: number;
  table: (db: AdapterCtx["db"]) => Table<R, string>;
  outbox: string;
  important: readonly (keyof F & string)[];
  text?: readonly (keyof F & string)[];
  fields: (ctx: AdapterCtx, row: R) => Promise<LocalRecord<F> | null>;
  parent?: (ctx: AdapterCtx, base: F) => Promise<boolean>;
  toFields: EntityAdapter<F>["toFields"];
  command: EntityAdapter<F>["command"];
  write: EntityAdapter<F>["write"];
  remove?: EntityAdapter<F>["remove"];
}): EntityAdapter<F> {
  return {
    type: spec.type,
    order: spec.order,
    space: "project",
    tables: TABLES,
    important: spec.important,
    text: spec.text ?? [],
    outbox: byEntity(spec.outbox),
    listLocal: (ctx) => keys(spec.table(ctx.db) as Table<unknown, string>),
    async read(ctx, localId) {
      const row = await spec.table(ctx.db).get(localId);
      if (!row) return missing<F>(ctx, spec.type, localId, async (base) => (spec.parent ? spec.parent(ctx, base) : true));
      const stop = await gate<F>(ctx, row.projectId);
      if (stop !== undefined) return stop;
      const out = await spec.fields(ctx, row);
      return out && { projectLocalId: row.projectId, ...out };
    },
    toFields: spec.toFields,
    command: spec.command,
    write: spec.write,
    remove: spec.remove ?? (async (ctx, localId) => void (await spec.table(ctx.db).delete(localId))),
  };
}

// ── structure ───────────────────────────────────────────────────────────────────────────────────────────────────────

type PhaseFields = { title: string; position: number; startDate: string | null; endDate: string | null };

const phase = rowAdapter<PhaseFields, PhaseRow>({
  type: "PHASE",
  order: 61,
  table: phasesTable,
  outbox: "projectPhase",
  important: ["title", "startDate", "endDate"],
  fields: async (_ctx, row) => ({ fields: { title: row.name.trim(), position: row.position, startDate: row.start ?? null, endDate: row.end ?? null }, requires: [{ type: "PROJECT", localId: row.projectId }] }),
  toFields(_ctx, data) {
    const p = data as PhaseFields;
    return { title: p.title, position: p.position, startDate: p.startDate ?? null, endDate: p.endDate ?? null };
  },
  async command(ctx, { localId, desired, server: there }): Promise<Command | null> {
    if (!desired) {
      if (!there) return null;
      // The server refuses a phase that still has its section: the section goes first.
      const section = await record(ctx, "SECTION", sectionOf(localId));
      return section && section.rev && !section.deleted ? null : { operation: "PHASE_DELETE", body: {} };
    }
    if (!there) return { operation: "PHASE_CREATE", baseRevision: 0, body: desired };
    const body = changed(desired, there);
    return body ? { operation: "PHASE_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await phasesTable(ctx.db).get(localId);
    await put(ctx, phasesTable(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: await projectOf(ctx, data), rev: 0, updatedAt: 0 }),
      name: fields.title,
      position: fields.position,
      start: fields.startDate,
      end: fields.endDate,
    } as PhaseRow);
  },
});

/*
 * The server files a task under a phase through a section; this device has none. Each phase with tasks gets one section
 * (record localId = sectionOf(phase)), the convention of the online client. Other sections are left alone.
 */
type SectionFields = { phaseId: string | null };

const section: EntityAdapter<SectionFields> = {
  type: "SECTION",
  order: 63,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {
    projectPhase: (op) => [sectionOf(op.entityId)],
    projectTask: async (op, db) => {
      const row = await taskRows(db).get(op.entityId);
      return row?.phaseId ? [sectionOf(row.phaseId)] : [];
    },
  },
  async listLocal(ctx) {
    const used = new Set((await taskRows(ctx.db).toArray()).map((row) => row.phaseId));
    return (await keys(phasesTable(ctx.db) as Table<unknown, string>)).filter((id) => used.has(id)).map(sectionOf);
  },
  async read(ctx, localId) {
    const found = await record(ctx, "SECTION", localId);
    const phaseId = phaseOfSection(localId);
    const row = phaseId ? await phasesTable(ctx.db).get(phaseId) : undefined;
    if (!row) {
      const base = found?.base as SectionFields | null | undefined;
      // This phase's own section goes with the phase (once no task is filed in it); any other section is kept.
      // Without the phase's tombstone the person did not delete it.
      if (!phaseId || !base?.phaseId || !(await ctx.db.table("tombstones").get(phaseId))) {
        return missing<SectionFields>(ctx, "SECTION", localId, async () => false);
      }
      const project = await missing<SectionFields>(ctx, "SECTION", localId, async () => false);
      if (project?.waiting) return project;
      const holding = await recordsTable(ctx.db).where("type").equals("PROJECT_TASK").filter((r) => !r.deleted && r.base?.phaseId === base.phaseId).count();
      return { fields: null, ...(holding ? { requires: [{ type: "BUSY", localId }] } : {}) };
    }
    const stop = await gate<SectionFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    if (!found?.rev && !(await taskRows(ctx.db).where("phaseId").equals(row.id).count())) return null;
    return { fields: { phaseId: await ctx.serverId("PHASE", row.id) }, projectLocalId: row.projectId, requires: [{ type: "PHASE", localId: row.id }] };
  },
  async localIdOf(ctx, serverId, data) {
    const phaseId = (data as { phaseId: string | null } | null)?.phaseId;
    if (!phaseId) return serverId;
    const localId = sectionOf(await ctx.localId("PHASE", phaseId));
    return (await record(ctx, "SECTION", localId)) ? serverId : localId;
  },
  toFields: (_ctx, data) => ({ phaseId: (data as SectionFields).phaseId ?? null }),
  async command(ctx, { localId, desired, server: there }): Promise<Command | null> {
    if (!desired) return there ? { operation: "SECTION_DELETE", body: {} } : null;
    if (!there) {
      const row = await phasesTable(ctx.db).get(phaseOfSection(localId) ?? "");
      return row ? { operation: "SECTION_CREATE", baseRevision: 0, body: { title: row.name.trim(), position: row.position, phaseId: desired.phaseId } } : null;
    }
    return null;
  },
  // Nothing local: the task adapter reads the section's phase from the sync record.
  async write() {},
  async remove() {},
};

type MilestoneFields = { title: string; phaseId: string | null; targetDate: string | null; completed: boolean };

const milestone = rowAdapter<MilestoneFields, MilestoneRow>({
  type: "MILESTONE",
  order: 62,
  table: milestonesTable,
  outbox: "projectMilestone",
  important: ["title", "targetDate", "completed", "phaseId"],
  fields: async (ctx, row) => ({
    fields: { title: row.title.trim(), phaseId: await server(ctx, "PHASE", row.phaseId), targetDate: row.due ?? null, completed: row.done },
    requires: row.phaseId ? [{ type: "PHASE", localId: row.phaseId }] : [{ type: "PROJECT", localId: row.projectId }],
  }),
  toFields(_ctx, data) {
    const m = data as { title: string; phaseId: string | null; targetDate: string | null; completed: boolean | null };
    return { title: m.title, phaseId: m.phaseId ?? null, targetDate: m.targetDate?.slice(0, 10) ?? null, completed: !!m.completed };
  },
  command(_ctx, { desired, server: there }): Command | null {
    if (!desired) return there ? { operation: "MILESTONE_DELETE", body: {} } : null;
    const { completed, ...create } = desired;
    if (!there) return { operation: "MILESTONE_CREATE", baseRevision: 0, body: create };
    const body = changed(desired, there);
    return body ? { operation: "MILESTONE_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await milestonesTable(ctx.db).get(localId);
    await put(ctx, milestonesTable(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: await projectOf(ctx, data), rev: 0, updatedAt: 0 }),
      title: fields.title,
      phaseId: await local(ctx, "PHASE", fields.phaseId),
      due: fields.targetDate,
      done: fields.completed,
    } as MilestoneRow);
  },
});

// ── dependencies ────────────────────────────────────────────────────────────────────────────────────────────────────

type DependencyFields = { predecessorId: string; successorId: string; kind: string; lagDays: number };

/** An end task was deleted on its own: the link is kept here for Undo. */
async function endDeleted(ctx: AdapterCtx, row: { predecessorId: string; successorId: string }): Promise<boolean> {
  for (const id of [row.predecessorId, row.successorId]) if (await keptForUndo(ctx, id)) return true;
  return false;
}

const dependencyBase = rowAdapter<DependencyFields, ProjectTaskDepRow>({
  type: "PROJECT_DEPENDENCY",
  order: 73,
  table: depRows,
  outbox: "projectTaskDependency",
  important: ["kind", "lagDays"],
  // A link that went with a deleted task is retired by the server itself.
  parent: async (ctx, base) =>
    (await exists(taskRows(ctx.db) as Table<unknown, string>, await ctx.localId("PROJECT_TASK", base.predecessorId))) &&
    exists(taskRows(ctx.db) as Table<unknown, string>, await ctx.localId("PROJECT_TASK", base.successorId)),
  async fields(ctx, row) {
    const found = await record(ctx, "PROJECT_DEPENDENCY", row.id);
    // The server retired it with the task. After an Undo it is sent again.
    if (await endDeleted(ctx, row)) return found?.base ? { fields: found.base as DependencyFields } : null;
    // Only task-to-task links are of this type; one with a milestone is a PROJECT_EXTRA.
    if (!found?.base && !((await exists(taskRows(ctx.db) as Table<unknown, string>, row.predecessorId)) && (await exists(taskRows(ctx.db) as Table<unknown, string>, row.successorId)))) return null;
    return {
      fields: {
        predecessorId: await ctx.serverId("PROJECT_TASK", row.predecessorId),
        successorId: await ctx.serverId("PROJECT_TASK", row.successorId),
        kind: row.type,
        lagDays: row.lagDays,
      },
      requires: [
        { type: "PROJECT_TASK", localId: row.predecessorId },
        { type: "PROJECT_TASK", localId: row.successorId },
        ...(await busy(ctx, row.predecessorId, "PROJECT_DEPENDENCY")),
        ...(await busy(ctx, row.successorId, "PROJECT_DEPENDENCY")),
      ],
    };
  },
  toFields(_ctx, data) {
    const d = data as { predecessorId: string; successorId: string; kind: string; lagMinutes: number };
    return { predecessorId: d.predecessorId, successorId: d.successorId, kind: d.kind, lagDays: Math.round(d.lagMinutes / 1440) };
  },
  async command(ctx, { localId, desired, server: there, rev, serverDeleted }): Promise<Command | null> {
    if (!desired) return there ? { operation: "PROJECT_DEPENDENCY_DELETE", body: {} } : null;
    const { lagDays, ...ends } = desired;
    if (!there) {
      // A link sent again (new type, or back with its task) is a new record: the server keeps the old one.
      const resourceId = serverDeleted ? { resourceId: await ctx.serverId("PROJECT_DEPENDENCY_NEXT", `${localId}:${rev}`) } : {};
      return { operation: "PROJECT_DEPENDENCY_CREATE", baseRevision: 0, ...resourceId, body: { ...ends, lagMinutes: lagDays * 1440 } };
    }
    // The type of a link never changes on the server.
    if (desired.kind !== there.kind) return { operation: "PROJECT_DEPENDENCY_DELETE", body: {} };
    return lagDays !== there.lagDays ? { operation: "PROJECT_DEPENDENCY_PATCH", body: { lagMinutes: lagDays * 1440 } } : null;
  },
  async write(ctx, { localId, fields }) {
    const stored = await depRows(ctx.db).get(localId);
    const predecessorId = await ctx.localId("PROJECT_TASK", fields.predecessorId);
    const successorId = await ctx.localId("PROJECT_TASK", fields.successorId);
    const task = await taskRows(ctx.db).get(successorId);
    if (!task) return false;
    // One link per pair here: a record sent again (with its task, or with a new type) takes the old row's place.
    await depRows(ctx.db).filter((row) => row.id !== localId && row.predecessorId === predecessorId && row.successorId === successorId).delete();
    await put(ctx, depRows(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: task.projectId, rev: 0, updatedAt: 0 }),
      predecessorId,
      successorId,
      type: fields.kind as ProjectTaskDepRow["type"],
      lagDays: fields.lagDays,
    } as ProjectTaskDepRow);
  },
});

const dependency: EntityAdapter<DependencyFields> = {
  ...dependencyBase,
  version: 2,
  outbox: {
    ...dependencyBase.outbox,
    // An Undo of a task delete brings its links back.
    projectTask: async (op, db) => (await depRows(db).filter((row) => row.predecessorId === op.entityId || row.successorId === op.entityId).primaryKeys()) as string[],
  },
  localIdOf: (ctx, serverId) => retiredId(ctx, "PROJECT_DEPENDENCY", serverId),
  async remove(ctx, localId) {
    const row = await depRows(ctx.db).get(localId);
    if (row && !(await endDeleted(ctx, row))) await depRows(ctx.db).delete(localId);
  },
};

// ── risks and issues ────────────────────────────────────────────────────────────────────────────────────────────────

type CheckItem = { id: string; title: string; completed: boolean };
type RiskFields = {
  kind: "RISK" | "ISSUE";
  title: string;
  description: string;
  severity: string;
  probability: number | null;
  mitigation: string;
  status: "OPEN" | "MITIGATING" | "RESOLVED" | "CLOSED";
  closeReason: string | null;
  closeNote: string | null;
  checklist: CheckItem[];
};

/** A band picked by hand has no exact number; the server needs one for a risk. */
const BAND = { low: 17, medium: 50, high: 83 } as const;

function riskStatus(row: RiskRow): RiskFields["status"] {
  if (row.status === "closed") return row.closeReason === "resolved" ? "RESOLVED" : "CLOSED";
  return row.status === "mitigating" ? "MITIGATING" : "OPEN";
}

const riskBase = rowAdapter<RiskFields, RiskRow>({
  type: "PROJECT_RISK",
  order: 75,
  table: risksTable,
  outbox: "projectRisk",
  important: ["title", "status", "severity", "probability", "checklist", "closeReason"],
  text: ["description", "mitigation", "closeNote"],
  async fields(ctx, row) {
    const checklist: CheckItem[] = [];
    for (const item of row.checklist ?? []) checklist.push({ id: await ctx.serverId("PROJECT_RISK_ITEM", item.id), title: item.text.trim(), completed: item.done });
    return {
      fields: {
        kind: row.kind === "issue" ? "ISSUE" : "RISK",
        title: row.title.trim(),
        description: row.description ?? "",
        severity: row.severity.toUpperCase(),
        probability: row.kind === "issue" ? null : (row.probabilityPercent ?? BAND[row.probability ?? "medium"]),
        mitigation: row.mitigation ?? "",
        status: riskStatus(row),
        closeReason: row.status === "closed" ? (row.closeReason ?? "accepted") : null,
        closeNote: row.status === "closed" ? (row.closeNote ?? null) : null,
        checklist,
      },
      requires: [{ type: "PROJECT", localId: row.projectId }],
    };
  },
  toFields(_ctx, data) {
    const r = data as RiskFields & { checklist?: (CheckItem & { position: number })[] };
    const closed = r.status === "CLOSED" || r.status === "RESOLVED";
    return {
      kind: r.kind,
      title: r.title,
      description: r.description ?? "",
      severity: r.severity,
      probability: r.probability ?? null,
      mitigation: r.mitigation ?? "",
      // One form for a resolved issue: the online client stores it as CLOSED with the reason.
      status: closed ? (r.closeReason === "resolved" ? "RESOLVED" : "CLOSED") : r.status,
      closeReason: closed ? (r.closeReason ?? "accepted") : null,
      closeNote: closed ? (r.closeNote ?? null) : null,
      checklist: [...(r.checklist ?? [])].sort((a, b) => a.position - b.position).map(({ id, title, completed }) => ({ id, title, completed })),
    };
  },
  async command(ctx, { localId, desired, server: there, serverData }): Promise<Command | null> {
    if (!desired) return there ? { operation: "PROJECT_RISK_DELETE", body: {} } : null;
    const { checklist, closeReason, closeNote, ...scalar } = desired;
    const row = await risksTable(ctx.db).get(localId);
    if (!row) return null;
    const closing = closeReason ? { closeReason, closeNote } : {};
    if (!there) {
      // A converted issue is created by the conversion of its risk, so both stay linked.
      const source = row.fromRiskId ? await risksTable(ctx.db).get(row.fromRiskId) : undefined;
      if (source?.issueId === localId) {
        const data = await serverDataOf(ctx, "PROJECT_RISK", await ctx.serverId("PROJECT_RISK", source.id));
        if (!data?.convertedIssueId) return null;
      }
      const owner = await ownerMember(ctx, row.projectId);
      return { operation: "PROJECT_RISK_CREATE", baseRevision: 0, body: { ...scalar, ...closing, owner } };
    }
    const data = serverData as { owner: unknown; convertedIssueId?: string | null; convertedTaskId?: string | null };
    if (row.issueId && !data.convertedIssueId && !data.convertedTaskId && there.kind === "RISK") {
      const issue = await record(ctx, "PROJECT_RISK", row.issueId);
      if (!issue?.rev && (await risksTable(ctx.db).get(row.issueId))) {
        return { operation: "PROJECT_RISK_CONVERT", body: { id: await ctx.serverId("PROJECT_RISK", row.issueId), targetKind: "ISSUE" } };
      }
    }
    const { checklist: theirs, closeReason: r, closeNote: n, ...other } = there;
    if (changed(scalar, other) || closeReason !== r || closeNote !== n) {
      return { operation: "PROJECT_RISK_PATCH", body: { ...scalar, ...closing, owner: data.owner } };
    }
    const change = checklistChange(checklist, theirs);
    return change ? { operation: "PROJECT_RISK_CHECKLIST", body: change } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await risksTable(ctx.db).get(localId);
    const d = data as { projectId: string; code?: string | null; createdAt: string; createdByActorId?: string; convertedIssueId?: string | null };
    const projectId = stored?.projectId ?? (await ctx.localId("PROJECT", d.projectId));
    const row: RiskRow = structuredClone(
      stored ?? {
        id: localId, projectId, seq: 0, kind: fields.kind === "ISSUE" ? "issue" : "risk", title: fields.title, severity: "medium", status: "open",
        ownerId: LOCAL_PERSON.id, raisedById: await authorOf(ctx, projectId, d.createdByActorId, LOCAL_PERSON.id), raisedAt: d.createdAt ?? at(ctx), rev: 0, updatedAt: 0,
      },
    );
    const code = Number(/(\d+)$/.exec(d.code ?? "")?.[1]);
    if (!stored) row.seq = code || (await risksTable(ctx.db).where("projectId").equals(projectId).count()) + 1;
    row.title = fields.title;
    row.severity = fields.severity.toLowerCase() as RiskRow["severity"];
    if (fields.description) row.description = fields.description;
    else delete row.description;
    if (fields.mitigation) row.mitigation = fields.mitigation;
    else delete row.mitigation;
    if (row.kind === "risk" && fields.probability !== null && (row.probabilityPercent ?? BAND[row.probability ?? "medium"]) !== fields.probability) {
      row.probabilityPercent = fields.probability;
      row.probability = riskProbabilityLevel(fields.probability);
    } else if (row.kind === "risk" && !stored && fields.probability !== null) {
      row.probabilityPercent = fields.probability;
      row.probability = riskProbabilityLevel(fields.probability);
    }
    if (riskStatus(row) !== fields.status || !stored) row.status = fields.status === "OPEN" ? "open" : fields.status === "MITIGATING" ? "mitigating" : "closed";
    if (fields.closeReason) row.closeReason = fields.closeReason as NonNullable<RiskRow["closeReason"]>;
    else delete row.closeReason;
    if (fields.closeNote) row.closeNote = fields.closeNote;
    else delete row.closeNote;
    const known = new Map<string, NonNullable<RiskRow["checklist"]>[number]>();
    for (const item of row.checklist ?? []) known.set(await ctx.serverId("PROJECT_RISK_ITEM", item.id), item);
    const checklist = [];
    for (const item of fields.checklist) {
      checklist.push({ ...(known.get(item.id) ?? { id: await ctx.localId("PROJECT_RISK_ITEM", item.id) }), text: item.title, done: item.completed });
    }
    if (checklist.length || row.checklist) row.checklist = checklist;
    // Conversion link, whichever side arrives first.
    if (d.convertedIssueId) {
      row.issueId = await ctx.localId("PROJECT_RISK", d.convertedIssueId);
      const issue = await risksTable(ctx.db).get(row.issueId);
      if (issue && issue.fromRiskId !== localId) await risksTable(ctx.db).put({ ...issue, fromRiskId: localId });
    }
    const source = (await risksTable(ctx.db).where("projectId").equals(projectId).toArray()).find((other) => other.issueId === localId);
    if (source) row.fromRiskId = source.id;
    await put(ctx, risksTable(ctx.db), stored, row);
  },
  async remove(ctx, localId) {
    for (const table of [riskHistoryTable(ctx.db), riskCommentsTable(ctx.db)] as Table<{ riskId: string }, string>[]) await table.where("riskId").equals(localId).delete();
    await risksTable(ctx.db).delete(localId);
  },
});

// ── comments (task comments and register comments) ──────────────────────────────────────────────────────────────────

type CommentFields = { targetKind: string; targetId: string; body: string };

const comment: EntityAdapter<CommentFields> = {
  type: "PROJECT_COMMENT",
  order: 76,
  space: "project",
  tables: TABLES,
  important: [],
  text: ["body"],
  outbox: byEntity("projectTaskComment", "projectRiskComment"),
  listLocal: async (ctx) => [...(await keys(commentRows(ctx.db) as Table<unknown, string>)), ...(await keys(riskCommentsTable(ctx.db) as Table<unknown, string>))],
  async read(ctx, localId) {
    const onTask = await commentRows(ctx.db).get(localId);
    const onRisk = onTask ? undefined : await riskCommentsTable(ctx.db).get(localId);
    const row = onTask ?? onRisk;
    const parentExists = async (kind: string, id: string) =>
      kind === "TASK" ? exists(taskRows(ctx.db) as Table<unknown, string>, id) : kind === "REGISTER_ITEM" ? exists(risksTable(ctx.db) as Table<unknown, string>, id) : false;
    if (!row) {
      return missing<CommentFields>(ctx, "PROJECT_COMMENT", localId, async (base) =>
        parentExists(base.targetKind, await ctx.localId(base.targetKind === "TASK" ? "PROJECT_TASK" : "PROJECT_RISK", base.targetId)),
      );
    }
    const stop = await gate<CommentFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    const parent = onTask ? onTask.taskId : onRisk!.riskId;
    const type = onTask ? "PROJECT_TASK" : "PROJECT_RISK";
    if (!(await parentExists(onTask ? "TASK" : "REGISTER_ITEM", parent))) return missing<CommentFields>(ctx, "PROJECT_COMMENT", localId, async () => false);
    return {
      fields: { targetKind: onTask ? "TASK" : "REGISTER_ITEM", targetId: await ctx.serverId(type, parent), body: row.body.trim() },
      projectLocalId: row.projectId,
      requires: [{ type, localId: parent }],
    };
  },
  toFields(_ctx, data) {
    const c = data as { target: { kind: string; id: string }; body: string };
    return { targetKind: c.target.kind, targetId: c.target.id, body: c.body };
  },
  async command(ctx, { localId, desired, server: there, rev }): Promise<Command | null> {
    if (!desired) return there ? { operation: "PROJECT_COMMENT_DELETE", body: {} } : null;
    // Every text written here reaches the server in turn, so its history is the same.
    const saves = [...((await commentRows(ctx.db).get(localId))?.versions ?? [])].sort((a, b) => a.revision - b.revision).map((v) => ({ revision: v.revision, body: v.body.trim() }));
    let body = desired.body;
    if (saves.at(-1)?.body === desired.body) {
      if (!there) body = saves[0]!.body;
      else {
        const at = saves.findIndex((v) => v.revision >= rev && v.body === there.body);
        if (at >= 0) body = saves.slice(at + 1).find((v) => v.body !== there.body)?.body ?? desired.body;
      }
    }
    if (!there) return { operation: "PROJECT_COMMENT_CREATE", baseRevision: 0, body: { body, target: { kind: desired.targetKind, id: desired.targetId } } };
    return body !== there.body ? { operation: "PROJECT_COMMENT_PATCH", body: { body } } : null;
  },
  async write(ctx, { localId, fields, data }) {
    // Comments on the Project, a goal or a page have no place on this device: the sync record keeps them.
    if (fields.targetKind !== "TASK" && fields.targetKind !== "REGISTER_ITEM") return;
    const created = (data as { createdAt: string }).createdAt ?? at(ctx);
    if (fields.targetKind === "TASK") {
      const taskId = await ctx.localId("PROJECT_TASK", fields.targetId);
      // A deleted task keeps its rows for Undo: a comment made elsewhere goes there too.
      const task = (await taskRows(ctx.db).get(taskId)) ?? (await taskTombstones(ctx.db).get(taskId));
      if (!task) return false;
      const stored = await commentRows(ctx.db).get(localId);
      await put(ctx, commentRows(ctx.db), stored, {
        ...(stored ?? { id: localId, projectId: task.projectId, taskId, authorId: await authorOf(ctx, task.projectId, (data as { createdByActorId?: string }).createdByActorId, LOCAL_PERSON.id), at: created, rev: 0, updatedAt: 0 }),
        body: fields.body,
        // The history comes from PROJECT_COMMENT_VERSION.
        versions: stored?.versions ?? [],
      });
      return;
    }
    const riskId = await ctx.localId("PROJECT_RISK", fields.targetId);
    const risk = await risksTable(ctx.db).get(riskId);
    if (!risk) return false;
    const stored = await riskCommentsTable(ctx.db).get(localId);
    await put(ctx, riskCommentsTable(ctx.db), stored, { ...(stored ?? { id: localId, projectId: risk.projectId, riskId, authorId: await authorOf(ctx, risk.projectId, (data as { createdByActorId?: string }).createdByActorId, LOCAL_PERSON.id), at: created, rev: 0, updatedAt: 0 }), body: fields.body });
  },
  async remove(ctx, localId) {
    // Its history and instant go with it: forgotten, so that a comment restored with its task gets them again.
    const serverId = await ctx.serverId("PROJECT_COMMENT", localId);
    await recordsTable(ctx.db).where("localKey").equals(joinKey("PROJECT_EXTRA", extraId("COMMENT", localId))).delete();
    await recordsTable(ctx.db).where("type").equals("PROJECT_COMMENT_VERSION").filter((r) => (r.baseData as VersionData | null)?.commentId === serverId).delete();
    const row = await commentRows(ctx.db).get(localId);
    if (row && (await keptForUndo(ctx, row.taskId))) return;
    await commentRows(ctx.db).delete(localId);
    await riskCommentsTable(ctx.db).delete(localId);
  },
};

// ── documents ───────────────────────────────────────────────────────────────────────────────────────────────────────

type DocumentFields = { title: string; body: string };

const document = rowAdapter<DocumentFields, DocumentRow>({
  type: "PROJECT_DOCUMENT",
  order: 77,
  table: documentsTable,
  outbox: "projectDocument",
  important: ["title"],
  text: ["body"],
  fields: async (_ctx, row) =>
    row.retiredAt !== null ? { fields: null } : { fields: { title: row.title.trim(), body: row.body }, requires: [{ type: "PROJECT", localId: row.projectId }] },
  toFields(_ctx, data) {
    const d = data as DocumentFields;
    return { title: d.title, body: d.body };
  },
  async command(ctx, { localId, desired, server: there }): Promise<Command | null> {
    if (!desired) return there ? { operation: "PROJECT_DOCUMENT_DELETE", body: {} } : null;
    // Every save made here reaches the server as its own version, oldest first.
    const saves = (await documentVersionsTable(ctx.db).where("documentId").equals(localId).toArray())
      .sort((a, b) => a.version - b.version)
      .map((v) => ({ version: v.version, title: v.title.trim(), body: v.body }));
    const equals = (a: DocumentFields, b: DocumentFields) => a.title === b.title && a.body === b.body;
    let next: DocumentFields | undefined;
    if (saves.length && equals(saves.at(-1)!, desired)) {
      if (!there) next = saves[0];
      else {
        const reached = await servedRevision(ctx, localId);
        const at = saves.findIndex((v) => v.version >= reached && equals(v, there));
        if (at >= 0) next = saves.slice(at + 1).find((v) => !equals(v, there));
      }
    }
    const body = next ? { title: next.title, body: next.body } : desired;
    if (!there) return { operation: "PROJECT_DOCUMENT_CREATE", baseRevision: 0, body };
    return changed(body, there) ? { operation: "PROJECT_DOCUMENT_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await documentsTable(ctx.db).get(localId);
    const d = data as { projectId: string; createdAt?: string };
    const newer = !!stored && (stored.title !== fields.title || stored.body !== fields.body);
    await put(ctx, documentsTable(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: await ctx.localId("PROJECT", d.projectId), createdAt: d.createdAt ?? at(ctx), version: 1, rev: 0, updatedAt: 0 }),
      title: fields.title,
      body: fields.body,
      retiredAt: null,
      version: (stored?.version ?? 1) + (newer ? 1 : 0),
    } as DocumentRow);
  },
  async remove(ctx, localId) {
    const row = await documentsTable(ctx.db).get(localId);
    if (row && row.retiredAt === null) await documentsTable(ctx.db).put({ ...row, retiredAt: at(ctx), rev: row.rev + 1, updatedAt: ctx.now() });
  },
});

/* Pull only: the server makes a version per publish. A local version with the same number is never overwritten. */
const documentVersion: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_DOCUMENT_VERSION",
  order: 78,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  async read(ctx, localId) {
    return (await record(ctx, "PROJECT_DOCUMENT_VERSION", localId))?.base ? { fields: {} } : null;
  },
  async localIdOf(ctx, _serverId, data) {
    const v = data as { documentId: string; version: number } | null;
    return v ? `${await ctx.localId("PROJECT_DOCUMENT", v.documentId)}:${v.version}` : null;
  },
  toFields: () => ({}),
  command: () => null,
  async write(ctx, { localId, data }) {
    const v = data as { documentId: string; version: number; title: string; body: string; createdAt: string; actorId?: string };
    const documentId = await ctx.localId("PROJECT_DOCUMENT", v.documentId);
    const doc = await documentsTable(ctx.db).get(documentId);
    if (!doc) return false;
    // This device's own save: now the server has it, its instant can follow.
    if (await documentVersionsTable(ctx.db).get(localId)) await planExtra(ctx, extraId("DOCUMENT_VERSION", localId));
    else {
      await documentVersionsTable(ctx.db).put({
        id: localId, projectId: doc.projectId, documentId, version: v.version, title: v.title, body: v.body, at: v.createdAt,
        actorId: await authorOf(ctx, doc.projectId, v.actorId, LOCAL_PERSON.id), rev: 1, updatedAt: ctx.now(),
      });
    }
    // A later save here must not reuse this version number.
    if (doc.version < v.version) await documentsTable(ctx.db).put({ ...doc, version: v.version });
  },
  async remove() {},
};

/*
 * Pull only: the server writes one event per register change. It reads here as one row per changed field, replacing the
 * equal row this device wrote for the same change. History of values the server lacks, and from before Sync, stays.
 */
type RiskEvent = { itemId: string; actorId: string; createdAt: string; before: RegisterSnapshot | null; after: RegisterSnapshot };
type RegisterSnapshot = { severity?: string; probability?: number | null; status?: string; closeReason?: string | null; convertedIssueId?: string | null; convertedTaskId?: string | null };
type HistoryChange = Pick<RiskHistoryRow, "field" | "from" | "to">;

const level = (percent: number) => (percent < 34 ? "low" : percent < 67 ? "medium" : "high");
const closed = (status?: string) => status === "CLOSED" || status === "RESOLVED";

export function riskChanges(before: RegisterSnapshot | null, after: RegisterSnapshot): HistoryChange[] {
  if (!before) return [{ field: "created" }];
  const changes: HistoryChange[] = [];
  const add = (field: HistoryChange["field"], from: string | undefined, to: string) => {
    if (from !== to) changes.push({ field, ...(from === undefined ? {} : { from }), to });
  };
  if (after.severity) add("severity", before.severity?.toLowerCase(), after.severity.toLowerCase());
  if (typeof after.probability === "number") add("probability", typeof before.probability === "number" ? level(before.probability) : undefined, level(after.probability));
  if (closed(after.status) && !closed(before.status)) add("closed", before.status?.toLowerCase(), after.status === "RESOLVED" ? "resolved" : (after.closeReason ?? "accepted"));
  else if (after.status && !closed(after.status)) add("status", before.status?.toLowerCase(), after.status.toLowerCase());
  if ((after.convertedIssueId && !before.convertedIssueId) || (after.convertedTaskId && !before.convertedTaskId)) changes.push({ field: "converted" });
  return changes;
}

const eventRows = (ctx: AdapterCtx, localId: string) => riskHistoryTable(ctx.db).where("id").startsWith(`${localId}:`);

const riskHistory: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_RISK_HISTORY",
  order: 76,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  async read(ctx, localId) {
    if (await eventRows(ctx, localId).count()) return { fields: {} };
    return (await record(ctx, "PROJECT_RISK_HISTORY", localId))?.base ? { fields: {} } : null;
  },
  toFields: () => ({}),
  command: () => null,
  async write(ctx, { localId, data }) {
    const event = data as RiskEvent;
    const riskId = await ctx.localId("PROJECT_RISK", event.itemId);
    const risk = await risksTable(ctx.db).get(riskId);
    // History of an item that was deleted has nowhere to be shown: the sync record keeps it.
    if (!risk) return (await record(ctx, "PROJECT_RISK", riskId))?.deleted ? undefined : false;
    if (await eventRows(ctx, localId).count()) return;
    const actorId = await authorOf(ctx, risk.projectId, event.actorId, LOCAL_PERSON.id);
    const mine = (await riskHistoryTable(ctx.db).where("riskId").equals(riskId).toArray()).filter((row) => !row.id.includes(":"));
    for (const change of riskChanges(event.before, event.after)) {
      const twin = mine.find((row) => row.field === change.field && (change.to === undefined || row.to === change.to));
      if (twin) {
        mine.splice(mine.indexOf(twin), 1);
        await riskHistoryTable(ctx.db).delete(twin.id);
        // It was listed as only on this device until now.
        await recordsTable(ctx.db).where("localKey").equals(joinKey("PROJECT_DEVICE_ONLY", `projectRiskHistory:${twin.id}`)).delete();
      }
      // A conversion's codes exist only here: the row this device made keeps them.
      await riskHistoryTable(ctx.db).put({
        id: `${localId}:${change.field}`, projectId: risk.projectId, riskId, at: event.createdAt, actorId,
        ...(change.field === "converted" && twin ? { from: twin.from, to: twin.to } : {}),
        ...change, rev: 1, updatedAt: ctx.now(),
      } as RiskHistoryRow);
    }
  },
  async remove(ctx, localId) {
    await eventRows(ctx, localId).delete();
  },
};

/* Pull only: the server keeps each text of a comment. */
type VersionData = { commentId: string; revision: number; body: string | null; createdAt: string };
/* Pull only: the server's own audit trail. Kept in its sync record; this app writes its own activity entries. */
const activity: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_ACTIVITY",
  order: 78,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  read: async (ctx, localId) => ((await record(ctx, "PROJECT_ACTIVITY", localId))?.base ? { fields: {} } : null),
  toFields: () => ({}),
  command: () => null,
  async write() {},
  async remove() {},
};

const commentVersion: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_COMMENT_VERSION",
  order: 77,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  read: async (ctx, localId) => ((await record(ctx, "PROJECT_COMMENT_VERSION", localId))?.base ? { fields: {} } : null),
  toFields: () => ({}),
  command: () => null,
  async write(ctx, { data }) {
    const v = data as VersionData;
    const commentId = await ctx.localId("PROJECT_COMMENT", v.commentId);
    const row = await commentRows(ctx.db).get(commentId);
    // Comments on a Project, goal or document have no row here (cloud-only.ts shows them).
    const comment = await record(ctx, "PROJECT_COMMENT", commentId);
    const target = ((comment?.shadow?.data ?? comment?.baseData) as { target?: { kind: string } } | undefined)?.target?.kind;
    if (target && target !== "TASK") return;
    // A register comment has no history here; a task comment may still be on its way.
    if (!row) return (await riskCommentsTable(ctx.db).get(commentId)) || v.body === null || comment?.deleted ? undefined : false;
    if (v.body === null) return;
    const mine = row.versions.find((item) => item.revision === v.revision);
    if (mine?.body === v.body) return;
    const next = { revision: v.revision, body: v.body, at: v.revision === 1 ? row.at : v.createdAt };
    const versions = [...row.versions.filter((item) => item.revision !== v.revision), next].sort((a, b) => a.revision - b.revision);
    await commentRows(ctx.db).put({ ...row, versions, rev: row.rev + 1, updatedAt: ctx.now() });
  },
  async remove() {},
};

// ── goals ───────────────────────────────────────────────────────────────────────────────────────────────────────────

type GoalFields = { title: string; horizon: "SHORT_TERM" | "LONG_TERM"; description: string | null; status: string; progress: number; milestoneId: string | null };

const goal = rowAdapter<GoalFields, GoalRow>({
  type: "PROJECT_GOAL",
  order: 79,
  table: goalsTable,
  outbox: "projectGoal",
  important: ["title", "status", "progress", "milestoneId"],
  text: ["description"],
  fields: async (ctx, row) => ({
    fields: {
      title: row.title.trim(),
      horizon: row.horizon,
      description: row.description || null,
      status: row.status,
      progress: row.progress,
      milestoneId: await server(ctx, "MILESTONE", row.milestoneId),
    },
    requires: row.milestoneId ? [{ type: "MILESTONE", localId: row.milestoneId }] : [{ type: "PROJECT", localId: row.projectId }],
  }),
  toFields(_ctx, data) {
    const g = data as GoalFields & { manualProgress: string };
    return { title: g.title, horizon: g.horizon, description: g.description || null, status: g.status, progress: Math.round(Number(g.manualProgress)), milestoneId: g.milestoneId ?? null };
  },
  command(_ctx, { desired, server: there }): Command | null {
    if (!desired) return null; // goals are never deleted
    const { title, horizon, description, status, progress, milestoneId } = desired;
    if (!there) {
      return {
        operation: "PROJECT_GOAL_CREATE",
        baseRevision: 0,
        body: { title, horizon, description, milestoneId, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      };
    }
    const body = changed({ title, horizon, description, status }, { title: there.title, horizon: there.horizon, description: there.description, status: there.status });
    if (body || progress !== there.progress) return { operation: "PROJECT_GOAL_PATCH", body: { ...body, ...(progress !== there.progress ? { manualProgress: String(progress) } : {}) } };
    return milestoneId !== there.milestoneId ? { operation: "PROJECT_GOAL_SET_MILESTONE", body: { milestoneId } } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await goalsTable(ctx.db).get(localId);
    await put(ctx, goalsTable(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: await projectOf(ctx, data), createdAt: Date.parse((data as { createdAt?: string }).createdAt ?? "") || ctx.now(), rev: 0, updatedAt: 0 }),
      title: fields.title,
      horizon: fields.horizon,
      description: fields.description,
      status: fields.status,
      progress: fields.progress,
      milestoneId: await local(ctx, "MILESTONE", fields.milestoneId),
    } as GoalRow);
  },
});

// ── capacity and assignments ────────────────────────────────────────────────────────────────────────────────────────

type CapacityFields = { template: CapacityRow["template"] };
const capacityId = (projectId: string) => `${projectId}:${LOCAL_PERSON.id}`;

const capacity: EntityAdapter<CapacityFields> = {
  type: "PROJECT_CAPACITY_TEMPLATE",
  order: 80,
  space: "project",
  tables: TABLES,
  important: ["template"],
  text: [],
  outbox: byEntity("projectCapacity"),
  listLocal: async (ctx) => (await capacityTable(ctx.db).toArray()).map((row) => row.id),
  async read(ctx, localId) {
    const row = await capacityTable(ctx.db).get(localId);
    if (!row) return missing<CapacityFields>(ctx, "PROJECT_CAPACITY_TEMPLATE", localId, async () => false);
    const stop = await gate<CapacityFields>(ctx, row.projectId);
    if (stop !== undefined) return stop;
    const t = row.template;
    return {
      fields: { template: t ? { timezone: t.timezone, effectiveFrom: t.effectiveFrom, weekdays: [...t.weekdays] } : null },
      projectLocalId: row.projectId,
      requires: [{ type: "PROJECT", localId: row.projectId }],
    };
  },
  async localIdOf(ctx, serverId, data) {
    const d = data as { projectId: string; member: { accessId: string } } | null;
    if (!d) return null;
    const projectId = await ctx.localId("PROJECT", d.projectId);
    const owner = await ownerMember(ctx, projectId);
    return owner?.accessId === d.member.accessId ? capacityId(projectId) : serverId;
  },
  toFields(_ctx, data) {
    const t = (data as CapacityFields).template;
    return { template: t ? { timezone: t.timezone, effectiveFrom: t.effectiveFrom, weekdays: [...t.weekdays] } : null };
  },
  async command(ctx, { localId, desired, server: there }): Promise<Command | null> {
    const row = await capacityTable(ctx.db).get(localId);
    if (!desired || !row) return null;
    const member = await ownerMember(ctx, row.projectId);
    if (!member || (there && same(there.template, desired.template))) return null;
    return { operation: "PROJECT_CAPACITY_TEMPLATE_SET", resourceId: null, ...(there ? {} : { baseRevision: 1 }), body: { member, template: desired.template } };
  },
  async write(ctx, { localId, fields, data }) {
    // Another member's pattern has no place on this device.
    if (!localId.endsWith(`:${LOCAL_PERSON.id}`)) return;
    const stored = await capacityTable(ctx.db).get(localId);
    await put(ctx, capacityTable(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: await projectOf(ctx, data), personId: LOCAL_PERSON.id, rev: 1, updatedAt: 0 }),
      template: fields.template,
    } as CapacityRow);
  },
  async remove(ctx, localId) {
    await capacityTable(ctx.db).delete(localId);
  },
};

type AssignmentFields = { kind: "PHASE" | "SECTION" | "MILESTONE"; targetId: string; revoked: boolean };

const assignment = rowAdapter<AssignmentFields, MemberAssignmentRow>({
  type: "PROJECT_MEMBER_ASSIGNMENT",
  order: 81,
  table: assignmentsTable,
  outbox: "projectMemberAssignment",
  important: ["revoked"],
  async fields(ctx, row) {
    const { kind, id } = row.target;
    return {
      fields: { kind, targetId: await ctx.serverId(kind, id), revoked: row.revokedAt !== null },
      requires: [{ type: kind, localId: id }],
    };
  },
  toFields(_ctx, data) {
    const a = data as { target: { kind: AssignmentFields["kind"]; id: string }; revokedAt: string | null };
    return { kind: a.target.kind, targetId: a.target.id, revoked: a.revokedAt !== null };
  },
  async command(ctx, { localId, desired, server: there }): Promise<Command | null> {
    if (!desired || desired.revoked) return there && !there.revoked ? { operation: "PROJECT_MEMBER_ASSIGNMENT_DELETE", body: {} } : null;
    const row = await assignmentsTable(ctx.db).get(localId);
    if (there || !row) return null;
    const member = await ownerMember(ctx, row.projectId);
    return member ? { operation: "PROJECT_MEMBER_ASSIGNMENT_CREATE", baseRevision: 0, body: { accessId: member.accessId, target: { kind: desired.kind, id: desired.targetId } } } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await assignmentsTable(ctx.db).get(localId);
    const seat = await ownerMember(ctx, await projectOf(ctx, data));
    // Another member's assignment is not this person's: the sync record keeps it.
    if (seat && (data as { accessId: string }).accessId !== seat.accessId) return;
    const targetId = await ctx.localId(fields.kind, fields.targetId);
    // The name is the one the assignment was made with; only a new row looks it up.
    const name =
      stored?.target.id === targetId
        ? stored.target.name
        : fields.kind === "PHASE" ? (await phasesTable(ctx.db).get(targetId))?.name : fields.kind === "MILESTONE" ? (await milestonesTable(ctx.db).get(targetId))?.title : undefined;
    // Sections have no local form: such an assignment stays in the sync record.
    if (fields.kind === "SECTION") return;
    if (name === undefined) return false;
    await put(ctx, assignmentsTable(ctx.db), stored, {
      ...(stored ?? { id: localId, projectId: await projectOf(ctx, data), personId: LOCAL_PERSON.id, rev: 0, updatedAt: 0 }),
      target: { kind: fields.kind, id: targetId, name },
      revokedAt: fields.revoked ? (stored?.revokedAt ?? (data as { revokedAt: string | null }).revokedAt ?? at(ctx)) : null,
    } as MemberAssignmentRow);
  },
});

export const recordAdapters = [phase, milestone, section, dependency, riskBase, riskHistory, comment, commentVersion, activity, document, documentVersion, goal, capacity, assignment] as AnyAdapter[];
