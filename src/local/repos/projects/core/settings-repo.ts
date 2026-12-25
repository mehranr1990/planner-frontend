import { isValidProjectKey } from "@/data/project-key";
import type { ProjectSettingsRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { EmitOp } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import * as projection from "../tasks/projection";
import { archiveProject, deleteProject, taskTxTables } from "./lifecycle";
import { projectKeyTaken, requireLiveProject } from "./project-repo";
import { summaryOf } from "./summary";
import { changeProject } from "./write";

/** Lane B: renames `Task.project` on the Personal projections of the Project's tasks (one `task` update op each). */
type RenameProjections = (db: LocalDb, ctx: LocalRepoContext, projectId: string, name: string, emit: EmitOp) => Promise<unknown>;
const renameProjections = (): RenameProjections | undefined =>
  (projection as unknown as { renameProjectProjectionsInTx?: RenameProjections }).renameProjectProjectionsInTx;

const TINTS = ["blue", "indigo", "amber", "purple"] as const;

/*
 * Settings for a one-person local Project. General, Archive and Delete are real. Everything about other people
 * (access settings, role policy, ownership transfer, saved templates) refuses: there is nobody to give access to, and
 * "no transfer pending" is not reported as a fact the UI could act on. `rolePolicy` / `setRolePolicy` are optional in
 * the interface and left absent on purpose (the live-only role-default policy has no local meaning).
 */
export function createLocalSettingsRepository(db: LocalDb, ctx: LocalRepoContext): ProjectSettingsRepository {
  const refuse = (feature: string) => async (): Promise<never> => {
    throw new LocalUnavailableError(feature);
  };

  return {
    async update(projectId, patch) {
      if (patch.name !== undefined && !patch.name.trim()) throw new RepositoryError("invalid", "name");
      if (patch.key !== undefined && !isValidProjectKey(patch.key)) throw new RepositoryError("invalid", "key-format");
      if (patch.tint !== undefined && !TINTS.includes(patch.tint)) throw new RepositoryError("invalid", `Bad tint "${patch.tint}"`);
      const row = await changeProject(db, ctx, projectId, async (next, emit, stored) => {
        if (patch.key !== undefined && patch.key !== stored.key && (await projectKeyTaken(db, ctx, patch.key, projectId))) {
          throw new RepositoryError("invalid", "key-taken");
        }
        const start = patch.startDate !== undefined ? patch.startDate : stored.startDate;
        const end = patch.endDate !== undefined ? patch.endDate : stored.endDate;
        if (start && end && end < start) throw new RepositoryError("invalid", "dates");
        if (patch.name !== undefined) {
          next.name = patch.name.trim();
          // Personal shows the Project's name on its tasks: they follow in this same transaction.
          if (next.name !== stored.name) await renameProjections()?.(db, ctx, projectId, next.name, emit);
        }
        if (patch.key !== undefined) next.key = patch.key;
        if (patch.startDate !== undefined) next.startDate = patch.startDate;
        if (patch.endDate !== undefined) next.endDate = patch.endDate;
        if (patch.description !== undefined) next.description = patch.description.trim();
        if (patch.tint !== undefined) next.tint = patch.tint;
      }, { tables: taskTxTables(db) });
      return summaryOf(db, ctx, row);
    },

    access: refuse("project-access-settings"),
    setAccess: refuse("project-access-settings"),
    saveTemplate: refuse("project-save-template"),

    async archive(projectId) {
      await requireLiveProject(db, projectId);
      return summaryOf(db, ctx, await archiveProject(db, ctx, projectId));
    },

    // Ownership transfer needs a second person: not local (P12 D-12 / owner decision S8).
    transfer: refuse("project-ownership-transfer"),
    requestTransfer: refuse("project-ownership-transfer"),
    cancelTransfer: refuse("project-ownership-transfer"),
    confirmTransfer: refuse("project-ownership-transfer"),

    // There is no account password locally; the typed project name is the confirmation. Recoverable for 7 days.
    async remove(projectId, { name }) {
      await deleteProject(db, ctx, projectId, name);
    },
  };
}
