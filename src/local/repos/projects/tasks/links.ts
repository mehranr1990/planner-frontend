import type { DependencyType, ScheduleLink, TaskDependency } from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";
import type { EmitOp } from "../../../db";
import type { Kit } from "./kit";
import { depPayload, depRows, taskRows, type ProjectTaskDepRow } from "./rows";

/*
 * Dependency links of one Project: ONE table backs both the task detail's dependencies and the schedule's links (the mock kept two
 * lists). Cycle rule (mock-project-schedule `dependsOn`, mock-project-task-detail): a link is refused "cycle" when the predecessor
 * already (transitively) depends on the successor; an existing pair is "duplicate".
 */

export const DEPENDENCY_TYPES: readonly DependencyType[] = ["FS", "SS", "FF", "SF"];

/** Whether `from` (transitively) depends on `on` through the links. */
export function dependsOn(links: readonly Pick<ScheduleLink, "predecessorId" | "successorId">[], from: string, on: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === on) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const link of links) if (link.successorId === id) stack.push(link.predecessorId);
  }
  return false;
}

export function checkLinkValues(type: DependencyType, lagDays: number): void {
  if (!DEPENDENCY_TYPES.includes(type)) throw new RepositoryError("invalid", `Unknown dependency type ${String(type)}`);
  if (!Number.isInteger(lagDays) || Math.abs(lagDays) > 3650) throw new RepositoryError("invalid", "The lag is a whole number of days");
}

/** Links whose both ends still exist (deleted tasks keep their links for Undo). `exists` answers for non-task items (milestones). */
export async function liveLinks(kit: Kit, projectId: string, exists: (id: string) => boolean = () => false): Promise<ProjectTaskDepRow[]> {
  const live = new Set((await taskRows(kit.db).where("projectId").equals(projectId).primaryKeys()) as string[]);
  const ok = (id: string) => live.has(id) || exists(id);
  return (await depRows(kit.db).where("projectId").equals(projectId).toArray()).filter((link) => ok(link.predecessorId) && ok(link.successorId));
}

/** Inside a transaction: validates and stores a link (+ op). `exists` says whether an id is a known non-task item. */
export async function addLinkInTx(
  kit: Kit,
  projectId: string,
  input: { predecessorId: string; successorId: string; type: DependencyType; lagDays: number },
  exists: (id: string) => boolean,
  emit: EmitOp,
): Promise<ProjectTaskDepRow> {
  checkLinkValues(input.type, input.lagDays);
  const tasks = new Set((await taskRows(kit.db).bulkGet([input.predecessorId, input.successorId])).flatMap((row) => (row && row.projectId === projectId ? [row.id] : [])));
  for (const id of [input.predecessorId, input.successorId]) if (!tasks.has(id) && !exists(id)) throw new RepositoryError("not-found", "Unknown item");
  const links = await liveLinks(kit, projectId, exists);
  if (input.predecessorId === input.successorId || dependsOn(links, input.predecessorId, input.successorId)) throw new RepositoryError("invalid", "cycle");
  if (links.some((link) => link.predecessorId === input.predecessorId && link.successorId === input.successorId)) throw new RepositoryError("invalid", "duplicate");
  const row: ProjectTaskDepRow = { id: kit.ctx.newId(), projectId, ...input, rev: 1, updatedAt: kit.ctx.clock() };
  await depRows(kit.db).add(row);
  emit({ entityType: "projectTaskDependency", entityId: row.id, op: "create", payload: depPayload(row) });
  return row;
}

export async function removeLinkInTx(kit: Kit, row: ProjectTaskDepRow, emit: EmitOp): Promise<void> {
  const at = kit.ctx.clock();
  await depRows(kit.db).delete(row.id);
  await kit.db.table("tombstones").put({ id: row.id, entityType: "projectTaskDependency", deletedAt: at, updatedAt: at, rev: row.rev });
  emit({ entityType: "projectTaskDependency", entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id } });
}

export async function updateLinkInTx(kit: Kit, row: ProjectTaskDepRow, patch: { type: DependencyType; lagDays: number }, emit: EmitOp): Promise<ProjectTaskDepRow> {
  checkLinkValues(patch.type, patch.lagDays);
  const next: ProjectTaskDepRow = { ...row, type: patch.type, lagDays: patch.lagDays, rev: row.rev + 1, updatedAt: kit.ctx.clock() };
  await depRows(kit.db).put(next);
  emit({ entityType: "projectTaskDependency", entityId: row.id, op: "update", baseRev: row.rev, payload: depPayload(next) });
  return next;
}

export const toScheduleLink = (row: ProjectTaskDepRow): ScheduleLink => ({ id: row.id, predecessorId: row.predecessorId, successorId: row.successorId, type: row.type, lagDays: row.lagDays });

export async function toDependency(kit: Kit, row: ProjectTaskDepRow, titleOf: (id: string) => Promise<string | undefined>): Promise<TaskDependency> {
  return { id: row.id, predecessorId: row.predecessorId, predecessorTitle: (await titleOf(row.predecessorId)) ?? row.predecessorId, type: row.type, lagDays: row.lagDays };
}
