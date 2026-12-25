import type { CustomField } from "@/data/project-domain";
import type {
  ChecklistState,
  CommentVersion,
  FieldSearchHit,
  FieldSearchOperator,
  ProjectWorkRepository,
  TaskActivityEntry,
  TaskFieldKind,
  TaskFields,
  TaskFieldValue,
  TaskWorkflowState,
  WorkLogEntry,
} from "@/data/project-work-domain";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { LocalRepoContext } from "../../shared/context";
import { LOCAL_PERSON } from "../core/rows";
import { atomic, categoryOf, readableScope, registeredKit, validDay, writableScope, type Kit, type ProjectTaskExtras } from "./kit";
import {
  checklistRows,
  commentRows,
  fieldValueRows,
  taskRows,
  workLogRows,
  type ProjectTaskCommentRow,
  type ProjectTaskFieldValueRow,
  type ProjectTaskWorkLogRow,
} from "./rows";

/*
 * Task-level members of ProjectWorkRepository (checklist, work logs, custom field values, comment edit/delete/history, task activity,
 * workflow binding). Same rules as the rest of the lane: one writeAtomic, Project gate inside, rev + baseRev, private text (comment
 * bodies, free-text field values) stays in the rows and never in an outbox payload.
 * Refused: approvals (no second person to decide), metadata history (never recorded), linkGoal (project goals hold no task link locally).
 */

const TITLE_MAX = 300;
const MAX_LOG_SECONDS = 24 * 3600;

const KIND: Record<CustomField["type"], TaskFieldKind> = {
  text: "TEXT",
  url: "TEXT",
  number: "NUMBER",
  date: "DATE",
  checkbox: "BOOLEAN",
  "single-select": "SINGLE_SELECT",
  "multi-select": "MULTI_SELECT",
  person: "PERSON",
};

interface FieldDef {
  id: string;
  field: Omit<CustomField, "valueCount">;
}

async function fieldDefs(db: LocalDb, projectId: string): Promise<FieldDef[]> {
  const table = db.tables.find((candidate) => candidate.name === "projectFields");
  if (!table) return [];
  const rows = (await table.where("projectId").equals(projectId).toArray()) as (FieldDef & { position: number })[];
  return rows.filter((row) => row.field.appliesTo.includes("tasks")).sort((a, b) => a.position - b.position);
}

function display(def: FieldDef, value: ProjectTaskFieldValueRow["value"] | null): string | null {
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return value.join(", ");
  return def.field.type === "person" ? LOCAL_PERSON.name : value;
}

/** Hours logged on a task (non-voided logs); also the default of `detail.loggedHours`. */
export async function loggedHoursOf(db: LocalDb, taskId: string): Promise<number> {
  const logs = await workLogRows(db).where("taskId").equals(taskId).toArray();
  return Math.round((logs.filter((log) => !log.voided).reduce((sum, log) => sum + log.seconds, 0) / 3600) * 100) / 100;
}

/** Label/value pairs of the task's custom field values (default of `detail.customFields`). */
export async function customFieldsOf(db: LocalDb, projectId: string, taskId: string): Promise<{ label: string; value: string }[]> {
  const [defs, values] = await Promise.all([fieldDefs(db, projectId), fieldValueRows(db).where("taskId").equals(taskId).toArray()]);
  return values.flatMap((row) => {
    const def = defs.find((item) => item.id === row.fieldId);
    const text = def ? display(def, row.value) : null;
    return def && text !== null ? [{ label: def.field.name, value: text }] : [];
  });
}

function checkValue(def: FieldDef, value: NonNullable<TaskFieldValue["value"]>): ProjectTaskFieldValueRow["value"] {
  const { field } = def;
  const bad = () => new RepositoryError("invalid", `Not a valid ${field.type} value`);
  switch (field.type) {
    case "text":
    case "url":
      if (typeof value !== "string") throw bad();
      return value;
    case "number": {
      const n = typeof value === "string" ? Number(value) : NaN;
      if (typeof value !== "string" || value.trim() === "" || !Number.isFinite(n) || (field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) throw bad();
      return value.trim();
    }
    case "date":
      if (typeof value !== "string" || !validDay(value)) throw bad();
      return value;
    case "checkbox":
      if (typeof value !== "boolean") throw bad();
      return value;
    case "single-select":
      if (typeof value !== "string" || !(field.options ?? []).includes(value)) throw bad();
      return value;
    case "multi-select":
      if (!Array.isArray(value) || value.some((item) => !(field.options ?? []).includes(item))) throw bad();
      return [...new Set(value as string[])];
    case "person":
      if (value !== LOCAL_PERSON.id) throw bad();
      return value;
  }
}

const workLogEntry = (row: ProjectTaskWorkLogRow): WorkLogEntry => ({ id: row.id, startedAt: row.startedAt, endedAt: row.endedAt, seconds: row.seconds, voided: row.voided, revision: row.rev, actor: LOCAL_PERSON, mine: true });

export function createProjectWorkTaskMethods(db: LocalDb, ctx: LocalRepoContext, extras: ProjectTaskExtras = {}): Partial<ProjectWorkRepository> {
  const kit = (): Kit => {
    const registered = registeredKit(db);
    return registered ? { ...registered, extras: { ...registered.extras, ...extras } } : { db, ctx, coupling: undefined, extras };
  };
  const tables = ["projectFields"];
  const write = <T>(work: Parameters<typeof atomic<T>>[1]) => atomic(kit(), work, tables);

  const taskIn = async (projectId: string, taskId: string) => {
    const row = await taskRows(db).get(taskId);
    if (!row || row.projectId !== projectId) throw new RepositoryError("not-found", `No task ${taskId}`);
    return row;
  };

  const checklistState = async (taskId: string): Promise<ChecklistState> => {
    const row = await checklistRows(db).get(taskId);
    const items = (row?.items ?? []).map((item) => ({ ...item }));
    return { revision: row?.rev ?? 0, items, done: items.filter((item) => item.completed).length, total: items.length };
  };

  /** One transaction: gate, task exists, mutate the lazily created checklist row, store it with its op. */
  async function editChecklist(projectId: string, taskId: string, mutate: (items: { id: string; title: string; completed: boolean }[]) => void): Promise<ChecklistState> {
    await write(async (emit) => {
      await writableScope(db, projectId);
      await taskIn(projectId, taskId);
      const before = await checklistRows(db).get(taskId);
      const items = structuredClone(before?.items ?? []);
      mutate(items);
      const next = { id: taskId, projectId, items, rev: (before?.rev ?? 0) + 1, updatedAt: ctx.clock() };
      await checklistRows(db).put(next);
      const payload = { id: taskId, projectId, items: items.map((item) => ({ ...item })) };
      emit(before ? { entityType: "projectTaskChecklist", entityId: taskId, op: "update", baseRev: before.rev, payload } : { entityType: "projectTaskChecklist", entityId: taskId, op: "create", payload });
    });
    return checklistState(taskId);
  }

  const itemTitle = (title: string): string => {
    const text = title.trim();
    if (!text || text.length > TITLE_MAX) throw new RepositoryError("invalid", "A checklist item needs a title (up to 300 characters)");
    return text;
  };

  async function fieldsOf(projectId: string, taskId: string): Promise<TaskFields> {
    const row = await taskIn(projectId, taskId);
    const [defs, values] = await Promise.all([fieldDefs(db, projectId), fieldValueRows(db).where("taskId").equals(taskId).toArray()]);
    return {
      sourceRevision: row.rev,
      fields: defs.map((def) => {
        const stored = values.find((item) => item.fieldId === def.id)?.value ?? null;
        return {
          fieldId: def.id,
          version: 1,
          name: def.field.name,
          kind: KIND[def.field.type],
          options: (def.field.options ?? []).map((option) => ({ id: option, label: option })),
          value: stored,
          display: display(def, stored),
        };
      }),
      members: [{ id: LOCAL_PERSON.id, generation: 1, name: LOCAL_PERSON.name }],
    };
  }

  const commentIn = async (projectId: string, taskId: string, commentId: string): Promise<ProjectTaskCommentRow> => {
    const row = await commentRows(db).get(commentId);
    if (!row || row.projectId !== projectId || row.taskId !== taskId) throw new RepositoryError("not-found", `No comment ${commentId}`);
    return row;
  };

  const refuse = (feature: string) => async (): Promise<never> => {
    throw new LocalUnavailableError(feature);
  };

  async function workflowOf(projectId: string, taskId: string): Promise<TaskWorkflowState> {
    const scope = await readableScope(db, projectId);
    const row = await taskIn(projectId, taskId);
    const status = scope.workflow.statuses.find((item) => item.id === row.statusId);
    // The workflow is edited in place by the owner and every task follows the published version: no migration target, no approvals.
    return { binding: { workflowId: projectId, version: scope.workflow.version, stateId: row.statusId, stateLabel: status?.name ?? row.statusId }, moveTo: null, approvals: [] };
  }

  async function listLogs(projectId: string, taskId: string): Promise<readonly WorkLogEntry[]> {
    await readableScope(db, projectId);
    await taskIn(projectId, taskId);
    return (await workLogRows(db).where("taskId").equals(taskId).toArray()).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id)).map(workLogEntry);
  }

  return {
    // ── PRJ-2 ──
    workflowOf,
    bindToLatest: workflowOf,
    decideApproval: refuse("project-approvals"),
    history: refuse("project-task-metadata-history"),

    // ── PRJ-3 ──
    fields: (projectId, taskId) => readableScope(db, projectId).then(() => fieldsOf(projectId, taskId)),

    async setFieldValue(projectId, taskId, fieldId, value) {
      await write(async (emit) => {
        await writableScope(db, projectId);
        await taskIn(projectId, taskId);
        const def = (await fieldDefs(db, projectId)).find((item) => item.id === fieldId);
        if (!def) throw new RepositoryError("not-found", `No field ${fieldId}`);
        const id = `${taskId}:${fieldId}`;
        const before = await fieldValueRows(db).get(id);
        // Free text is private: the op names the value only for structured kinds.
        const structured = def.field.type !== "text" && def.field.type !== "url";
        const payloadOf = (stored: ProjectTaskFieldValueRow["value"] | null) => ({ id, projectId, taskId, fieldId, ...(structured ? { value: stored } : {}) });
        if (value === null || (Array.isArray(value) && value.length === 0) || value === "") {
          if (!before) return;
          await fieldValueRows(db).delete(id);
          const at = ctx.clock();
          await db.table("tombstones").put({ id, entityType: "projectTaskFieldValue", deletedAt: at, updatedAt: at, rev: before.rev });
          emit({ entityType: "projectTaskFieldValue", entityId: id, op: "delete", baseRev: before.rev, payload: { id } });
          return;
        }
        const stored = checkValue(def, value);
        if (before && JSON.stringify(before.value) === JSON.stringify(stored)) return;
        const next: ProjectTaskFieldValueRow = { id, projectId, taskId, fieldId, value: stored, rev: (before?.rev ?? 0) + 1, updatedAt: ctx.clock() };
        await fieldValueRows(db).put(next);
        emit(before ? { entityType: "projectTaskFieldValue", entityId: id, op: "update", baseRev: before.rev, payload: payloadOf(stored) } : { entityType: "projectTaskFieldValue", entityId: id, op: "create", payload: payloadOf(stored) });
      });
      return fieldsOf(projectId, taskId);
    },

    async searchByField(projectId, input: { fieldId: string; operator: FieldSearchOperator; value: string | boolean }): Promise<readonly FieldSearchHit[]> {
      const scope = await readableScope(db, projectId);
      const def = (await fieldDefs(db, projectId)).find((item) => item.id === input.fieldId);
      if (!def) throw new RepositoryError("not-found", `No field ${input.fieldId}`);
      const values = (await fieldValueRows(db).where("fieldId").equals(input.fieldId).toArray()).filter((row) => row.projectId === projectId);
      const numeric = def.field.type === "number";
      const matches = (stored: ProjectTaskFieldValueRow["value"]): boolean => {
        if (input.operator === "HAS") return Array.isArray(stored) ? stored.includes(String(input.value)) : String(stored).toLocaleLowerCase().includes(String(input.value).toLocaleLowerCase());
        if (input.operator === "EQ") return String(stored) === String(input.value);
        if (typeof stored === "boolean" || Array.isArray(stored)) return false;
        const a = numeric ? Number(stored) : stored;
        const b = numeric ? Number(input.value) : String(input.value);
        return input.operator === "GT" ? a > b : input.operator === "GTE" ? a >= b : input.operator === "LT" ? a < b : a <= b;
      };
      const hits: FieldSearchHit[] = [];
      for (const value of values) {
        if (!matches(value.value)) continue;
        const task = await taskRows(db).get(value.taskId);
        if (!task) continue;
        const category = categoryOf(scope.workflow, task.statusId);
        hits.push({ id: task.id, title: task.title, status: category === "done" ? "DONE" : category === "canceled" ? "CANCELED" : category === "active" || category === "review" ? "IN_PROGRESS" : "OPEN" });
      }
      return hits;
    },

    async checklist(projectId, taskId) {
      await readableScope(db, projectId);
      await taskIn(projectId, taskId);
      return checklistState(taskId);
    },
    async addChecklistItem(projectId, taskId, title) {
      const text = itemTitle(title);
      return editChecklist(projectId, taskId, (items) => void items.push({ id: ctx.newId(), title: text, completed: false }));
    },
    updateChecklistItem: (projectId, taskId, itemId, patch) =>
      editChecklist(projectId, taskId, (items) => {
        const item = items.find((candidate) => candidate.id === itemId);
        if (!item) throw new RepositoryError("not-found", `No checklist item ${itemId}`);
        if (patch.title !== undefined) item.title = itemTitle(patch.title);
        if (patch.completed !== undefined) item.completed = patch.completed;
      }),
    removeChecklistItem: (projectId, taskId, itemId) =>
      editChecklist(projectId, taskId, (items) => {
        const at = items.findIndex((candidate) => candidate.id === itemId);
        if (at < 0) throw new RepositoryError("not-found", `No checklist item ${itemId}`);
        items.splice(at, 1);
      }),

    workLogs: listLogs,
    async addWorkLog(projectId, taskId, { startedAt, endedAt }) {
      const start = Date.parse(startedAt);
      const end = Date.parse(endedAt);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new RepositoryError("invalid", "A work log ends after it starts");
      const seconds = Math.round((end - start) / 1000);
      if (seconds > MAX_LOG_SECONDS) throw new RepositoryError("invalid", "A work log is at most 24 hours");
      await write(async (emit) => {
        await writableScope(db, projectId);
        await taskIn(projectId, taskId);
        const row: ProjectTaskWorkLogRow = { id: ctx.newId(), projectId, taskId, startedAt, endedAt, seconds, voided: false, rev: 1, updatedAt: ctx.clock() };
        await workLogRows(db).add(row);
        emit({ entityType: "projectTaskWorkLog", entityId: row.id, op: "create", payload: { id: row.id, projectId, taskId, startedAt, endedAt, seconds } });
      });
      return listLogs(projectId, taskId);
    },
    async voidWorkLog(projectId, taskId, logId) {
      await write(async (emit) => {
        await writableScope(db, projectId);
        const before = await workLogRows(db).get(logId);
        if (!before || before.projectId !== projectId || before.taskId !== taskId) throw new RepositoryError("not-found", `No work log ${logId}`);
        if (before.voided) return;
        const next = { ...before, voided: true, rev: before.rev + 1, updatedAt: ctx.clock() };
        await workLogRows(db).put(next);
        emit({ entityType: "projectTaskWorkLog", entityId: logId, op: "update", baseRev: before.rev, payload: { id: logId, projectId, taskId, startedAt: before.startedAt, endedAt: before.endedAt, seconds: before.seconds, voided: true } });
      });
      return listLogs(projectId, taskId);
    },

    async editComment(projectId, taskId, commentId, body) {
      const text = body.trim();
      if (!text) throw new RepositoryError("invalid", "Empty comment");
      await write(async (emit) => {
        await writableScope(db, projectId);
        const before = await commentIn(projectId, taskId, commentId);
        if (before.body === text) return;
        const revision = before.versions.length + 1;
        const next: ProjectTaskCommentRow = { ...before, body: text, versions: [...before.versions, { revision, body: text, at: ctx.now() }], rev: before.rev + 1, updatedAt: ctx.clock() };
        await commentRows(db).put(next);
        emit({ entityType: "projectTaskComment", entityId: commentId, op: "update", baseRev: before.rev, payload: { id: commentId, projectId, taskId, authorId: before.authorId, at: before.at, rev: next.rev } });
      });
    },
    async deleteComment(projectId, taskId, commentId) {
      await write(async (emit) => {
        await writableScope(db, projectId);
        const before = await commentIn(projectId, taskId, commentId);
        const at = ctx.clock();
        await commentRows(db).delete(commentId);
        await db.table("tombstones").put({ id: commentId, entityType: "projectTaskComment", deletedAt: at, updatedAt: at, rev: before.rev });
        emit({ entityType: "projectTaskComment", entityId: commentId, op: "delete", baseRev: before.rev, payload: { id: commentId } });
      });
    },
    async commentHistory(projectId, taskId, commentId): Promise<readonly CommentVersion[]> {
      await readableScope(db, projectId);
      const row = await commentIn(projectId, taskId, commentId);
      return row.versions.map((version) => ({ ...version, actor: LOCAL_PERSON }));
    },

    async activity(projectId, taskId): Promise<readonly TaskActivityEntry[]> {
      await readableScope(db, projectId);
      const row = await taskIn(projectId, taskId);
      // Derived from what is stored (no separate log): creation, comments and work logs; the last change is the current status.
      const [comments, logs] = await Promise.all([commentRows(db).where("taskId").equals(taskId).toArray(), workLogRows(db).where("taskId").equals(taskId).toArray()]);
      const entries: TaskActivityEntry[] = [
        { id: `${taskId}-created`, at: row.createdAt, actor: LOCAL_PERSON, action: "task.created" },
        ...(row.rev > 1 ? [{ id: `${taskId}-updated`, at: row.modifiedAt, actor: LOCAL_PERSON, action: "task.updated" }] : []),
        ...comments.map((comment) => ({ id: comment.id, at: comment.at, actor: LOCAL_PERSON, action: "comment.added" })),
        ...logs.map((log) => ({ id: log.id, at: log.endedAt, actor: LOCAL_PERSON, action: log.voided ? "worklog.voided" : "worklog.added" })),
      ];
      return entries.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
    },

    linkGoal: refuse("project-goal-task-link"),
  };
}
