import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { createLocalFieldRepository } from "./fields-repo";
import { exportHeldProject, markCollaborative, observeRemoteMembership } from "./hold";
import { locallyKnownIndividual, type ProjectMembershipFacts } from "./individual";
import { listRecoverableProjects, restoreProject } from "./lifecycle";
import { createLocalMemberRepository } from "./members-repo";
import { createLocalProjectCreateRepository, createLocalProjectRepository } from "./project-repo";
import { listProjectPurgeRecords, purgeExpiredProjects } from "./purge";
import { projectsTable } from "./rows";
import { createLocalSettingsRepository } from "./settings-repo";
import { createLocalWorkflowDraftRepository, createLocalWorkflowRepository, setWorkflowLimits, type WorkflowLimits } from "./workflow-repo";

/** P16 lane A (Projects core). */
export const PROJECT_SLOTS_CORE = ["projects", "projectCreate", "settings", "workflows", "workflowDrafts", "fields", "members"] as const;
export type ProjectCoreSlots = Pick<Repositories, (typeof PROJECT_SLOTS_CORE)[number]>;

export function createProjectCoreSlots(db: LocalDb, ctx: LocalRepoContext): ProjectCoreSlots {
  return {
    projects: createLocalProjectRepository(db, ctx),
    projectCreate: createLocalProjectCreateRepository(db, ctx),
    settings: createLocalSettingsRepository(db, ctx),
    workflows: createLocalWorkflowRepository(db),
    workflowDrafts: createLocalWorkflowDraftRepository(db, ctx),
    fields: createLocalFieldRepository(db, ctx),
    members: createLocalMemberRepository(db, ctx),
  };
}

/** Operations that are not part of a Repositories slot: the held flip, export, recovery list, limits. Bound to one db. */
export function createProjectCoreServices(db: LocalDb, ctx: LocalRepoContext) {
  return {
    markCollaborative: (projectId: string) => markCollaborative(db, ctx, projectId),
    observeRemoteMembership: (projectId: string, facts: ProjectMembershipFacts) => observeRemoteMembership(db, ctx, projectId, facts),
    exportHeldProject: (projectId: string) => exportHeldProject(db, ctx, projectId),
    locallyKnownIndividual: async (projectId: string) => {
      const row = await projectsTable(db).get(projectId);
      return row && row.deletedAt === undefined ? locallyKnownIndividual(row) : null;
    },
    listRecoverableProjects: () => listRecoverableProjects(db, ctx),
    /** Physically removes Projects deleted more than 7 days ago (see purge.ts). */
    purgeExpiredProjects: (options?: { batchSize?: number; maxBatches?: number }) => purgeExpiredProjects(db, ctx, options),
    listProjectPurgeRecords: () => listProjectPurgeRecords(db),
    /** Restore a project by id: archived -> active, or deleted within 7 days. (`projects.restore` does the same.) */
    restoreProject: (projectId: string) => restoreProject(db, ctx, projectId),
    setWorkflowLimits: (projectId: string, limits: WorkflowLimits) => setWorkflowLimits(db, ctx, projectId, limits),
  };
}

export { readWorkflowInTx } from "./workflow-read";
export { LOCAL_PERSON, PROJECT_RECOVERY_DAYS, projectPayload, type ProjectRow } from "./rows";
export { evaluateMembershipFacts, locallyKnownIndividual, localOnlyFacts } from "./individual";
export type { IndividualVerdict, NotIndividualReason, ProjectMembershipFacts } from "./individual";
export {
  exportHeldProject,
  heldProjectIds,
  holdInTx,
  holdTables,
  isOutboxOpHeld,
  markCollaborative,
  observeRemoteMembership,
  projectIdOfOp,
  registerProjectOpResolver,
  type HeldOutboxRecord,
  type HeldProjectExport,
} from "./hold";
export { archiveProject, deleteProject, listRecoverableProjects, restoreProject, taskTxTables, type RecoverableProject } from "./lifecycle";
export { localCapabilities } from "./summary";
export { listProjectPurgeRecords, PROJECT_PURGE_BATCH, PROJECT_PURGE_RECORD_PREFIX, purgeExpiredProjects, type ProjectPurgeRecord, type ProjectPurgeResult } from "./purge";
