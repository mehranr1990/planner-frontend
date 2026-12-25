import type { Table, Transaction } from "dexie";
import { RepositoryError } from "@/data/repositories";
import { writeAtomic, type EmitOp, type LocalDb } from "../../db";

/**
 * writeAtomic wraps every throw as a storage error. Domain refusals (not-found, invalid, conflict) raised INSIDE the
 * transaction (after reading the row) must reach the caller unchanged, so they are captured and rethrown here.
 * Reads, validation and writes of one entity happen in the one transaction, so concurrent connections serialize.
 */
export async function writeDomain<T>(
  db: LocalDb,
  tables: Table[],
  work: (tx: Transaction, emit: EmitOp) => Promise<T>,
): Promise<T> {
  let refusal: RepositoryError | null = null;
  try {
    return await writeAtomic(db, tables, async (tx, emit) => {
      try {
        return await work(tx, emit);
      } catch (error) {
        if (error instanceof RepositoryError) refusal = error;
        throw error;
      }
    });
  } catch (error) {
    throw refusal ?? error;
  }
}
