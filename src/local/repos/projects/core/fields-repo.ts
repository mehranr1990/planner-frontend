import type { CustomField } from "@/data/project-domain";
import type { FieldRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { assertProjectWritable } from "../shared";
import { requireLiveProject } from "./project-repo";
import { fieldsTable, projectsTable, tombstonesTable, type ProjectFieldRow } from "./rows";
import { writeDomain } from "./write";

/*
 * Settings > Fields. Definitions only: no custom field VALUES are stored locally (the local task row has none), so
 * `valueCount` is always 0 and a type is never locked. `save` replaces the whole list (Fields dirty bar): new fields
 * get an id, changed ones an update, fields left out a delete.
 */

const TYPES: readonly CustomField["type"][] = ["text", "number", "date", "single-select", "multi-select", "person", "url", "checkbox"];

const toField = (row: ProjectFieldRow): CustomField => ({ ...structuredClone(row.field), valueCount: 0 });
const ordered = (rows: ProjectFieldRow[]) => [...rows].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
const payload = (row: ProjectFieldRow) => ({ ...structuredClone(row.field), id: row.id, projectId: row.projectId, position: row.position });

export function createLocalFieldRepository(db: LocalDb, ctx: LocalRepoContext): FieldRepository {
  const rowsOf = (projectId: string) => fieldsTable(db).where("projectId").equals(projectId).toArray();

  return {
    async list(projectId) {
      await requireLiveProject(db, projectId);
      return ordered(await rowsOf(projectId)).map(toField);
    },

    async save(projectId, fields) {
      for (const field of fields) {
        if (!field.name.trim()) throw new RepositoryError("invalid", "field-name");
        if (!TYPES.includes(field.type)) throw new RepositoryError("invalid", `Bad field type "${field.type}"`);
        if (field.min !== undefined && field.max !== undefined && field.max < field.min) throw new RepositoryError("invalid", "field-range");
      }
      return writeDomain(db, [projectsTable(db), fieldsTable(db), tombstonesTable(db)], async (_tx, emit) => {
        await assertProjectWritable(db, projectId);
        const stored = await rowsOf(projectId);
        const byId = new Map(stored.map((row) => [row.id, row]));
        const keep = new Set<string>();
        const out: ProjectFieldRow[] = [];
        for (const [position, input] of fields.entries()) {
          const { id: inputId, valueCount: _valueCount, ...rest } = input as typeof input & { valueCount?: number };
          const before = inputId ? byId.get(inputId) : undefined;
          if (inputId && !before) throw new RepositoryError("not-found", `No field "${inputId}"`);
          const definition = { ...structuredClone(rest), id: before?.id ?? ctx.newId(), name: rest.name.trim() };
          const row: ProjectFieldRow = { id: definition.id, projectId, position, rev: 1, updatedAt: ctx.clock(), field: definition };
          if (!before) {
            await fieldsTable(db).add(row);
            emit({ entityType: "projectField", entityId: row.id, op: "create", payload: payload(row) });
          } else {
            keep.add(before.id);
            const same = before.position === position && JSON.stringify(before.field) === JSON.stringify(definition);
            if (same) {
              out.push(before);
              continue;
            }
            row.rev = before.rev + 1;
            await fieldsTable(db).put(row);
            emit({ entityType: "projectField", entityId: row.id, op: "update", baseRev: before.rev, payload: payload(row) });
          }
          out.push(row);
        }
        for (const row of stored) {
          if (keep.has(row.id)) continue;
          await fieldsTable(db).delete(row.id);
          const now = ctx.clock();
          await tombstonesTable(db).put({ id: row.id, entityType: "projectField", deletedAt: now, updatedAt: now, rev: row.rev });
          emit({ entityType: "projectField", entityId: row.id, op: "delete", baseRev: row.rev, payload: { id: row.id, projectId } });
        }
        return ordered(out).map(toField);
      });
    },

    async remove(projectId, fieldId) {
      await writeDomain(db, [projectsTable(db), fieldsTable(db), tombstonesTable(db)], async (_tx, emit) => {
        await assertProjectWritable(db, projectId);
        const row = await fieldsTable(db).get(fieldId);
        if (!row || row.projectId !== projectId) return;
        await fieldsTable(db).delete(fieldId);
        const now = ctx.clock();
        await tombstonesTable(db).put({ id: fieldId, entityType: "projectField", deletedAt: now, updatedAt: now, rev: row.rev });
        emit({ entityType: "projectField", entityId: fieldId, op: "delete", baseRev: row.rev, payload: { id: fieldId, projectId } });
      });
    },
  };
}
