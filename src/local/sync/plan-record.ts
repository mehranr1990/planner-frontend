import type { LocalDb } from "../db";
import { joinKey } from "./ctx";
import { recordsTable } from "./tables";

/** Has the next run compare a synced record again, with no local edit to bring it up. */
export async function planRecord(db: LocalDb, type: string, localId: string): Promise<void> {
  await recordsTable(db).where("localKey").equals(joinKey(type, localId)).modify({ planned: 1 });
}
