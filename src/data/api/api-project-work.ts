import { newIdempotencyKey, type ApiClient } from "@/api/client";
import type { ProjectPerson } from "../project-domain";
import type {
  ChecklistState,
  CommentVersion,
  DocumentVersion,
  FieldSearchHit,
  MemberAssignment,
  MetadataEntry,
  ProjectDocument,
  ProjectHealth,
  ProjectWorkRepository,
  PublishedWorkflowRef,
  ReportFigures,
  ReportSnapshot,
  ScopeHistoryEntry,
  TaskActivityEntry,
  TaskApproval,
  TaskFields,
  TaskFieldKind,
  TaskWorkflowState,
  WorkAllocation,
  WorkLogEntry,
  WorkloadRow,
} from "../project-work-domain";
import { RepositoryError } from "../repositories";
import { invalid, mapErrors, pageAll, retryOnConflict, revisionTag } from "./api-shared";
import { accessMe, conflictAware, projectRoster, projectsClient, toProjectPerson, type ApiProjectMember, type ProjectsClient } from "./api-project-shared";
import { getPlannerTimeZone } from "@/lib/dates/zone";

/*
 * P04 · task depth and project-level operations on the contract, nothing derived in the browser:
 *  - PRJ-2 workflow binding (PUT …/workflow at the published version's first OPEN state), approvals and the
 *    metadata history. Publishing never migrates tasks; "Move to vN" is an explicit, single-task action.
 *  - PRJ-3 custom-field values (each written against the field version), field search, checklist, work logs,
 *    comment edit / delete / history and the activity feed.
 *  - PRJ-4 register items: create, retire, checklist add / remove.
 *  - PRJ-5 member assignments (phase / section / milestone), work allocations and the server's workload,
 *    report snapshots, documents with versions, health and scope history.
 * Writes carry the revision the server last served; a stale one is re-read and sent once more, then "conflict".
 * An unknown capacity stays null (the allocation figures never invent one).
 */

const PAGE = 100;

const person = (roster: readonly ApiProjectMember[], actorId: string | null | undefined): ProjectPerson | null => {
  const member = roster.find((candidate) => candidate.actorId === actorId);
  return member ? toProjectPerson(member) : null;
};
const personByAccess = (roster: readonly ApiProjectMember[], accessId: string): ProjectPerson | null => {
  const member = roster.find((candidate) => candidate.id === accessId);
  return member ? toProjectPerson(member) : null;
};
const seconds = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));

/** The project's current published workflow version and where a task starts in it (first OPEN state). */
export async function latestPublishedWorkflow(api: ProjectsClient, projectId: string): Promise<PublishedWorkflowRef | null> {
  const workflows = await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/workflows", { path: { projectId }, query: { limit: PAGE, after } })).data);
  const workflow = workflows[0];
  if (!workflow) return null;
  const { data } = await api.request("get", "/api/v1/projects/{projectId}/workflows/{workflowId}/versions", { path: { projectId, workflowId: workflow.id }, query: { version: workflow.currentVersion } });
  const initial = data.states.find((state) => state.status === "OPEN") ?? data.states[0];
  return initial ? { workflowId: workflow.id, name: data.name, version: data.version, initialStateId: initial.id } : null;
}

/**
 * A new task starts on the project's current published workflow version (PRJ-2). Best effort and never fatal:
 * a project with no published workflow, or a caller who may not bind, simply leaves the task on the base statuses.
 */
export async function bindNewTask(client: ApiClient, projectId: string, taskId: string): Promise<boolean> {
  const api = projectsClient(client);
  try {
    const latest = await latestPublishedWorkflow(api, projectId);
    if (!latest) return false;
    const { data, etag } = await api.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId } });
    await api.request("put", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow", { path: { projectId, taskId }, header: { "If-Match": etag ?? revisionTag(data.revision) }, body: { workflowId: latest.workflowId, version: latest.version, stateId: latest.initialStateId } });
    return true;
  } catch {
    return false;
  }
}

export function createApiProjectWork(client: ApiClient): ProjectWorkRepository {
  const api: ProjectsClient = projectsClient(client);
  const roster = (projectId: string) => projectRoster(api, projectId);
  const ifMatch = (revision: number) => ({ "If-Match": revisionTag(revision) });

  // ── PRJ-2 ────────────────────────────────────────────────────────────
  const latestPublished = (projectId: string) => latestPublishedWorkflow(api, projectId);

  const workflowState = async (projectId: string, taskId: string): Promise<TaskWorkflowState> => {
    const [{ data: bound }, latest, members] = await Promise.all([
      api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow", { path: { projectId, taskId } }),
      latestPublished(projectId),
      roster(projectId),
    ]);
    const binding = bound.binding;
    let label = "";
    const labels = new Map<string, string>();
    let version: Awaited<ReturnType<typeof api.request<"get", "/api/v1/projects/{projectId}/workflows/{workflowId}/versions">>>["data"] | null = null;
    if (binding) {
      version = (await api.request("get", "/api/v1/projects/{projectId}/workflows/{workflowId}/versions", { path: { projectId, workflowId: binding.workflowId }, query: { version: binding.version } })).data;
      for (const state of version.states) labels.set(state.id, state.label);
      label = labels.get(binding.stateId) ?? "";
    }
    const approvals = binding
      ? await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow/approvals", { path: { projectId, taskId }, query: { limit: PAGE, after } })).data)
      : [];
    const edgeText = (edgeId: string) => {
      const edge = version?.edges.find((candidate) => candidate.id === edgeId);
      return edge ? `${labels.get(edge.fromStateId) ?? ""} → ${labels.get(edge.toStateId) ?? ""}` : "";
    };
    return {
      binding: binding ? { workflowId: binding.workflowId, version: binding.version, stateId: binding.stateId, stateLabel: label } : null,
      moveTo: latest && (!binding || binding.version < latest.version || binding.workflowId !== latest.workflowId) ? latest : null,
      approvals: approvals.map(
        (approval): TaskApproval => ({
          id: approval.id,
          state: approval.state,
          revision: approval.revision,
          createdAt: approval.createdAt,
          expiresAt: approval.expiresAt,
          decidedAt: approval.decidedAt,
          requestedBy: person(members, approval.requestedByActorId),
          edge: edgeText(approval.edgeId),
        }),
      ),
    };
  };

  const taskTag = async (projectId: string, taskId: string) => {
    const { data, etag } = await api.request("get", "/api/v1/projects/{id}/tasks/{taskId}", { path: { id: projectId, taskId } });
    return etag ?? revisionTag(data.revision);
  };

  // ── PRJ-3 helpers ────────────────────────────────────────────────────
  const fieldDefinitions = async (projectId: string) => {
    const fields = (await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/custom-fields", { path: { projectId }, query: { limit: PAGE, after } })).data)).filter((field) => field.deprecatedAt === null);
    return Promise.all(
      fields.map(async (field) => ({
        field,
        version: (await api.request("get", "/api/v1/projects/{projectId}/custom-fields/{fieldId}/versions", { path: { projectId, fieldId: field.id }, query: { version: field.currentVersion } })).data,
      })),
    );
  };

  const readFields = async (projectId: string, taskId: string): Promise<TaskFields> => {
    const [definitions, { data }, members] = await Promise.all([
      fieldDefinitions(projectId),
      api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/field-values", { path: { projectId, taskId } }),
      roster(projectId),
    ]);
    const byField = new Map(data.items.map((item) => [item.fieldId, item]));
    const people = members.filter((member) => member.state === "ACTIVE").map((member) => ({ id: member.id, generation: member.generation, name: toProjectPerson(member).name }));
    return {
      sourceRevision: data.sourceRevision,
      members: people,
      fields: definitions
        .filter(({ version }) => ["TEXT", "NUMBER", "DATE", "BOOLEAN", "SINGLE_SELECT", "MULTI_SELECT", "PERSON"].includes(version.kind))
        .map(({ field, version }) => {
          const options = (version.options ?? []).map((option) => ({ id: option.id, label: option.label }));
          const raw = byField.get(field.id)?.value ?? null;
          let value: TaskFields["fields"][number]["value"] = null;
          let display: string | null = null;
          if (raw !== null && raw !== undefined) {
            if (typeof raw === "string" || typeof raw === "boolean") value = raw;
            else if (Array.isArray(raw)) value = raw as string[];
            else if (typeof raw === "object" && "accessId" in raw) value = String((raw as { accessId: string }).accessId);
          }
          if (value !== null) {
            if (version.kind === "SINGLE_SELECT") display = options.find((option) => option.id === value)?.label ?? null;
            else if (version.kind === "MULTI_SELECT") display = (value as string[]).map((id) => options.find((option) => option.id === id)?.label ?? "").filter(Boolean).join(", ");
            else if (version.kind === "PERSON") display = people.find((member) => member.id === value)?.name ?? null;
            else display = String(value);
          }
          return { fieldId: field.id, version: version.version, name: version.name, kind: version.kind as TaskFieldKind, options, value, display };
        }),
    };
  };

  const checklistOf = (data: { revision: number; items: readonly { id: string; title: string; completed: boolean }[]; done: number; total: number }): ChecklistState => ({
    revision: data.revision,
    items: data.items.map((item) => ({ id: item.id, title: item.title, completed: item.completed })),
    done: data.done,
    total: data.total,
  });
  const checklistWrite = async (projectId: string, taskId: string, body: Record<string, unknown>): Promise<ChecklistState> => {
    const read = async () => (await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/checklist", { path: { projectId, taskId } })).data;
    let current = await read();
    const send = () =>
      api.request("post", "/api/v1/projects/{projectId}/tasks/{taskId}/checklist", { path: { projectId, taskId }, header: { ...ifMatch(current.revision), "Idempotency-Key": newIdempotencyKey() }, body: body as never });
    const { data } = await conflictAware(() => retryOnConflict(send, async () => (current = await read())));
    return checklistOf(data);
  };

  const logsOf = async (projectId: string, taskId: string): Promise<WorkLogEntry[]> => {
    const [rows, members, me] = await Promise.all([
      pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/work-logs", { path: { projectId, taskId }, query: { limit: PAGE, after } })).data),
      roster(projectId),
      accessMe(api, projectId),
    ]);
    return rows.map((row) => ({
      id: row.id,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      seconds: seconds(row.startedAt, row.endedAt),
      voided: row.voidedAt !== null,
      revision: row.revision,
      actor: person(members, row.actorId),
      mine: row.accessId === me.accessId,
    }));
  };

  const projectTarget = { kind: "TASK" as const };

  // ── PRJ-5 helpers ────────────────────────────────────────────────────
  const reportOf = (report: ReportFigures & Record<string, unknown>): ReportFigures => ({
    fromAt: report.fromAt, toAt: report.toAt, asOf: report.asOf, taskCount: report.taskCount, statusCounts: report.statusCounts, completedInWindow: report.completedInWindow,
    overdueTaskCount: report.overdueTaskCount, estimatedMinutes: report.estimatedMinutes, unknownEstimates: report.unknownEstimates, recordedSeconds: report.recordedSeconds,
    openRiskCount: report.openRiskCount, openIssueCount: report.openIssueCount,
  });
  const documentOf = (row: { id: string; title: string; body: string; revision: number; createdAt: string; retiredAt: string | null }): ProjectDocument => ({
    id: row.id, title: row.title, body: row.body, revision: row.revision, createdAt: row.createdAt, retired: row.retiredAt !== null,
  });

  const assignmentsOf = async (projectId: string): Promise<MemberAssignment[]> => {
    const [rows, members, phases, sections, milestones] = await Promise.all([
      pageAll(async (after) => (await api.request("get", "/api/v1/projects/{id}/member-assignments", { path: { id: projectId }, query: { limit: PAGE, after } })).data),
      roster(projectId),
      ...(["phases", "sections", "milestones"] as const).map((kind) => pageAll(async (after) => (await api.request("get", "/api/v1/projects/{id}/components/{kind}", { path: { id: projectId, kind }, query: { limit: PAGE, after } })).data)),
    ]);
    const names = new Map<string, string>([...phases, ...sections, ...milestones].map((component) => [component.id, component.title]));
    return rows.map((row) => ({
      id: row.id,
      person: personByAccess(members, row.accessId),
      accessId: row.accessId,
      target: { kind: row.target.kind, id: row.target.id, name: names.get(row.target.id) ?? "" },
      revision: row.revision,
      revokedAt: row.revokedAt,
    }));
  };

  return {
    // ── PRJ-2 ──
    workflowOf: (projectId, taskId) => mapErrors(() => workflowState(projectId, taskId)),

    bindToLatest: (projectId, taskId) =>
      mapErrors(async () => {
        const latest = await latestPublished(projectId);
        if (!latest) throw new RepositoryError("not-found", "No published workflow");
        const tag = await taskTag(projectId, taskId);
        await conflictAware(() =>
          api.request("put", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow", {
            path: { projectId, taskId },
            header: { "If-Match": tag },
            body: { workflowId: latest.workflowId, version: latest.version, stateId: latest.initialStateId },
          }),
        );
        return workflowState(projectId, taskId);
      }),

    decideApproval: (projectId, taskId, approvalId, decision) =>
      mapErrors(async () => {
        const { data } = await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow/approvals", { path: { projectId, taskId }, query: { limit: PAGE } });
        const approval = data.items.find((item) => item.id === approvalId);
        if (!approval) throw new RepositoryError("not-found", "Not found");
        const header = ifMatch(approval.revision);
        await conflictAware(() =>
          decision === "approve"
            ? api.request("post", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow/approvals/{approvalId}/approve", { path: { projectId, taskId, approvalId }, header, body: {} })
            : api.request("post", "/api/v1/projects/{projectId}/tasks/{taskId}/workflow/approvals/{approvalId}/reject", { path: { projectId, taskId, approvalId }, header, body: {} }),
        );
        return workflowState(projectId, taskId);
      }),

    history: (projectId, taskId) =>
      mapErrors(async (): Promise<MetadataEntry[]> => {
        const [rows, members] = await Promise.all([
          pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/metadata-history", { path: { projectId, taskId }, query: { limit: PAGE, after } })).data),
          roster(projectId),
        ]);
        return rows.map((row) => ({ id: row.id, at: row.createdAt, actor: person(members, row.actorId), action: row.action, before: row.beforeValue, after: row.afterValue })).sort((a, b) => b.at.localeCompare(a.at));
      }),

    // ── PRJ-3 ──
    fields: (projectId, taskId) => mapErrors(() => readFields(projectId, taskId)),

    setFieldValue: (projectId, taskId, fieldId, value) =>
      mapErrors(async () => {
        const current = await readFields(projectId, taskId);
        const field = current.fields.find((item) => item.fieldId === fieldId);
        if (!field) throw new RepositoryError("not-found", "Not found");
        let encoded: unknown = value;
        if (field.kind === "PERSON" && typeof value === "string") {
          const member = current.members.find((item) => item.id === value);
          if (!member) invalid("person");
          encoded = { accessId: member.id, generation: member.generation };
        }
        if (field.kind === "NUMBER" && typeof value === "string" && value !== "" && Number.isNaN(Number(value))) invalid("number");
        const send = async (revision: number) =>
          api.request("put", "/api/v1/projects/{projectId}/tasks/{taskId}/field-values/{fieldId}", {
            path: { projectId, taskId, fieldId },
            header: ifMatch(revision),
            body: { version: field.version, value: value === null || value === "" ? null : encoded } as never,
          });
        let revision = current.sourceRevision;
        await conflictAware(() => retryOnConflict(() => send(revision), async () => (revision = (await readFields(projectId, taskId)).sourceRevision)));
        return readFields(projectId, taskId);
      }),

    searchByField: (projectId, input) =>
      mapErrors(async (): Promise<FieldSearchHit[]> => {
        const definitions = await fieldDefinitions(projectId);
        const found = definitions.find(({ field }) => field.id === input.fieldId);
        if (!found) throw new RepositoryError("not-found", "Not found");
        // Select fields are searched by option id; the screen offers the labels.
        const option = (found.version.options ?? []).find((candidate) => candidate.label === input.value);
        const value = (found.version.kind === "SINGLE_SELECT" || found.version.kind === "MULTI_SELECT") && option ? option.id : input.value;
        const hits: FieldSearchHit[] = [];
        let after: string | undefined;
        for (let page = 0; page < 5; page += 1) {
          const { data } = await api.request("post", "/api/v1/projects/{projectId}/task-search", {
            path: { projectId },
            body: { limit: PAGE, ...(after ? { after } : {}), fieldId: input.fieldId, version: found.version.version, operator: input.operator, value } as never,
          });
          hits.push(...data.items.map((task) => ({ id: task.id, title: task.title, status: task.status })));
          if (!data.nextCursor) break;
          after = data.nextCursor;
        }
        return hits;
      }),

    checklist: (projectId, taskId) => mapErrors(async () => checklistOf((await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/checklist", { path: { projectId, taskId } })).data)),
    addChecklistItem: (projectId, taskId, title) =>
      mapErrors(() => {
        const name = title.trim();
        if (!name || name.length > 300) invalid("title");
        return checklistWrite(projectId, taskId, { kind: "ADD", id: crypto.randomUUID(), title: name });
      }),
    updateChecklistItem: (projectId, taskId, itemId, patch) =>
      mapErrors(() => {
        if (patch.title !== undefined && !patch.title.trim()) invalid("title");
        return checklistWrite(projectId, taskId, { kind: "UPDATE", id: itemId, ...(patch.title !== undefined ? { title: patch.title.trim() } : {}), ...(patch.completed !== undefined ? { completed: patch.completed } : {}) });
      }),
    removeChecklistItem: (projectId, taskId, itemId) => mapErrors(() => checklistWrite(projectId, taskId, { kind: "DELETE", id: itemId })),

    workLogs: (projectId, taskId) => mapErrors(() => logsOf(projectId, taskId)),
    addWorkLog: (projectId, taskId, input) =>
      mapErrors(async () => {
        if (!(Date.parse(input.endedAt) > Date.parse(input.startedAt))) invalid("range");
        const tag = await taskTag(projectId, taskId);
        await conflictAware(() =>
          api.request("post", "/api/v1/projects/{projectId}/tasks/{taskId}/work-logs", {
            path: { projectId, taskId },
            header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() },
            body: { id: crypto.randomUUID(), startedAt: input.startedAt, endedAt: input.endedAt },
          }),
        );
        return logsOf(projectId, taskId);
      }),
    voidWorkLog: (projectId, taskId, logId) =>
      mapErrors(async () => {
        const { data } = await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/work-logs", { path: { projectId, taskId }, query: { limit: PAGE } });
        const log = data.items.find((item) => item.id === logId);
        if (!log) throw new RepositoryError("not-found", "Not found");
        await conflictAware(() => api.request("post", "/api/v1/projects/{projectId}/tasks/{taskId}/work-logs/{logId}/void", { path: { projectId, taskId, logId }, header: ifMatch(log.revision), body: {} }));
        return logsOf(projectId, taskId);
      }),

    editComment: (projectId, taskId, commentId, body) =>
      mapErrors(async () => {
        const text = body.trim();
        if (!text) invalid("body");
        const target = { projectId, targetKind: projectTarget.kind, targetId: taskId };
        const comments = await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/comments", { path: target, query: { limit: PAGE, after } })).data);
        const current = comments.find((comment) => comment.id === commentId);
        if (!current) throw new RepositoryError("not-found", "Not found");
        await conflictAware(() => api.request("put", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/comments/{commentId}", { path: { ...target, commentId }, header: ifMatch(current.revision), body: { body: text } }));
      }),
    deleteComment: (projectId, taskId, commentId) =>
      mapErrors(async () => {
        const target = { projectId, targetKind: projectTarget.kind, targetId: taskId };
        const comments = await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/comments", { path: target, query: { limit: PAGE, after } })).data);
        const current = comments.find((comment) => comment.id === commentId);
        if (!current) throw new RepositoryError("not-found", "Not found");
        await conflictAware(() => api.request("delete", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/comments/{commentId}", { path: { ...target, commentId }, header: ifMatch(current.revision), body: {} }));
      }),
    commentHistory: (projectId, taskId, commentId) =>
      mapErrors(async (): Promise<CommentVersion[]> => {
        const [rows, members] = await Promise.all([
          pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/comments/{commentId}/history", { path: { projectId, targetKind: "TASK", targetId: taskId, commentId }, query: { limit: PAGE, after } })).data),
          roster(projectId),
        ]);
        return rows.map((row) => ({ revision: row.revision, body: row.body, at: row.createdAt, actor: person(members, row.actorId) })).sort((a, b) => b.revision - a.revision);
      }),
    activity: (projectId, taskId) =>
      mapErrors(async (): Promise<TaskActivityEntry[]> => {
        const [rows, members] = await Promise.all([
          pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/content/{targetKind}/{targetId}/activity", { path: { projectId, targetKind: "TASK", targetId: taskId }, query: { limit: PAGE, after } })).data),
          roster(projectId),
        ]);
        return rows.map((row) => ({ id: row.id, at: row.createdAt, actor: person(members, row.actorId), action: row.action })).sort((a, b) => b.at.localeCompare(a.at));
      }),

    linkGoal: (projectId, goalId, taskId) =>
      mapErrors(async () => {
        const { data, etag } = await api.request("get", "/api/v1/projects/{id}/goals/{goalId}", { path: { id: projectId, goalId } });
        await conflictAware(() => api.request("put", "/api/v1/projects/{id}/goals/{goalId}/tasks/{taskId}", { path: { id: projectId, goalId, taskId }, header: { "If-Match": etag ?? revisionTag(data.revision) }, body: {} }));
      }),

    // ── PRJ-4 ──
    createRegisterItem: (projectId, input) =>
      mapErrors(async () => {
        const title = input.title.trim();
        if (!title || title.length > 300) invalid("title");
        if (input.kind === "RISK" ? input.probability === null || !Number.isInteger(input.probability) || input.probability < 0 || input.probability > 100 : input.probability !== null) invalid("probability");
        const id = crypto.randomUUID();
        await api.request("post", "/api/v1/projects/{projectId}/register-items", {
          path: { projectId },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { id, kind: input.kind, title, description: input.description.trim(), severity: input.severity, probability: input.kind === "RISK" ? input.probability : null, owner: null, mitigation: input.mitigation.trim(), status: "OPEN" },
        });
        return id;
      }),
    deleteRegisterItem: (projectId, itemId) =>
      mapErrors(async () => {
        const read = async () => (await api.request("get", "/api/v1/projects/{projectId}/register-items/{itemId}", { path: { projectId, itemId } })).data;
        let current = await read();
        await conflictAware(() => retryOnConflict(() => api.request("delete", "/api/v1/projects/{projectId}/register-items/{itemId}", { path: { projectId, itemId }, header: ifMatch(current.revision), body: {} }), async () => (current = await read())));
      }),
    addRegisterChecklistItem: (projectId, itemId, title) =>
      mapErrors(async () => {
        const name = title.trim();
        if (!name || name.length > 300) invalid("title");
        const read = async () => (await api.request("get", "/api/v1/projects/{projectId}/register-items/{itemId}", { path: { projectId, itemId } })).data;
        let current = await read();
        await conflictAware(() =>
          retryOnConflict(
            () => api.request("post", "/api/v1/projects/{projectId}/register-items/{itemId}/checklist", { path: { projectId, itemId }, header: { ...ifMatch(current.revision), "Idempotency-Key": newIdempotencyKey() }, body: { kind: "ADD", id: crypto.randomUUID(), title: name } as never }),
            async () => (current = await read()),
          ),
        );
      }),
    removeRegisterChecklistItem: (projectId, itemId, checklistId) =>
      mapErrors(async () => {
        const read = async () => (await api.request("get", "/api/v1/projects/{projectId}/register-items/{itemId}", { path: { projectId, itemId } })).data;
        let current = await read();
        await conflictAware(() =>
          retryOnConflict(
            () => api.request("post", "/api/v1/projects/{projectId}/register-items/{itemId}/checklist", { path: { projectId, itemId }, header: { ...ifMatch(current.revision), "Idempotency-Key": newIdempotencyKey() }, body: { kind: "DELETE", id: checklistId } as never }),
            async () => (current = await read()),
          ),
        );
      }),

    // ── PRJ-5 ──
    memberAssignments: (projectId) => mapErrors(() => assignmentsOf(projectId)),
    assignMember: (projectId, input) =>
      mapErrors(async () => {
        await api.request("post", "/api/v1/projects/{id}/member-assignments", { path: { id: projectId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), accessId: input.accessId, target: input.target } as never });
        return assignmentsOf(projectId);
      }),
    revokeMemberAssignment: (projectId, assignmentId) =>
      mapErrors(async () => {
        const current = (await assignmentsOf(projectId)).find((item) => item.id === assignmentId);
        if (!current) throw new RepositoryError("not-found", "Not found");
        await conflictAware(() => api.request("post", "/api/v1/projects/{id}/member-assignments/{assignmentId}/revoke", { path: { id: projectId, assignmentId }, header: ifMatch(current.revision), body: {} }));
        return assignmentsOf(projectId);
      }),

    allocations: (projectId, range) =>
      mapErrors(async (): Promise<WorkAllocation[]> => {
        const [rows, members] = await Promise.all([
          pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/work-allocations", { path: { projectId }, query: { fromDate: range.from, toDate: range.to, timezone: getPlannerTimeZone(), limit: PAGE, after } })).data),
          roster(projectId),
        ]);
        return rows.map((row) => ({ id: row.id, taskId: row.taskId, assignmentId: row.assignmentId, person: personByAccess(members, row.member.accessId), date: row.date, plannedMinutes: row.plannedMinutes, revision: row.revision }));
      }),
    saveAllocation: (projectId, input) =>
      mapErrors(async () => {
        if (!Number.isInteger(input.plannedMinutes) || input.plannedMinutes < 0 || input.plannedMinutes > 1440) invalid("minutes");
        const assignments = await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/tasks/{taskId}/assignments", { path: { projectId, taskId: input.taskId }, query: { limit: PAGE, after } })).data);
        const assignment = assignments.find((item) => item.recipientAccessId === input.accessId && !item.endedAt && item.decision === "ACCEPTED");
        if (!assignment) throw new RepositoryError("invalid", "no-assignment");
        const timezone = getPlannerTimeZone();
        const body = { assignmentId: assignment.id, date: input.date, timezone, plannedMinutes: input.plannedMinutes };
        if (!input.id) {
          await api.request("post", "/api/v1/projects/{projectId}/work-allocations", { path: { projectId }, body: { id: crypto.randomUUID(), ...body } });
          return;
        }
        const read = async () => (await api.request("get", "/api/v1/projects/{projectId}/work-allocations/{recordId}", { path: { projectId, recordId: input.id! } })).data;
        let current = await read();
        await conflictAware(() => retryOnConflict(() => api.request("put", "/api/v1/projects/{projectId}/work-allocations/{recordId}", { path: { projectId, recordId: input.id! }, header: ifMatch(current.revision), body }), async () => (current = await read())));
      }),
    workload: (projectId, range) =>
      mapErrors(async (): Promise<WorkloadRow[] | null> => {
        try {
          const [{ data }, members] = await Promise.all([
            api.request("get", "/api/v1/projects/{projectId}/workload", { path: { projectId }, query: { fromDate: range.from, toDate: range.to, timezone: getPlannerTimeZone() } }),
            roster(projectId),
          ]);
          return data.rows.map((row) => ({
            person: personByAccess(members, row.member.accessId),
            accessId: row.member.accessId,
            date: row.date,
            capacityMinutes: row.capacityMinutes,
            allocatedMinutes: row.allocatedMinutes,
            overbookedMinutes: row.overbookedMinutes,
            taskCount: row.taskCount,
            estimatedMinutes: row.estimatedMinutes,
            unknownEstimates: row.unknownEstimates,
          }));
        } catch (error) {
          if (error instanceof Error && "status" in error && [403, 404].includes((error as { status: number }).status)) return null;
          throw error;
        }
      }),

    snapshots: (projectId) =>
      mapErrors(async (): Promise<ReportSnapshot[]> =>
        (await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/reports/snapshots", { path: { projectId }, query: { limit: PAGE, after } })).data))
          .map((row) => ({ id: row.id, createdAt: row.createdAt, report: reportOf(row.report as never) }))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      ),
    createSnapshot: (projectId, window) =>
      mapErrors(async () => {
        const { data } = await api.request("post", "/api/v1/projects/{projectId}/reports/snapshots", { path: { projectId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), fromAt: window.fromAt, toAt: window.toAt } });
        return { id: data.id, createdAt: data.createdAt, report: reportOf(data.report as never) };
      }),

    documents: (projectId) =>
      mapErrors(async () => (await pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/documents", { path: { projectId }, query: { limit: PAGE, after } })).data)).filter((row) => row.retiredAt === null).map(documentOf)),
    document: (projectId, documentId) => mapErrors(async () => documentOf((await api.request("get", "/api/v1/projects/{projectId}/documents/{documentId}", { path: { projectId, documentId } })).data)),
    createDocument: (projectId, input) =>
      mapErrors(async () => {
        const title = input.title.trim();
        if (!title || title.length > 300) invalid("title");
        const { data } = await api.request("post", "/api/v1/projects/{projectId}/documents", { path: { projectId }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: crypto.randomUUID(), title, body: input.body } });
        return documentOf(data);
      }),
    saveDocument: (projectId, documentId, input, revision) =>
      mapErrors(async () => {
        const title = input.title.trim();
        if (!title) invalid("title");
        const { data } = await conflictAware(() => api.request("put", "/api/v1/projects/{projectId}/documents/{documentId}", { path: { projectId, documentId }, header: ifMatch(revision), body: { title, body: input.body } }));
        return documentOf(data);
      }),
    retireDocument: (projectId, documentId, revision) =>
      mapErrors(async () => {
        await conflictAware(() => api.request("delete", "/api/v1/projects/{projectId}/documents/{documentId}", { path: { projectId, documentId }, header: ifMatch(revision), body: {} }));
      }),
    documentVersions: (projectId, documentId) =>
      mapErrors(async (): Promise<DocumentVersion[]> => {
        const [rows, members] = await Promise.all([
          pageAll(async (after) => (await api.request("get", "/api/v1/projects/{projectId}/documents/{documentId}/versions", { path: { projectId, documentId }, query: { limit: PAGE, after } })).data),
          roster(projectId),
        ]);
        return rows.map((row) => ({ version: row.version, title: row.title, body: row.body, at: row.createdAt, actor: person(members, row.actorId) })).sort((a, b) => b.version - a.version);
      }),

    health: (projectId) =>
      mapErrors(async (): Promise<ProjectHealth | null> => {
        try {
          const { data } = await api.request("get", "/api/v1/projects/{projectId}/health", { path: { projectId } });
          return { state: data.state, advisory: data.advisory, asOf: data.asOf, reasons: data.reasons, ...data.observed, completedTasks: data.observed.completedTasks };
        } catch (error) {
          if (error instanceof Error && "status" in error && [403, 404].includes((error as { status: number }).status)) return null;
          throw error;
        }
      }),
    scopeHistory: (projectId) =>
      mapErrors(async (): Promise<ScopeHistoryEntry[]> => {
        const [{ data }, members] = await Promise.all([api.request("get", "/api/v1/projects/{projectId}/scope-history", { path: { projectId }, query: { limit: PAGE } }), roster(projectId)]);
        return data.items.map((row) => ({ id: row.id, at: row.at, actor: person(members, row.actorId), action: row.action, kind: row.kind, entityType: row.entityType, entityId: row.entityId }));
      }),
  };
}

