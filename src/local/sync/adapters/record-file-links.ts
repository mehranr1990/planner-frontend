/*
 * TASK_FILE_STATE (CLIENT_RECORD): the two links between a task and a Project file the server has no record of: a
 * library file of the Project linked to a task, and a task's own file taken off it while the file is kept. The file
 * itself is PROJECT_FILE's. Kept by the owner; it grants no access.
 */
import type { LocalDb } from "../../db";
import type { LocalFileRow, LocalTaskFileLinkRow } from "../../files/types";
import { recordsTable } from "../tables";
import { joinKey } from "../ctx";
import type { AdapterCtx } from "../types";
import type { RecordKind } from "./client-record";

const links = (db: LocalDb) => db.table<LocalTaskFileLinkRow, string>("localTaskFileLinks");
const files = (db: LocalDb) => db.table<LocalFileRow, string>("localFiles");
const REMOVED = "task-file-link";
const split = (id: string) => {
  const at = id.indexOf(":");
  return { taskId: id.slice(0, at), fileId: id.slice(at + 1) };
};

/** A Project file (the task's own or a library one) that the server has, on a task of a Project. */
async function uploaded(ctx: AdapterCtx, taskId: string, fileId: string): Promise<boolean> {
  if (!(await ctx.db.table("projectTasks").get(taskId))) return false;
  const file = await files(ctx.db).get(fileId);
  if (!file || (file.ownerType !== "project" && file.ownerId !== taskId)) return false;
  return !!(await recordsTable(ctx.db).where("localKey").equals(joinKey("PROJECT_FILE", fileId)).first())?.rev;
}

export const taskFileStateKind: RecordKind = {
  kind: "TASK_FILE_STATE",
  tables: ["localTaskFileLinks", "localFiles", "projectTasks", "tombstones", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  async keys(ctx) {
    const out: string[] = [];
    const add = async (taskId: string, fileId: string) => {
      if (await uploaded(ctx, taskId, fileId)) out.push(`${taskId}/${await ctx.serverId("PROJECT_FILE", fileId)}`);
    };
    // A task's own file is linked by being its file: only a library file needs telling.
    for (const link of await links(ctx.db).toArray()) if ((await files(ctx.db).get(link.fileId))?.ownerType === "project") await add(link.taskId, link.fileId);
    for (const gone of await ctx.db.tombstones.toArray()) if (gone.entityType === REMOVED) await add(split(gone.id).taskId, split(gone.id).fileId);
    return out;
  },
  key: (ctx, target) => ctx.serverId("PROJECT_TASK", target),
  target: (ctx, key) => ctx.localId("PROJECT_TASK", key),
  async read(ctx, { target, slot, base }) {
    const fileId = await ctx.localId("PROJECT_FILE", slot);
    const id = `${target}:${fileId}`;
    const link = await links(ctx.db).get(id);
    const known = await uploaded(ctx, target, fileId);
    const requires = [{ type: "PROJECT_TASK", localId: target }, { type: "PROJECT_FILE", localId: fileId }];
    if (link && known) return { fields: { linked: true, attachedAt: new Date(link.attachedAt).toISOString() }, requires };
    const gone = link ? undefined : await ctx.db.tombstones.get(id);
    if (known && gone?.entityType === REMOVED)
      return { fields: { linked: false, attachedAt: (base?.attachedAt as string | undefined) ?? new Date(gone.updatedAt).toISOString() }, requires };
    return base ? { fields: base } : null;
  },
  async write(ctx, { target, slot }, fields) {
    const fileId = await ctx.localId("PROJECT_FILE", slot);
    // The file's bytes are still on their way.
    if (!(await files(ctx.db).get(fileId)) || !(await ctx.db.table("projectTasks").get(target))) return false;
    const id = `${target}:${fileId}`;
    if (fields.linked) {
      await ctx.db.tombstones.delete(id);
      if (!(await links(ctx.db).get(id))) await links(ctx.db).put({ id, taskId: target, fileId, attachedAt: Date.parse(fields.attachedAt as string) || ctx.now(), rev: 1 });
    } else {
      await links(ctx.db).delete(id);
      await ctx.db.tombstones.put({ id, entityType: REMOVED, rev: 1, updatedAt: ctx.now() });
    }
  },
  remove: async () => {},
};
