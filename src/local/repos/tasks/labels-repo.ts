import type { Table } from "dexie";
import type { Task } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb, OutboxOp } from "../../db";
import { makeRepoContext, type LocalRepoContext, type LocalRepoContextOptions } from "../shared/context";
import { putTaskUpdate, tasksTable, toTask, type TaskRow } from "../shared/task-rows";
import { writeOrRefuse } from "./write-or-refuse";

/*
 * Label entities (the Backend /labels resource) for the Labels panel and for assigning labels to tasks.
 * A label is id + name + color + archivedAt. Tasks keep the plain `labels` names AND `labelDetails` (id, name,
 * color, archivedAt) exactly like the live API's task read model; every change to a label that tasks show
 * (rename, color, archive, delete) rewrites those tasks in the SAME transaction, one `update` op per task.
 */

export interface LocalLabel {
  id: string;
  name: string;
  color: string | null;
  /** ISO instant, null = active. */
  archivedAt: string | null;
  createdAt: string;
  /** Integer revision (1, +1 per change): the "If-Match" value of the live API. */
  revision: number;
  /** Epoch ms of the last local write. */
  updatedAt: number;
}

export interface LabelRow extends LocalLabel {
  rev: number;
}

interface LabelTombstone {
  id: string;
  entityType: "taskLabel";
  deletedAt: number;
  updatedAt: number;
  rev: number;
}

export interface LabelPage {
  items: LocalLabel[];
  nextCursor: string | null;
}

export interface LocalTaskLabels {
  list(query?: { archived?: boolean; limit?: number; cursor?: string }): Promise<LabelPage>;
  get(id: string): Promise<LocalLabel>;
  create(input: { name: string; color?: string | null }): Promise<LocalLabel>;
  /** `ifRev` = the revision the caller saw; a mismatch is RepositoryError "conflict". */
  update(id: string, patch: { name?: string; color?: string | null; archived?: boolean }, ifRev?: number): Promise<LocalLabel>;
  /** Removes the label from every task and deletes it (tombstoned). */
  remove(id: string, ifRev?: number): Promise<void>;
  /** Idempotent. Archived labels cannot be newly assigned. */
  assign(taskId: string, labelId: string): Promise<Task>;
  unassign(taskId: string, labelId: string): Promise<Task>;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_LIMIT = 100;

function cleanName(value: string): string {
  const name = value.trim();
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new RepositoryError("invalid", "A label needs a name of 1-100 characters");
  return name;
}

function cleanColor(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!COLOR.test(value)) throw new RepositoryError("invalid", `Not a color: "${value}"`);
  return value.toLowerCase();
}

const sameName = (a: string, b: string) => a.toLocaleLowerCase("en") === b.toLocaleLowerCase("en");

function toLabel(row: LabelRow): LocalLabel {
  const { rev: _rev, ...label } = structuredClone(row);
  return label;
}

function detailOf(label: LocalLabel) {
  return { id: label.id, name: label.name, color: label.color, archivedAt: label.archivedAt };
}

/** Writes `labels`/`labelDetails` onto a task copy; empty lists are removed (the tasks repo does the same). */
function setLabels(task: Task, names: string[], details: NonNullable<Task["labelDetails"]>): void {
  if (names.length) task.labels = names;
  else delete task.labels;
  if (details.length) task.labelDetails = details;
  else delete task.labelDetails;
}

export function createLocalTaskLabels(db: LocalDb, options: LocalRepoContextOptions | LocalRepoContext = {}): LocalTaskLabels {
  const ctx = makeRepoContext(options);
  const labels = (): Table<LabelRow, string> => db.table("taskLabels");
  const tombstones = (): Table<LabelTombstone, string> => db.table("taskLabelTombstones");
  const tables = () => [labels(), tombstones(), tasksTable(db)];

  async function require(id: string): Promise<LabelRow> {
    const row = await labels().get(id);
    if (!row) throw new RepositoryError("not-found", `No label "${id}"`);
    return row;
  }

  function checkRev(row: LabelRow, ifRev: number | undefined): void {
    if (ifRev !== undefined && ifRev !== row.rev) throw new RepositoryError("conflict", `Label "${row.id}" changed (rev ${row.rev})`);
  }

  async function assertNameFree(name: string, exceptId?: string): Promise<void> {
    const clash = (await labels().toArray()).find((row) => row.id !== exceptId && sameName(row.name, name));
    if (clash) throw new RepositoryError("conflict", `A label named "${name}" already exists`);
  }

  function putLabel(row: LabelRow, before: LabelRow | undefined, emit: (op: OutboxOp) => void): Promise<unknown> {
    emit({
      entityType: "taskLabel",
      entityId: row.id,
      op: before ? "update" : "create",
      ...(before ? { baseRev: before.rev } : {}),
      payload: toLabel(row),
    });
    return labels().put(row);
  }

  return {
    async list(query = {}) {
      const rows = (await labels().toArray())
        .filter((row) => query.archived === undefined || (row.archivedAt !== null) === query.archived)
        .sort((a, b) => a.name.localeCompare(b.name, "en") || (a.id < b.id ? -1 : 1));
      const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), 200);
      const offset = query.cursor ? Number(query.cursor) : 0;
      if (!Number.isInteger(offset) || offset < 0) throw new RepositoryError("invalid", "Bad cursor");
      const page = rows.slice(offset, offset + limit);
      return { items: page.map(toLabel), nextCursor: offset + limit < rows.length ? String(offset + limit) : null };
    },

    async get(id) {
      return toLabel(await require(id));
    },

    async create(input) {
      const name = cleanName(input.name);
      const color = cleanColor(input.color);
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        await assertNameFree(name);
        const at = ctx.clock();
        const row: LabelRow = { id: ctx.newId(), name, color, archivedAt: null, createdAt: ctx.now(), revision: 1, rev: 1, updatedAt: at };
        await putLabel(row, undefined, emit);
        // Tasks that already carry this name as plain text become linked to the new entity.
        for (const task of await tasksTable(db).toArray()) {
          if (!task.labels?.includes(name) || task.labelDetails?.some((detail) => sameName(detail.name, name))) continue;
          const next = toTask(task);
          setLabels(next, next.labels ?? [], [...(next.labelDetails ?? []), detailOf(row)]);
          await putTaskUpdate(db, task, next, at, emit);
        }
        return toLabel(row);
      });
    },

    async update(id, patch, ifRev) {
      const name = patch.name === undefined ? undefined : cleanName(patch.name);
      const color = patch.color === undefined ? undefined : cleanColor(patch.color);
      if (name === undefined && color === undefined && patch.archived === undefined) throw new RepositoryError("invalid", "Nothing to change");
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        const before = await require(id);
        checkRev(before, ifRev);
        const at = ctx.clock();
        const next: LabelRow = { ...before };
        if (name !== undefined) next.name = name;
        if (color !== undefined) next.color = color;
        if (patch.archived !== undefined) next.archivedAt = patch.archived ? (before.archivedAt ?? ctx.now()) : null;
        const changed = next.name !== before.name || next.color !== before.color || next.archivedAt !== before.archivedAt;
        if (!changed) return toLabel(before);
        // A name must stay unique; checking restore too, because the name may have been taken meanwhile.
        if (next.name !== before.name || (before.archivedAt && !next.archivedAt)) await assertNameFree(next.name, id);
        next.rev = before.rev + 1;
        next.revision = next.rev;
        next.updatedAt = at;
        await putLabel(next, before, emit);
        for (const task of await tasksTable(db).toArray()) {
          const index = task.labelDetails?.findIndex((detail) => detail.id === id) ?? -1;
          if (index < 0) continue;
          const draft = toTask(task);
          const details = [...(draft.labelDetails ?? [])];
          const oldName = details[index]!.name;
          details[index] = detailOf(next);
          const names = [...(draft.labels ?? [])].map((label) => (label === oldName ? next.name : label));
          setLabels(draft, [...new Set(names)], details);
          await putTaskUpdate(db, task, draft, at, emit);
        }
        return toLabel(next);
      });
    },

    async remove(id, ifRev) {
      await writeOrRefuse(db, tables(), async (_tx, emit) => {
        const before = await require(id);
        checkRev(before, ifRev);
        const at = ctx.clock();
        for (const task of await tasksTable(db).toArray()) {
          const detail = task.labelDetails?.find((item) => item.id === id);
          if (!detail) continue;
          const draft = toTask(task);
          setLabels(
            draft,
            (draft.labels ?? []).filter((label) => label !== detail.name),
            (draft.labelDetails ?? []).filter((item) => item.id !== id),
          );
          await putTaskUpdate(db, task, draft, at, emit);
        }
        await labels().delete(id);
        await tombstones().put({ id, entityType: "taskLabel", deletedAt: at, updatedAt: at, rev: before.rev });
        emit({ entityType: "taskLabel", entityId: id, op: "delete", baseRev: before.rev, payload: { id } });
      });
    },

    async assign(taskId, labelId) {
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        const label = await require(labelId);
        const task = await tasksTable(db).get(taskId);
        if (!task) throw new RepositoryError("not-found", `No task "${taskId}"`);
        if (task.labelDetails?.some((detail) => detail.id === labelId)) return toTask(task);
        if (label.archivedAt) throw new RepositoryError("invalid", "An archived label cannot be assigned");
        const draft = toTask(task);
        const names = draft.labels?.includes(label.name) ? draft.labels : [...(draft.labels ?? []), label.name];
        setLabels(draft, names, [...(draft.labelDetails ?? []), detailOf(label)]);
        return toTask(await putTaskUpdate(db, task, draft, ctx.clock(), emit));
      });
    },

    async unassign(taskId, labelId) {
      return writeOrRefuse(db, tables(), async (_tx, emit) => {
        const label = await require(labelId);
        const task = await tasksTable(db).get(taskId);
        if (!task) throw new RepositoryError("not-found", `No task "${taskId}"`);
        if (!task.labelDetails?.some((detail) => detail.id === labelId)) return toTask(task);
        const draft = toTask(task);
        setLabels(
          draft,
          (draft.labels ?? []).filter((name) => name !== label.name),
          (draft.labelDetails ?? []).filter((detail) => detail.id !== labelId),
        );
        return toTask(await putTaskUpdate(db, task, draft, ctx.clock(), emit));
      });
    },
  };
}

export type { TaskRow };
