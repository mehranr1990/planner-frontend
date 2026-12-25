import type { Table } from "dexie";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb, OutboxRecord } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { locallyKnownIndividual, type ProjectMembershipFacts } from "./individual";
import { existingTable, holdsTable, projectsTable, type ProjectHoldRow, type ProjectRow } from "./rows";
import { writeDomain } from "./write";

/*
 * Held / read-only flip (P12 D-11). When a Project is KNOWN to have become collaborative it is set `held` (readable and
 * exportable, never writable: assertProjectWritable refuses it) and its not-yet-applied outbox ops are held.
 *
 * Outbox contract for P18 (OutboxStatus is frozen, so "held" is not a status): every held op keeps its status but
 * carries `heldProjectId`, and the Project's `projectHolds` row lists its opIds. The drain loop MUST skip an op when
 * `record.heldProjectId` is set, or when `isOutboxOpHeld(db, record)` is true (covers ops written by an older tab that
 * had not seen the flip). Nothing can be written for a held Project afterwards, so the set is complete. Releasing a
 * hold (discard / keep as local copy) is a P18 decision and removes the hold row, the field and `held`.
 */

const SKIP_TABLES = new Set(["outbox", "meta", "drafts", "schemaLog", "tombstones", "projects", "projectHolds"]);

export type HeldOutboxRecord = OutboxRecord & { heldProjectId?: string };

type OpResolver = (op: OutboxRecord) => string | undefined;
const resolvers: OpResolver[] = [];

/** Other lanes (or the coordinator) register how an outbox op of theirs maps to a Project when the default cannot. */
export function registerProjectOpResolver(resolver: OpResolver): void {
  resolvers.push(resolver);
}

/** The Project an outbox op belongs to: own entity types by entityId, every other op by `payload.projectId`. */
export function projectIdOfOp(op: OutboxRecord): string | undefined {
  if (op.entityType === "project" || op.entityType === "projectWorkflow" || op.entityType === "projectWorkflowDraft") return op.entityId;
  const payload = op.payload as { projectId?: unknown } | null;
  if (payload && typeof payload === "object" && typeof payload.projectId === "string") return payload.projectId;
  for (const resolve of resolvers) {
    const found = resolve(op);
    if (found) return found;
  }
  return undefined;
}

/** Project ids that are held (P18: consult before draining). */
export async function heldProjectIds(db: LocalDb): Promise<ReadonlySet<string>> {
  return new Set((await holdsTable(db).toArray()).map((hold) => hold.projectId));
}

/** True when the op carries the hold mark or its Project is held. */
export async function isOutboxOpHeld(db: LocalDb, op: OutboxRecord): Promise<boolean> {
  if ((op as HeldOutboxRecord).heldProjectId) return true;
  const projectId = projectIdOfOp(op);
  return projectId !== undefined && (await holdsTable(db).get(projectId)) !== undefined;
}

/** Tables whose rows carry an indexed `projectId`, plus the Personal `tasks` projections: they tell which entity ids belong to a Project. */
const ownerTables = (db: LocalDb): Table[] =>
  db.tables.filter((table) => !SKIP_TABLES.has(table.name) && (table.name === "tasks" || table.schema.idxByName["projectId"] !== undefined));

/** Tables a hold flip touches (the outbox joins every writeAtomic automatically). */
export const holdTables = (db: LocalDb): Table[] => [projectsTable(db), holdsTable(db), ...ownerTables(db)];

/**
 * Ids of every entity row of this Project (tasks, projections, milestones, risks, task tombstones, ...). An op whose
 * payload has no `projectId` (a delete carries only `{id}`) still belongs to the Project when its entityId is one of these.
 */
async function ownedEntityIds(db: LocalDb, projectId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const table of ownerTables(db)) {
    const keys =
      table.name === "tasks"
        ? await table.filter((row) => (row as { projectId?: unknown }).projectId === projectId).primaryKeys()
        : await table.where("projectId").equals(projectId).primaryKeys();
    for (const key of keys) ids.add(String(key));
  }
  return ids;
}

/**
 * Inside a transaction listing `holdTables(db)`: sets `held` on the row (no rev bump), writes the hold row and marks the Project's
 * unapplied outbox ops. No outbox op is emitted (a held flip is local state). Returns false when it was already held.
 */
export async function holdInTx(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<boolean> {
  const stored = await projectsTable(db).get(projectId);
  if (!stored || stored.deletedAt !== undefined) throw new RepositoryError("not-found", `No project ${projectId}`);
  if (stored.held) return false;
  const since = ctx.clock();
  const opIds: string[] = [];
  const owned = await ownedEntityIds(db, projectId);
  await db.outbox.toCollection().modify((op) => {
    if (projectIdOfOp(op) !== projectId && !owned.has(op.entityId)) return;
    (op as HeldOutboxRecord).heldProjectId = projectId;
    opIds.push(op.opId);
  });
  await holdsTable(db).put({ projectId, since, reason: "became-collaborative", opIds });
  // No rev bump: the flip is local state the server never sees, and writability is enforced by the gate, not by rev.
  await projectsTable(db).put({ ...stored, held: { since, reason: "became-collaborative" } });
  return true;
}

/** The held flip as one transaction (see holdInTx). Idempotent. */
export async function markCollaborative(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<{ held: true; heldOps: number }> {
  return writeDomain(db, holdTables(db), async () => {
    await holdInTx(db, ctx, projectId);
    const hold = await holdsTable(db).get(projectId);
    return { held: true as const, heldOps: hold?.opIds.length ?? 0 };
  });
}

/**
 * P18 entry point: a sync observed the Project's membership facts. They are stored on the row (no rev bump, no op: it
 * is a cache of the server) and, when D-11 says the Project is no longer individual, the Project is held in the same
 * transaction.
 */
export async function observeRemoteMembership(
  db: LocalDb,
  ctx: LocalRepoContext,
  projectId: string,
  facts: ProjectMembershipFacts,
): Promise<{ individual: boolean; held: boolean }> {
  return writeDomain(db, holdTables(db), async () => {
    const stored = await projectsTable(db).get(projectId);
    if (!stored || stored.deletedAt !== undefined) throw new RepositoryError("not-found", `No project ${projectId}`);
    await projectsTable(db).put({ ...stored, remote: structuredClone(facts) });
    const verdict = locallyKnownIndividual({ remote: facts });
    if (!verdict.individual) await holdInTx(db, ctx, projectId);
    return { individual: verdict.individual, held: !verdict.individual || stored.held !== undefined };
  });
}

/** Plain JSON a held Project can be exported as. Blobs become descriptors; nothing is dropped silently. */
export interface HeldProjectExport {
  schema: "planexa-project-export/1";
  exportedAt: string;
  project: ProjectRow;
  hold: ProjectHoldRow | null;
  /** Rows of every local table that carries this projectId (a table another lane has not created is simply absent). */
  tables: Record<string, unknown[]>;
  /** Outbox ops of this Project that never reached the server. */
  unsentOps: OutboxRecord[];
}

function plain(value: unknown): unknown {
  if (typeof Blob !== "undefined" && value instanceof Blob) return { $blob: true, size: value.size, type: value.type };
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return { $binary: true, bytes: value.byteLength };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plain(inner)]));
  return value;
}

/** Readable even while held. Works for any live Project, held or not. */
export async function exportHeldProject(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<HeldProjectExport> {
  const tables = db.tables.filter((table) => !SKIP_TABLES.has(table.name) && existingTable(db, table.name));
  return db.transaction("r", [projectsTable(db), holdsTable(db), db.outbox, ...tables], async () => {
    const project = await projectsTable(db).get(projectId);
    if (!project || project.deletedAt !== undefined) throw new RepositoryError("not-found", `No project ${projectId}`);
    const out: Record<string, unknown[]> = {};
    for (const table of tables) {
      const rows = (await table.toArray()).filter((row) => (row as { projectId?: unknown }).projectId === projectId);
      if (rows.length) out[table.name] = rows.map(plain);
    }
    const owned = await ownedEntityIds(db, projectId);
    const unsentOps = (await db.outbox.toArray()).filter((op) => projectIdOfOp(op) === projectId || owned.has(op.entityId));
    return {
      schema: "planexa-project-export/1" as const,
      exportedAt: ctx.now(),
      project: plain(project) as ProjectRow,
      hold: (await holdsTable(db).get(projectId)) ?? null,
      tables: out,
      unsentOps: plain(unsentOps) as OutboxRecord[],
    };
  });
}
