import { RecoveryError, type RecoveryRepository } from "@/data/personal-services";
import type { LocalDb } from "../../db";
import { listRecoverableProjects, restoreProject } from "./core";
import type { LocalRepoContext } from "../shared/context";

/*
 * "Recently deleted" for the local profile: individual Projects inside their 7-day window (soft delete, lane A).
 * No account password exists on this device, so `recover` takes none; the window and the row revision are checked by
 * the same restoreProject the Project screens use ("conflict" once the window ended).
 */
export function createLocalRecoveryRepository(db: LocalDb, ctx: LocalRepoContext): RecoveryRepository {
  return {
    async list() {
      return (await listRecoverableProjects(db, ctx)).map((p) => ({
        kind: "PROJECT" as const,
        id: p.id,
        title: p.name,
        state: "DELETED" as const,
        recoveryDeadline: new Date(p.recoverUntil).toISOString(),
        revision: 0,
      }));
    },
    async status(kind, id) {
      if (kind !== "PROJECT") return { state: "UNKNOWN", recoveryDeadline: null, jobState: null };
      const row = (await listRecoverableProjects(db, ctx)).find((p) => p.id === id);
      return row ? { state: "DELETED", recoveryDeadline: new Date(row.recoverUntil).toISOString(), jobState: null } : { state: "ACTIVE", recoveryDeadline: null, jobState: null };
    },
    async recover(item) {
      if (item.kind !== "PROJECT") throw new RecoveryError("forbidden");
      try {
        await restoreProject(db, ctx, item.id);
      } catch (error) {
        throw new RecoveryError(error instanceof Error && /expired|window/.test(error.message) ? "ended" : "changed");
      }
    },
  };
}
