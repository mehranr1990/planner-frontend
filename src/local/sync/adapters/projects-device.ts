/*
 * What of a Project exists only on this device. Nothing here is ever sent: each item is listed in `status().waiting`
 * ("not-synced:<what>") so partially carried data never reads as fully synced, and the same rules decide what a purge
 * after revoked access must set aside.
 */
import type { LocalDb } from "../../db";
import { projectsTable } from "../../repos/projects/core/rows";
import { taskRows, type ProjectTaskRow } from "../../repos/projects/tasks/rows";
import { joinKey } from "../ctx";
import { recordsTable } from "../tables";
import type { AdapterCtx, EntityAdapter } from "../types";
import { TABLES } from "./projects-shared";
import { workflowOf } from "./projects-work";

type Row = Record<string, unknown>;

/** Planning on a Project task that the server has no place for. */
/** table -> what of one row stays here. Tables not listed are carried completely (or are reported elsewhere). */
export const DEVICE_ONLY: Record<string, (ctx: AdapterCtx, row: never) => Promise<string[]>> = {};

const OUTBOX: Record<string, string> = {
  projectTask: "projectTasks",
};

const table = (db: LocalDb, name: string) => db.table<Row, string>(name);
const local = (name: string, id: string) => `${name}:${id}`;

export const deviceOnlyAdapter: EntityAdapter<Record<string, never>> = {
  type: "PROJECT_DEVICE_ONLY",
  deviceOnly: true,
  version: 5,
  order: 99,
  space: "project",
  tables: TABLES,
  important: [],
  text: [],
  outbox: {
    ...Object.fromEntries(Object.entries(OUTBOX).map(([entity, name]) => [entity, (op) => [local(name, op.entityId)]])),
  },
  async listLocal(ctx) {
    const ids: string[] = [];
    for (const [name, reasons] of Object.entries(DEVICE_ONLY)) {
      const key = table(ctx.db, name).schema.primKey.keyPath as string;
      for (const row of await table(ctx.db, name).toArray()) if ((await reasons(ctx, row as never)).length) ids.push(local(name, String(row[key])));
    }
    return ids;
  },
  async read(ctx, localId) {
    const split = localId.indexOf(":");
    const name = localId.slice(0, split);
    const row = await table(ctx.db, name)?.get(localId.slice(split + 1));
    if (!row) return null;
    if ((await projectsTable(ctx.db).get(String(row.projectId ?? row.id)))?.deletedAt !== undefined) return null;
    const reasons = await DEVICE_ONLY[name]!(ctx, row as never);
    return reasons.length ? { fields: {}, waiting: `not-synced:${reasons.join(",")}` } : null;
  },
  toFields: () => ({}),
  command: () => null,
  async write() {},
  async remove() {},
};

/** Drops the sync bookkeeping of purged rows' device-only entries. */
export async function forgetDeviceOnly(ctx: AdapterCtx, removed: Record<string, unknown[]>): Promise<void> {
  for (const [name, rows] of Object.entries(removed)) {
    const key = table(ctx.db, name).schema.primKey.keyPath as string;
    for (const row of rows as Row[]) await recordsTable(ctx.db).where("localKey").equals(joinKey("PROJECT_DEVICE_ONLY", local(name, String(row[key])))).delete();
  }
}
