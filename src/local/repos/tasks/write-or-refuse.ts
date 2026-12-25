import type { Table, Transaction } from "dexie";
import { RepositoryError } from "@/data/repositories";
import { writeAtomic, type EmitOp, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";

/*
 * writeAtomic classifies everything it catches as a storage error; a domain refusal thrown inside the
 * transaction (validation, not-found, conflict) must reach the caller unchanged. The throw still rolls back
 * every row and outbox op of the transaction.
 */
export async function writeOrRefuse<T>(
  db: LocalDb,
  tables: Table[],
  work: (tx: Transaction, emit: EmitOp) => Promise<T>,
): Promise<T> {
  let refusal: RepositoryError | LocalUnavailableError | undefined;
  try {
    return await writeAtomic(db, tables, async (tx, emit) => {
      try {
        return await work(tx, emit);
      } catch (error) {
        if (error instanceof RepositoryError || error instanceof LocalUnavailableError) refusal = error;
        throw error;
      }
    });
  } catch (error) {
    if (refusal) throw refusal;
    throw error;
  }
}
