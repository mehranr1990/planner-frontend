import type { Table } from "dexie";
import type { ProjectWorkflow, ProjectTask, TaskDependency } from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";
import type { Task } from "@/data/domain";
import { writeAtomic, type EmitOp, type LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import type { LocalRepoContext } from "../../shared/context";
import type { TaskCouplingPart } from "../../shared/coupling";
import { StaleTaskRow } from "../../shared/task-rows";
import { readWorkflowInTx } from "../core/workflow-read";
import { ProjectNotWritableError, assertProjectWritable, readProjectGate, type ProjectGateRow } from "../shared";
import { OWN_TABLE_NAMES } from "./rows";

/*
 * What every write of this lane shares: the optional hooks into other lanes, the transaction table list, the
 * writeAtomic wrapper that keeps domain errors intact, and the in-transaction Project gate + workflow read.
 */

/** Optional readers/writers of rows owned by other lanes; wired by the coordinator (see INTERFACE.md). Absent = refused or stated empty. */
export interface ProjectTaskExtras {
  /** Tables the hooks below read or write inside a transaction. */
  tableNames?: readonly string[];
  /** Inside a write transaction: does the phase exist in the Project? (false -> "not-found") */
  phaseExists?(db: LocalDb, projectId: string, phaseId: string): Promise<boolean>;
  milestoneExists?(db: LocalDb, projectId: string, milestoneId: string): Promise<boolean>;
  /** Phase new imported tasks go to (the first open phase); absent/null = no phase. */
  defaultPhaseId?(db: LocalDb, projectId: string): Promise<string | null>;
  /** Lane C project activity (kinds: moved, completed). Inside the same transaction. */
  logActivity?(db: LocalDb, ctx: LocalRepoContext, projectId: string, entry: { kind: "moved"; task: string; status: string } | { kind: "completed"; task: string }, emit: EmitOp): Promise<void>;
  /** Hours logged on a task (lane C work logs). Absent = 0, because no local store can hold them. */
  loggedHours?(db: LocalDb, projectId: string, taskId: string): Promise<number>;
  customFields?(db: LocalDb, projectId: string, taskId: string): Promise<readonly { label: string; value: string }[]>;
  files?(db: LocalDb, projectId: string, taskId: string): Promise<readonly { id: string; name: string }[]>;
  downloadFile?(db: LocalDb, projectId: string, taskId: string, fileId: string): Promise<Blob>;
  /** Milestones as dated schedule nodes (read) and their move (write, inside the apply transaction). */
  milestones?(db: LocalDb, projectId: string): Promise<readonly { id: string; title: string; due: string; rev: number }[]>;
  moveMilestone?(db: LocalDb, ctx: LocalRepoContext, projectId: string, milestoneId: string, due: string, revision: number, emit: EmitOp): Promise<void>;
}

export interface Kit {
  db: LocalDb;
  ctx: LocalRepoContext;
  /** The OTHER task coupling parts (block follow, goals, recurrence); never this lane's own part. */
  coupling: TaskCouplingPart | undefined;
  extras: ProjectTaskExtras;
}

/** The coupling the cleanup seams (fixed signatures, no coupling argument) use, per database. */
const registered = new WeakMap<LocalDb, Kit>();
export const registerKit = (kit: Kit): void => void registered.set(kit.db, kit);
export const registeredKit = (db: LocalDb): Kit | undefined => registered.get(db);

const existing = (db: LocalDb, names: readonly string[]): Table[] =>
  names.flatMap((name) => {
    const table = db.tables.find((candidate) => candidate.name === name);
    return table ? [table] : [];
  });

/** Tables a transaction that writes ProjectTasks (and their projections) must list. Tolerates tables other lanes have not registered. */
export function projectTaskTables(db: LocalDb, extra: readonly string[] = []): Table[] {
  const kit = registered.get(db);
  const names = [
    ...OWN_TABLE_NAMES,
    "tasks",
    "tombstones",
    "projects",
    "projectWorkflows",
    // Read-only: dated milestones for the schedule graph (lane C table).
    "projectMilestones",
    ...(kit?.coupling?.tableNames ?? []),
    ...(kit?.extras.tableNames ?? []),
    ...extra,
  ];
  return existing(db, [...new Set(names)]);
}

/** Table names this lane's coupling part joins into the Tasks repository transaction. */
export const OWN_TABLES_FOR_COUPLING = (db: LocalDb): string[] =>
  existing(db, [...OWN_TABLE_NAMES, "projects", "projectWorkflows"]).map((table) => table.name);

/** Public form of the table list for transactions of other lanes (Project delete / restore / rename). */
export const PROJECT_TASK_TX_TABLES = (db: LocalDb): Table[] => projectTaskTables(db);

/** Errors thrown for the caller (not storage failures): they pass through writeAtomic's classifier untouched. */
export const isDomainError = (error: unknown): boolean =>
  error instanceof RepositoryError || error instanceof LocalUnavailableError || error instanceof StaleTaskRow;

/** writeAtomic with domain errors preserved; a stale projection row (concurrent write) is a conflict, never a half write. */
export async function atomic<T>(kit: Kit, work: (emit: EmitOp) => Promise<T>, extraTables: readonly string[] = []): Promise<T> {
  let domain: unknown;
  try {
    return await writeAtomic(kit.db, projectTaskTables(kit.db, extraTables), async (_tx, emit) => {
      try {
        return await work(emit);
      } catch (error) {
        if (isDomainError(error)) domain = error;
        throw error;
      }
    });
  } catch (error) {
    if (domain instanceof StaleTaskRow) throw new RepositoryError("conflict", `Task ${domain.taskId} changed concurrently`);
    if (domain !== undefined) throw domain;
    throw error;
  }
}

export interface ProjectScope {
  gate: ProjectGateRow;
  name: string;
  workflow: ProjectWorkflow;
}

/** Inside a write transaction: the Project must be writable; returns its name (for the projection) and workflow. */
export async function writableScope(db: LocalDb, projectId: string): Promise<ProjectScope> {
  const gate = await assertProjectWritable(db, projectId);
  return { gate, name: nameOf(gate), workflow: await readWorkflowInTx(db, projectId) };
}

/** Reads (no writability needed): not-found for a missing or deleted Project. */
export async function readableScope(db: LocalDb, projectId: string): Promise<ProjectScope & { writable: boolean }> {
  const gate = await readProjectGate(db, projectId);
  if (!gate) throw new RepositoryError("not-found", `No project ${projectId}`);
  return { gate, name: nameOf(gate), workflow: await readWorkflowInTx(db, projectId), writable: gate.status === "active" && !gate.held };
}

/** `ProjectGateRow` has no name; lane A's row does. Read defensively (an unnamed Project projects with an empty name). */
const nameOf = (gate: ProjectGateRow): string => (typeof (gate as { name?: unknown }).name === "string" ? (gate as unknown as { name: string }).name : "");

export { ProjectNotWritableError };

// ── workflow helpers ─────────────────────────────────────────────────────

export const categoryOf = (workflow: ProjectWorkflow, statusId: string) => workflow.statuses.find((status) => status.id === statusId)?.category;
export const isDoneStatus = (workflow: ProjectWorkflow, statusId: string): boolean => categoryOf(workflow, statusId) === "done";

/** Where a task starts: the first status (mock/API: the workflow's initial state). */
export const initialStatusId = (workflow: ProjectWorkflow): string => workflow.statuses.find((status) => status.category === "todo")?.id ?? workflow.statuses[0]!.id;

/** The status a Personal "done" maps to: the shipped Done status, else the first done-category one. */
export function doneStatusId(workflow: ProjectWorkflow): string | undefined {
  return (workflow.statuses.find((status) => status.category === "done" && status.key === "done") ?? workflow.statuses.find((status) => status.category === "done"))?.id;
}

/** The status a Personal reopen maps to: the one before done when it still exists and is open, else the first open status. */
export function reopenStatusId(workflow: ProjectWorkflow, before: string | undefined): string {
  if (before && workflow.statuses.some((status) => status.id === before && status.category !== "done" && status.category !== "canceled")) return before;
  return workflow.statuses.find((status) => status.category === "todo")?.id ?? workflow.statuses.find((status) => status.category !== "done" && status.category !== "canceled")?.id ?? workflow.statuses[0]!.id;
}

// ── validation ───────────────────────────────────────────────────────────

export const TITLE_MAX = 300;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function cleanTitle(value: string): string {
  const title = value.trim();
  if (!title) throw new RepositoryError("invalid", "Title is required");
  if (title.length > TITLE_MAX) throw new RepositoryError("invalid", `Title is at most ${TITLE_MAX} characters`);
  return title;
}

export function validDay(value: string): boolean {
  return DAY.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
}

export function checkDay(value: string | null | undefined, what: string): void {
  if (value !== null && value !== undefined && !validDay(value)) throw new RepositoryError("invalid", `${what} is not a day: "${value}"`);
}

export function checkEstimate(value: number | null | undefined): void {
  if (value !== null && value !== undefined && (!Number.isFinite(value) || value < 0)) throw new RepositoryError("invalid", `Not an estimate: ${value}`);
}

export type { ProjectTask, TaskDependency, Task };
