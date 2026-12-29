/*
 * A library (Personal) file attached to an individual-Project task. The server keeps the two spaces apart, so
 * PROJECT_FILE_ATTACH makes a copy on the task and PROJECT_FILE_DETACH takes it off again. Here the file stays one
 * file: this entry says which project file id is the copy of which link, and TASK_FILE tells the other devices.
 */
import type { LocalDb } from "../../db";

export interface CopyEntry {
  taskId: string;
  fileId: string;
  /** Server id of the library version that was copied. */
  libraryId?: string;
  /** The library file is gone: the copy is an ordinary project file from now on. */
  gone?: boolean;
}

const PREFIX = "syncCopy:";

export const copyOf = async (db: LocalDb, copyId: string): Promise<CopyEntry | undefined> => ((await db.table("meta").get(PREFIX + copyId)) as { value: CopyEntry } | undefined)?.value;
export const saveCopy = async (db: LocalDb, copyId: string, value: CopyEntry): Promise<void> => void (await db.table("meta").put({ key: PREFIX + copyId, value }));
export const dropCopy = async (db: LocalDb, copyId: string): Promise<void> => void (await db.table("meta").delete(PREFIX + copyId));
export const allCopies = async (db: LocalDb): Promise<[string, CopyEntry][]> =>
  ((await db.table("meta").where("key").startsWith(PREFIX).toArray()) as { key: string; value: CopyEntry }[]).map((row) => [row.key.slice(PREFIX.length), row.value]);
