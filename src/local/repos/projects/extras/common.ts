import type { Table } from "dexie";
import type { ProjectPerson } from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";
import { LocalUnavailableError } from "../../errors";
import { writeAtomic, type EmitOp, type LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { LOCAL_PERSON } from "../core/rows";

/** The id the local person has on every row (lane A LOCAL_PERSON; lane B assigns tasks to the same id). */
export const SELF_ID = LOCAL_PERSON.id;
import { assertProjectWritable } from "../shared";
import { tombstonesTable, type Stamped } from "./rows";

/*
 * Write primitives of lane C. Every Project-scoped write is ONE writeAtomic whose first step re-checks the Project gate;
 * updates / deletes re-read the row inside the transaction and compare the revision (stale => RepositoryError "conflict"),
 * carry baseRev, and deletes leave a tombstone.
 */
type Keyed = { id: string; projectId: string } & Stamped;

/** Outbox payload of a row: bookkeeping stripped, and the private free text of `omit` kept out of the queue. */
export function payloadOf<T extends Stamped>(row: T, omit: readonly string[] = []): Record<string, unknown> {
  const { rev: _rev, updatedAt: _updatedAt, ...rest } = structuredClone(row) as T & Record<string, unknown>;
  for (const key of omit) delete (rest as Record<string, unknown>)[key];
  return rest;
}

/** A Project-scoped write: gate check + work + outbox ops in one transaction. */
export async function projectWrite<T>(
  db: LocalDb,
  projectId: string,
  tables: readonly Table[],
  work: (emit: EmitOp) => Promise<T>,
): Promise<T> {
  // writeAtomic classifies every throw as a storage error; domain refusals must reach the caller unchanged.
  let refusal: RepositoryError | LocalUnavailableError | null = null;
  try {
    return await writeAtomic(db, [db.table("projects"), tombstonesTable(db), ...tables], async (_tx, emit) => {
      try {
        await assertProjectWritable(db, projectId);
        return await work(emit);
      } catch (error) {
        if (error instanceof RepositoryError || error instanceof LocalUnavailableError) refusal = error;
        throw error;
      }
    });
  } catch (error) {
    throw refusal ?? error;
  }
}

export const notFound = (what: string, id: string) => new RepositoryError("not-found", `No ${what} ${id}`);
export const staleRow = (what: string, id: string) => new RepositoryError("conflict", `${what} ${id} changed`);

/** Row by id, only when it belongs to the Project (another Project's id is "not found", never leaked). */
export async function getOwned<T extends Keyed>(table: Table<T, string>, projectId: string, id: string, what: string): Promise<T> {
  const row = await table.get(id);
  if (!row || row.projectId !== projectId) throw notFound(what, id);
  return row;
}

export async function createRow<T extends Keyed>(
  table: Table<T, string>,
  row: T,
  entityType: string,
  emit: EmitOp,
  omit: readonly string[] = [],
): Promise<T> {
  await table.add(row);
  emit({ entityType, entityId: row.id, op: "create", payload: payloadOf(row, omit) });
  return row;
}

/** Stores `next` over the row currently in the table; `expectedRev` (when given) must equal its rev, else "conflict". */
export async function updateRow<T extends Keyed>(
  table: Table<T, string>,
  next: T,
  ctx: LocalRepoContext,
  entityType: string,
  emit: EmitOp,
  options: { expectedRev?: number; omit?: readonly string[]; what: string },
): Promise<T> {
  const current = await table.get(next.id);
  if (!current) throw notFound(options.what, next.id);
  if (options.expectedRev !== undefined && current.rev !== options.expectedRev) throw staleRow(options.what, next.id);
  const row = { ...structuredClone(next), rev: current.rev + 1, updatedAt: ctx.clock() } as T;
  await table.put(row);
  emit({ entityType, entityId: row.id, op: "update", baseRev: current.rev, payload: payloadOf(row, options.omit) });
  return row;
}

export async function deleteRow<T extends Keyed>(
  db: LocalDb,
  table: Table<T, string>,
  row: T,
  ctx: LocalRepoContext,
  entityType: string,
  emit: EmitOp,
  expectedRev?: number,
): Promise<void> {
  const current = await table.get(row.id);
  if (!current) throw notFound(entityType, row.id);
  if (expectedRev !== undefined && current.rev !== expectedRev) throw staleRow(entityType, row.id);
  await table.delete(row.id);
  const now = ctx.clock();
  await tombstonesTable(db).put({ id: row.id, entityType, deletedAt: now, updatedAt: now, rev: current.rev });
  emit({ entityType, entityId: row.id, op: "delete", baseRev: current.rev, payload: { id: row.id, projectId: row.projectId } });
}

export const stamp = (ctx: LocalRepoContext): Stamped => ({ rev: 1, updatedAt: ctx.clock() });

/** The one local person (lane A's LOCAL_PERSON; the UI may relabel it, ids never change). */
export const localPerson = async (_db: LocalDb): Promise<ProjectPerson> => LOCAL_PERSON;

export const personFor = (person: ProjectPerson, id: string): ProjectPerson => (id === person.id ? person : { id, name: "", initials: "" });

/** Same day arithmetic the mock reports use (Gregorian "YYYY-MM-DD", UTC midnight). */
export const DAY_MS = 86_400_000;
export const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / DAY_MS;
export const fromDayNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export function requireText(value: string | undefined, what: string): string {
  const text = (value ?? "").trim();
  if (!text) throw new RepositoryError("invalid", `${what} is required`);
  return text;
}
