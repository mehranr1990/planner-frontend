import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { createLocalFileRepository } from "./project-files";
import { createLocalTaskFilesRepository } from "./task-files";

/** P16 lane D: Personal/Task attachments and the individual Project file library. Voice: see `src/local/files/voice`. */
export const FILE_SLOTS = ["taskFiles", "files"] as const;
export type FileSlots = Pick<Repositories, (typeof FILE_SLOTS)[number]>;

export function createFileSlots(db: LocalDb, ctx: LocalRepoContext): FileSlots {
  return { taskFiles: createLocalTaskFilesRepository(db, ctx), files: createLocalFileRepository(db, ctx) };
}

export { createFileStore, sweepExpiredFileRemovals, purgeProjectFilesInTx, purgeTables, estimateRoom, T as FILE_TABLES } from "../../files/file-store";
export { projectScope, taskScope } from "./scopes";
export { releaseTaskAttachmentsInTx, sweepExpiredTaskFiles, taskLifeState, taskSweepTables } from "../../files/task-sweep";
export type { ReleasedAttachments, TaskFileSweepResult, TaskLifeState } from "../../files/task-sweep";
