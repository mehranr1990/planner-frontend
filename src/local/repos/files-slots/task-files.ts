import { RepositoryError } from "@/data/repositories";
import type { TaskAttachment, TaskFilesRepository } from "@/data/personal-services";
import type { LocalDb } from "../../db";
import { createFileStore, T } from "../../files/file-store";
import type { LocalFileRow } from "../../files/types";
import type { LocalRepoContext } from "../shared/context";
import { taskScope } from "./scopes";

const toAttachment = (row: LocalFileRow, attachedAt: number): TaskAttachment => ({
  fileId: row.id,
  name: row.name,
  mimeType: row.mime,
  sizeBytes: row.sizeBytes,
  // A local file is stored the moment its write commits: there is no in-between state.
  status: "ready",
  attachedAt: new Date(attachedAt).toISOString(),
});

/**
 * Task attachments for Personal tasks and individual-Project tasks. Remove opens the same Undo window as the library
 * (`undoRemove` on the store, finalised by `sweepExpiredFileRemovals`); the online contract returns void, so the coordinator wires Undo through the store.
 */
export function createLocalTaskFilesRepository(db: LocalDb, ctx: LocalRepoContext): TaskFilesRepository {
  const store = createFileStore(db, ctx);
  return {
    async list(taskId) {
      await taskScope(db, taskId);
      const links = await T.links(db).where("taskId").equals(taskId).toArray();
      const out: TaskAttachment[] = [];
      for (const link of links.sort((a, b) => a.attachedAt - b.attachedAt)) {
        const row = await T.files(db).get(link.fileId);
        if (row && !row.removed) out.push(toAttachment(row, link.attachedAt));
      }
      return out;
    },
    async upload(taskId, file) {
      const scope = await taskScope(db, taskId);
      const row = await store.put({ scope, name: file.name, blob: file, attachToTaskId: taskId });
      return toAttachment(row, row.createdAt);
    },
    async download(fileId) {
      return store.getBytes(fileId);
    },
    async detach(taskId, fileId) {
      await store.detach(await taskScope(db, taskId), taskId, fileId);
    },
    async remove(taskId, fileId) {
      const row = await store.get(fileId);
      if (!row || row.ownerType !== "task" || row.ownerId !== taskId) throw new RepositoryError("not-found", `No file ${fileId}`);
      await store.remove(await taskScope(db, taskId), fileId);
    },
    async undoRemove(taskId, fileId) {
      await store.undoRemove(await taskScope(db, taskId), fileId);
    },
  };
}
