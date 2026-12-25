import type { ProjectWorkflow, WorkflowDraft, WorkflowMigrationPreview } from "@/data/project-domain";
import type { WorkflowDraftRepository, WorkflowRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { EmitOp, LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { LocalRepoContext } from "../../shared/context";
import { assertProjectWritable } from "../shared";
import * as taskSeam from "../tasks/project-cleanup";
import { taskTxTables } from "./lifecycle";
import { requireLiveProject } from "./project-repo";
import { taskCountsByStatus } from "./reads";
import { draftsTable, projectsTable, tombstonesTable, workflowsTable, type ProjectWorkflowRow } from "./rows";
import { readWorkflowInTx } from "./workflow-read";
import { writeDomain } from "./write";

/*
 * Published workflow, draft, migration preview and publish (D16), ported from the mock (data/mock/mock-project-settings.ts).
 * The local rules differ from the mock only where one person changes things: approvals need a second approver and are
 * refused; a status removed while tasks sit in it needs lane B to move those tasks in the same transaction
 * (`remapProjectTaskStatusesInTx`, documented in INTERFACE.md) - until that seam exists publish refuses instead of
 * leaving tasks on a status that no longer exists.
 */

const draftTombstoneId = (projectId: string) => `workflow-draft:${projectId}`;

type RemapSeam = (db: LocalDb, ctx: LocalRepoContext, projectId: string, mapping: Readonly<Record<string, string>>, emit: EmitOp) => Promise<number>;
const remapSeam = (): RemapSeam | undefined => (taskSeam as unknown as { remapProjectTaskStatusesInTx?: RemapSeam }).remapProjectTaskStatusesInTx;

export function workflowPayload(projectId: string, row: ProjectWorkflowRow) {
  return { projectId, ...structuredClone(row.workflow) };
}

export function createLocalWorkflowRepository(db: LocalDb): WorkflowRepository {
  return {
    async published(projectId) {
      await requireLiveProject(db, projectId);
      const row = await workflowsTable(db).get(projectId);
      if (!row) throw new RepositoryError("not-found", `No workflow for project ${projectId}`);
      return structuredClone(row.workflow);
    },
  };
}

export interface WorkflowLimits {
  /** status id -> positive whole number; a status without an entry has no limit. */
  wipLimits?: Readonly<Record<string, number>>;
  transitionRoles?: Readonly<Record<string, "assignee" | "manager">>;
}

/** WIP limits / transition roles of the published workflow (no version change: tasks are unaffected). */
export async function setWorkflowLimits(db: LocalDb, ctx: LocalRepoContext, projectId: string, limits: WorkflowLimits): Promise<ProjectWorkflow> {
  return writeDomain(db, [projectsTable(db), workflowsTable(db)], async (_tx, emit) => {
    await assertProjectWritable(db, projectId);
    const stored = await workflowsTable(db).get(projectId);
    if (!stored) throw new RepositoryError("not-found", `No workflow for project ${projectId}`);
    const ids = new Set(stored.workflow.statuses.map((status) => status.id));
    for (const [id, limit] of Object.entries(limits.wipLimits ?? {})) {
      if (!ids.has(id) || !Number.isInteger(limit) || limit < 1) throw new RepositoryError("invalid", "wip-limit");
    }
    for (const id of Object.keys(limits.transitionRoles ?? {})) if (!ids.has(id)) throw new RepositoryError("invalid", "transition-role");
    const workflow: ProjectWorkflow = { ...stored.workflow };
    if (limits.wipLimits) workflow.wipLimits = { ...limits.wipLimits };
    if (limits.transitionRoles) workflow.transitionRoles = { ...limits.transitionRoles };
    const row: ProjectWorkflowRow = { ...stored, workflow, rev: stored.rev + 1, updatedAt: ctx.clock() };
    await workflowsTable(db).put(row);
    emit({ entityType: "projectWorkflow", entityId: projectId, op: "update", baseRev: stored.rev, payload: workflowPayload(projectId, row) });
    return structuredClone(workflow);
  });
}

export function createLocalWorkflowDraftRepository(db: LocalDb, ctx: LocalRepoContext): WorkflowDraftRepository {
  return {
    async draft(projectId) {
      await requireLiveProject(db, projectId);
      const row = await draftsTable(db).get(projectId);
      return row ? structuredClone(row.draft) : null;
    },

    async saveDraft(projectId, { statuses, transitions, approvals }) {
      const names = statuses.map((status) => status.name.trim().toLocaleLowerCase());
      if (names.some((name) => !name) || new Set(names).size !== names.length) throw new RepositoryError("invalid", "status-names");
      if (new Set(statuses.map((status) => status.id)).size !== statuses.length) throw new RepositoryError("invalid", "status-ids");
      if (!statuses.some((status) => status.category === "done")) throw new RepositoryError("invalid", "needs-done");
      if (Object.values(approvals ?? {}).some((people) => people.length > 0)) throw new LocalUnavailableError("workflow-approvals");
      const ids = new Set(statuses.map((status) => status.id));
      const clean = Object.fromEntries(
        statuses.map((status) => [status.id, (transitions[status.id] ?? []).filter((to) => ids.has(to) && to !== status.id)]),
      );
      return writeDomain(db, [projectsTable(db), draftsTable(db), workflowsTable(db), tombstonesTable(db)], async (_tx, emit) => {
        await assertProjectWritable(db, projectId);
        const published = await readWorkflowInTx(db, projectId);
        const current = await draftsTable(db).get(projectId);
        const draft: WorkflowDraft = {
          version: current?.draft.version ?? published.version + 1,
          basedOn: published.version,
          statuses: structuredClone([...statuses]),
          transitions: clean,
        };
        const row = { projectId, draft, rev: (current?.rev ?? 0) + 1, updatedAt: ctx.clock() };
        await draftsTable(db).put(row);
        if (current) emit({ entityType: "projectWorkflowDraft", entityId: projectId, op: "update", baseRev: current.rev, payload: { projectId, ...draft } });
        else {
          await tombstonesTable(db).delete(draftTombstoneId(projectId));
          emit({ entityType: "projectWorkflowDraft", entityId: projectId, op: "create", payload: { projectId, ...draft } });
        }
        return structuredClone(draft);
      });
    },

    async discardDraft(projectId) {
      await writeDomain(db, [projectsTable(db), draftsTable(db), tombstonesTable(db)], async (_tx, emit) => {
        await assertProjectWritable(db, projectId);
        const current = await draftsTable(db).get(projectId);
        if (!current) return;
        await draftsTable(db).delete(projectId);
        const now = ctx.clock();
        await tombstonesTable(db).put({ id: draftTombstoneId(projectId), entityType: "projectWorkflowDraft", deletedAt: now, updatedAt: now, rev: current.rev });
        emit({ entityType: "projectWorkflowDraft", entityId: projectId, op: "delete", baseRev: current.rev, payload: { projectId } });
      });
    },

    async previewPublish(projectId) {
      await requireLiveProject(db, projectId);
      const draftRow = await draftsTable(db).get(projectId);
      if (!draftRow) throw new RepositoryError("invalid", "no-draft");
      const draft = draftRow.draft;
      const published = (await workflowsTable(db).get(projectId))!.workflow;
      const counts = await taskCountsByStatus(db, projectId);
      const count = (statusId: string) => counts.get(statusId) ?? 0;
      const draftIds = new Set(draft.statuses.map((status) => status.id));
      const publishedIds = new Set(published.statuses.map((status) => status.id));
      const had = new Set(Object.entries(published.transitions).flatMap(([from, list]) => list.map((to) => `${from}>${to}`)));
      const preview: WorkflowMigrationPreview = {
        version: draft.version,
        removed: published.statuses.filter((status) => !draftIds.has(status.id)).map((status) => ({ status, tasks: count(status.id) })),
        renamed: draft.statuses.flatMap((status) => {
          const before = published.statuses.find((candidate) => candidate.id === status.id);
          return before && before.name !== status.name ? [{ statusId: status.id, from: before.name, to: status.name }] : [];
        }),
        added: draft.statuses.filter((status) => !publishedIds.has(status.id)),
        addedTransitions: Object.entries(draft.transitions).flatMap(([from, list]) =>
          list.filter((to) => !had.has(`${from}>${to}`)).map((to) => [from, to] as const),
        ),
        staying: draft.statuses.filter((status) => publishedIds.has(status.id)).map((status) => ({ statusId: status.id, tasks: count(status.id) })),
      };
      return structuredClone(preview);
    },

    async publish(projectId, mapping) {
      return writeDomain(db, [projectsTable(db), draftsTable(db), workflowsTable(db), tombstonesTable(db), ...taskTxTables(db)], async (_tx, emit) => {
        await assertProjectWritable(db, projectId);
        const draftRow = await draftsTable(db).get(projectId);
        if (!draftRow) throw new RepositoryError("invalid", "no-draft");
        const stored = await workflowsTable(db).get(projectId);
        if (!stored) throw new RepositoryError("not-found", `No workflow for project ${projectId}`);
        const draft = draftRow.draft;
        const published = stored.workflow;
        const draftIds = new Set(draft.statuses.map((status) => status.id));
        const counts = await taskCountsByStatus(db, projectId);
        const remap: Record<string, string> = {};
        for (const status of published.statuses) {
          if (draftIds.has(status.id) || !counts.get(status.id)) continue;
          const target = mapping[status.id];
          if (!target || !draftIds.has(target)) throw new RepositoryError("invalid", "mapping");
          remap[status.id] = target;
        }
        if (Object.keys(remap).length > 0) {
          const move = remapSeam();
          if (!move) throw new LocalUnavailableError("workflow-task-remap");
          await move(db, ctx, projectId, remap, emit);
        }
        const workflow: ProjectWorkflow = {
          ...published,
          version: draft.version,
          statuses: structuredClone([...draft.statuses]),
          transitions: structuredClone(draft.transitions) as ProjectWorkflow["transitions"],
          publishedAt: ctx.now(),
          wipLimits: Object.fromEntries(Object.entries(published.wipLimits ?? {}).filter(([id]) => draftIds.has(id))),
          transitionRoles: Object.fromEntries(
            draft.statuses.flatMap((status) => {
              const role = published.transitionRoles?.[status.id];
              return role ? [[status.id, role] as const] : [];
            }),
          ),
        };
        const row: ProjectWorkflowRow = { projectId, workflow, rev: stored.rev + 1, updatedAt: ctx.clock() };
        await workflowsTable(db).put(row);
        emit({ entityType: "projectWorkflow", entityId: projectId, op: "update", baseRev: stored.rev, payload: workflowPayload(projectId, row) });
        await draftsTable(db).delete(projectId);
        const now = ctx.clock();
        await tombstonesTable(db).put({ id: draftTombstoneId(projectId), entityType: "projectWorkflowDraft", deletedAt: now, updatedAt: now, rev: draftRow.rev });
        emit({ entityType: "projectWorkflowDraft", entityId: projectId, op: "delete", baseRev: draftRow.rev, payload: { projectId } });
        return structuredClone(workflow);
      });
    },
  };
}
