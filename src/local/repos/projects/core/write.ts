import type { Table, Transaction } from "dexie";
import { RepositoryError } from "@/data/repositories";
import { writeAtomic, type EmitOp, type LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { LocalRepoContext } from "../../shared/context";
import { assertProjectWritable, readProjectGate } from "../shared";
import { projectPayload, projectsTable, type ProjectRow } from "./rows";

/**
 * writeAtomic wraps every throw as a storage error. Domain refusals (not-found, invalid, conflict, forbidden, LocalUnavailableError) raised
 * INSIDE the transaction must reach the caller unchanged, so they are captured and rethrown here.
 */
export async function writeDomain<T>(
  db: LocalDb,
  tables: Table[],
  work: (tx: Transaction, emit: EmitOp) => Promise<T>,
): Promise<T> {
  let refusal: Error | null = null;
  try {
    return await writeAtomic(db, tables, async (tx, emit) => {
      try {
        return await work(tx, emit);
      } catch (error) {
        if (error instanceof RepositoryError || error instanceof LocalUnavailableError) refusal = error;
        throw error;
      }
    });
  } catch (error) {
    throw refusal ?? error;
  }
}

export interface ChangeProjectOptions {
  /** The revision the caller saw; a different stored rev rejects "conflict". */
  expectedRev?: number;
  /** Tables the apply callback touches besides `projects` (they join the transaction). */
  tables?: Table[];
  /** "writable" (default) = assertProjectWritable; "readable" = only not-found for deleted/missing rows (archive/restore paths). */
  gate?: "writable" | "readable";
}

/**
 * One Project row read, changed and stored in ONE transaction: rev + 1, updatedAt, one `project` update op with baseRev
 * = the rev read here. `apply` mutates a clone and may touch other rows (they must be in `options.tables`).
 */
export async function changeProject(
  db: LocalDb,
  ctx: LocalRepoContext,
  projectId: string,
  apply: (row: ProjectRow, emit: EmitOp, stored: ProjectRow) => Promise<void> | void,
  options: ChangeProjectOptions = {},
): Promise<ProjectRow> {
  return writeDomain(db, [projectsTable(db), ...(options.tables ?? [])], async (_tx, emit) => {
    if (options.gate === "readable") {
      if (!(await readProjectGate(db, projectId))) throw new RepositoryError("not-found", `No project ${projectId}`);
    } else await assertProjectWritable(db, projectId);
    const stored = (await projectsTable(db).get(projectId))!;
    if (options.expectedRev !== undefined && stored.rev !== options.expectedRev) {
      throw new RepositoryError("conflict", `Project ${projectId} changed (rev ${stored.rev}, expected ${options.expectedRev})`);
    }
    const next = structuredClone(stored);
    await apply(next, emit, stored);
    const row: ProjectRow = { ...next, rev: stored.rev + 1, updatedAt: ctx.clock() };
    await projectsTable(db).put(row);
    emit({ entityType: "project", entityId: row.id, op: "update", baseRev: stored.rev, payload: projectPayload(row) });
    return row;
  });
}
