import { RepositoryError } from "@/data/repositories";
import { LocalStorageError, writeAtomic } from "../../db";

/** writeAtomic, except a RepositoryError thrown by a validation inside the transaction surfaces as itself (the rollback still happened). */
export const writeFocus: typeof writeAtomic = async (...args) => {
  try {
    return await writeAtomic(...args);
  } catch (error) {
    if (error instanceof LocalStorageError && error.cause instanceof RepositoryError) throw error.cause;
    throw error;
  }
};
