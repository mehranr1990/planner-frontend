import type { Table, Transaction } from "dexie";
import { RepositoryError } from "@/data/repositories";
import { classifyStorageError, LocalStorageError, writeAtomic, type EmitOp, type LocalDb } from "../db";
import { LocalFileError, type LocalFileErrorKind } from "./types";

/**
 * writeAtomic for file writes: domain refusals (RepositoryError, Project gate) reach the caller unchanged; storage failures
 * (quota, interrupted/aborted, closed) become a LocalFileError naming the file. The transaction has rolled back either way.
 */
export async function writeFileDomain<T>(
  db: LocalDb,
  tables: Table[],
  subject: { name: string; sizeBytes?: number },
  work: (tx: Transaction, emit: EmitOp) => Promise<T>,
): Promise<T> {
  let refusal: unknown = null;
  try {
    return await writeAtomic(db, tables, async (tx, emit) => {
      try {
        return await work(tx, emit);
      } catch (error) {
        // Capture anything that is not a storage failure so it is not re-wrapped.
        if (!isStorageFailure(error)) refusal = error;
        throw error;
      }
    });
  } catch (error) {
    if (refusal) throw refusal;
    const storage = error instanceof LocalStorageError ? error : classifyStorageError(error);
    const kind: LocalFileErrorKind =
      storage.kind === "quota" || storage.kind === "aborted" || storage.kind === "closed" || storage.kind === "unavailable" ? storage.kind : "unknown";
    throw new LocalFileError(kind, subject.name, subject.sizeBytes, error);
  }
}

function isStorageFailure(error: unknown): boolean {
  if (error instanceof RepositoryError) return false;
  if (error instanceof LocalFileError) return false;
  return classifyStorageError(error).kind !== "unknown";
}
