import type { ImportDryRun, ImportInspection, ImportRowError, ImportTarget, ProjectWorkflow } from "@/data/project-domain";
import type { ImportRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import { LOCAL_USER_ID } from "../shared";
import { LOCAL_PERSON } from "../core/rows";
import { parseCsv } from "./csv";
import { atomic, initialStatusId, readableScope, validDay, writableScope, type Kit } from "./kit";
import { createProjection, deleteTasks, followOtherParts, type ProjectionWrites } from "./projection";
import { batchRows, selfAssignees, taskPayload, taskRows, type ProjectTaskRow } from "./rows";

/*
 * CSV import (Settings › Import; behaviour: mock-project-settings.ts `imports`). inspect + dryRun change nothing; commit validates and
 * creates every READY row (rows with errors are skipped and were listed by the dry run) in ONE transaction, each as a ProjectTask
 * with its Personal projection. Undo (inside the window) removes the batch the same way. The batch row is a device-local undo handle:
 * no outbox op. No external import (no files, no URLs): CSV text only.
 */

export const IMPORT_UNDO_MINUTES = 10;
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_CHARS = 2_000_000;

const TARGETS: readonly ImportTarget[] = ["title", "status", "assignee", "due", "estimate"];
const HEADER_HINTS: Record<ImportTarget, RegExp> = {
  title: /^(title|name|task|عنوان|نام|کار)$/i,
  status: /^(status|state|وضعیت)$/i,
  assignee: /^(assignee|owner|person|مسئول)$/i,
  due: /^(due|due date|deadline|موعد)$/i,
  estimate: /^(estimate|hours|estimate hours|تخمین)$/i,
};

type Mapping = Readonly<Record<ImportTarget, number | null>>;

interface ReadyRow {
  title: string;
  statusId: string;
  due: string | null;
  estimate: number | null;
}

function parse(csv: string): string[][] {
  if (csv.length > IMPORT_MAX_CHARS) throw new RepositoryError("invalid", "size");
  const rows = parseCsv(csv);
  if (rows.length === 0) throw new RepositoryError("invalid", "empty-csv");
  if (rows.length - 1 > IMPORT_MAX_ROWS) throw new RepositoryError("invalid", "rows");
  return rows;
}

const isMe = (text: string): boolean => {
  const value = text.toLocaleLowerCase();
  return value === "me" || value === "you" || value === LOCAL_USER_ID || value === LOCAL_PERSON.name.toLocaleLowerCase() || value === LOCAL_PERSON.name.split(" ")[0]!.toLocaleLowerCase();
};

/** Row by row, like the mock: every problem of a row is reported; ready rows are returned with resolved values. */
export function validateRows(csv: string, mapping: Mapping, workflow: ProjectWorkflow): { rowsRead: number; valid: ReadyRow[]; errors: ImportRowError[] } {
  if (mapping.title === null) throw new RepositoryError("invalid", "map-title");
  const [, ...rows] = parse(csv);
  const errors: ImportRowError[] = [];
  const valid: ReadyRow[] = [];
  rows.forEach((cells, index) => {
    const value = (target: ImportTarget) => (mapping[target] === null ? "" : (cells[mapping[target]!] ?? "").trim());
    const row = index + 1;
    const rowErrors: ImportRowError[] = [];
    const title = value("title");
    if (!title) rowErrors.push({ row, column: "title", problem: "required", value: "" });
    const statusText = value("status");
    const status = statusText
      ? workflow.statuses.find((candidate) => candidate.id === statusText || candidate.name.toLocaleLowerCase() === statusText.toLocaleLowerCase())
      : workflow.statuses.find((candidate) => candidate.id === initialStatusId(workflow));
    if (!status) rowErrors.push({ row, column: "status", problem: "status", value: statusText });
    // One person locally: a blank assignee is yourself, a name that is not you is not a member.
    const assigneeText = value("assignee");
    if (assigneeText && !isMe(assigneeText)) rowErrors.push({ row, column: "assignee", problem: "member", value: assigneeText });
    const due = value("due");
    if (due && !validDay(due)) rowErrors.push({ row, column: "due", problem: "date", value: due });
    const estimateText = value("estimate");
    const estimate = estimateText ? Number(estimateText) : null;
    if (estimateText && (estimate === null || !Number.isFinite(estimate) || estimate < 0)) rowErrors.push({ row, column: "estimate", problem: "number", value: estimateText });
    if (rowErrors.length > 0) errors.push(...rowErrors);
    else valid.push({ title, statusId: status!.id, due: due || null, estimate });
  });
  return { rowsRead: rows.length, valid, errors };
}

export function createImportRepository(kit: Kit): ImportRepository {
  const { db, ctx } = kit;
  return {
    async config(projectId) {
      await readableScope(db, projectId);
      return { undoMinutes: IMPORT_UNDO_MINUTES };
    },

    async inspect(projectId, csv): Promise<ImportInspection> {
      await readableScope(db, projectId);
      const rows = parse(csv);
      const headers = rows[0]!.map((header) => header.trim());
      const suggested = Object.fromEntries(
        TARGETS.map((target) => {
          const index = headers.findIndex((header) => HEADER_HINTS[target].test(header));
          return [target, index >= 0 ? index : null];
        }),
      ) as Record<ImportTarget, number | null>;
      return { headers, rowCount: rows.length - 1, suggested };
    },

    async dryRun(projectId, csv, mapping): Promise<ImportDryRun> {
      const scope = await readableScope(db, projectId);
      const result = validateRows(csv, mapping, scope.workflow);
      return { rowsRead: result.rowsRead, ready: result.valid.length, errors: result.errors };
    },

    async commit(projectId, csv, mapping) {
      return atomic(kit, async (emit) => {
        const scope = await writableScope(db, projectId);
        const { valid } = validateRows(csv, mapping, scope.workflow);
        if (valid.length === 0) throw new RepositoryError("invalid", "nothing-to-import");
        const phaseId = (await kit.extras.defaultPhaseId?.(db, projectId)) ?? null;
        const siblings = await taskRows(db).where("projectId").equals(projectId).toArray();
        let order = siblings.length ? Math.max(...siblings.map((row) => row.order)) + 1 : 0;
        const writes: ProjectionWrites = { changes: [] };
        const ids: string[] = [];
        for (const item of valid) {
          const id = ctx.newId();
          const instant = ctx.now();
          const row: ProjectTaskRow = {
            id,
            projectId,
            title: item.title,
            statusId: item.statusId,
            phaseId,
            milestoneId: null,
            assignees: selfAssignees(),
            priority: "medium",
            due: item.due,
            start: null,
            estimateHours: item.estimate,
            order: order++,
            createdAt: instant,
            rev: 1,
            updatedAt: ctx.clock(),
            modifiedAt: instant,
          };
          const category = scope.workflow.statuses.find((status) => status.id === item.statusId)?.category;
          if (category === "done") row.completedAt = instant;
          if (category === "active" || category === "done") row.startedAt = instant;
          await taskRows(db).add(row);
          emit({ entityType: "projectTask", entityId: id, op: "create", payload: taskPayload(row) });
          await createProjection(kit, row, scope.name, scope.workflow, ctx.clock(), emit, writes);
          ids.push(id);
        }
        await followOtherParts(kit, writes, ctx.clock(), emit);
        const at = ctx.clock();
        const batchId = ctx.newId();
        const undoUntil = at + IMPORT_UNDO_MINUTES * 60_000;
        await batchRows(db).add({ id: batchId, projectId, taskIds: ids, createdAt: at, undoUntil });
        return { created: ids.length, batchId, undoUntil: new Date(undoUntil).toISOString() };
      });
    },

    async undo(projectId, batchId) {
      await atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        const batch = await batchRows(db).get(batchId);
        if (!batch || batch.projectId !== projectId) throw new RepositoryError("not-found", "No batch");
        if (ctx.clock() > batch.undoUntil) throw new RepositoryError("conflict", "The undo window has ended");
        const rows = (await taskRows(db).bulkGet(batch.taskIds)).flatMap((row) => (row && row.projectId === projectId ? [row] : []));
        await deleteTasks(kit, rows, "import-undo", ctx.clock(), emit);
        await batchRows(db).delete(batchId);
      });
    },
  };
}
