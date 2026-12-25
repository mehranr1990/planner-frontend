import type { LocalDb } from "../../db";
import { RepositoryError } from "@/data/repositories";

/*
 * P16 shared seam (owned by the coordinator). Every Project-scoped WRITE in every lane calls
 * `assertProjectWritable` INSIDE its own writeAtomic transaction (the `projects` table must be in the table list),
 * so a held/archived/deleted Project can never be written by a racing tab.
 * Lane A owns the `projects` row shape; the fields below are the contract the other lanes may rely on.
 */

/** The single local person. Local Projects have exactly one member: the profile owner. */
export const LOCAL_USER_ID = "me";

export interface ProjectGateRow {
  id: string;
  rev: number;
  updatedAt: number;
  /** Lifecycle. Archived Projects are read-only until restored. */
  status: "active" | "archived";
  /** Set when a previously individual Project is KNOWN to have become collaborative: read-only, outbox held. */
  held?: { since: number; reason: "became-collaborative" };
  /** Soft delete (7-day recovery window); a deleted Project is neither readable nor writable. */
  deletedAt?: number;
}

export type ProjectGateRefusal = "not-found" | "archived" | "held" | "deleted";

export class ProjectNotWritableError extends RepositoryError {
  constructor(public readonly reason: ProjectGateRefusal, projectId: string) {
    super(reason === "not-found" || reason === "deleted" ? "not-found" : "forbidden", `project ${projectId}: ${reason}`);
  }
}

/** Reads the Project row inside the caller's transaction; throws unless it can be written. */
export async function assertProjectWritable(db: LocalDb, projectId: string): Promise<ProjectGateRow> {
  const row = (await db.table("projects").get(projectId)) as ProjectGateRow | undefined;
  if (!row) throw new ProjectNotWritableError("not-found", projectId);
  if (row.deletedAt !== undefined) throw new ProjectNotWritableError("deleted", projectId);
  if (row.held) throw new ProjectNotWritableError("held", projectId);
  if (row.status === "archived") throw new ProjectNotWritableError("archived", projectId);
  return row;
}

/** Same read without the writability checks (readers use it to show banners). */
export async function readProjectGate(db: LocalDb, projectId: string): Promise<ProjectGateRow | undefined> {
  const row = (await db.table("projects").get(projectId)) as ProjectGateRow | undefined;
  return row && row.deletedAt === undefined ? row : undefined;
}
