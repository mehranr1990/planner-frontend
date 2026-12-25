import type { Table } from "dexie";
import { RepositoryError } from "@/data/repositories";
import { writeAtomic, type EmitOp, type LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { TABLES } from "./rows";

/**
 * One finance write = one writeAtomic transaction. `work` reads the state it depends on (revs, tombstones)
 * INSIDE the transaction. Domain refusals thrown there roll everything back and reach the caller unchanged
 * (writeAtomic would otherwise classify them as storage errors). `extra` adds tables of another lane that the
 * same write must change in the same transaction (the capture an expense is made from).
 */
export async function commitFinance<T>(db: LocalDb, work: (emit: EmitOp) => Promise<T>, extra: Table[] = []): Promise<T> {
  let refusal: RepositoryError | LocalUnavailableError | undefined;
  try {
    return await writeAtomic(
      db,
      [...Object.values(TABLES).map((name) => db.table(name)), ...extra],
      async (_tx, emit) => {
        try {
          return await work(emit);
        } catch (error) {
          if (error instanceof RepositoryError || error instanceof LocalUnavailableError) refusal = error;
          throw error;
        }
      },
    );
  } catch (error) {
    if (refusal) throw refusal;
    throw error;
  }
}
