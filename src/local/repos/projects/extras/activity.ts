import type { ProjectActivity } from "@/data/project-domain";
import type { ActivityRepository } from "@/data/project-repositories";
import type { EmitOp, LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { SELF_ID } from "./common";
import { localPerson, payloadOf } from "./common";
import { activityTable, type ActivityEntry, type ActivityRow } from "./rows";
import { requireReadableProject } from "./task-source";

/** Free text of an entry (status note, task / milestone titles) stays in the row; outbox payloads carry only the structure. */
const PRIVATE_TEXT = ["note", "task", "title"] as const;

export const PROJECT_ACTIVITY_TABLES = (db: LocalDb) => [activityTable(db)];

/**
 * Appends one real activity row. Inside the caller's transaction (the table list must include `projectActivity`).
 * Callers record only events that happened; nothing is ever inferred later. With `emit` the row also queues its
 * `create` op; without it the row stays local (the caller's own op already describes the change).
 */
export async function logProjectActivityInTx(
  db: LocalDb,
  ctx: LocalRepoContext,
  projectId: string,
  entry: ActivityEntry,
  _emit?: EmitOp,
): Promise<ActivityRow> {
  // P12 matrix A3-022: the server owns the audit trail; local feed rows are device-local (no outbox op, never synced).
  const row = { id: ctx.newId(), projectId, at: ctx.now(), actorId: SELF_ID, rev: 1, updatedAt: ctx.clock(), ...entry } as ActivityRow;
  await activityTable(db).add(row);
  return row;
}

export function createLocalActivityRepository(db: LocalDb): ActivityRepository {
  return {
    async list(projectId, { limit } = {}) {
      await requireReadableProject(db, projectId);
      const rows = await activityTable(db).where("projectId").equals(projectId).toArray();
      // Newest first; id breaks ties between rows written in the same instant (stable across tabs).
      rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
      const person = await localPerson(db);
      const out = rows.map((row): ProjectActivity => {
        const { rev: _rev, updatedAt: _updatedAt, projectId: _projectId, actorId: _actorId, ...rest } = row;
        return { ...rest, actor: person } as ProjectActivity;
      });
      return limit === undefined ? out : out.slice(0, Math.max(0, limit));
    },
  };
}
