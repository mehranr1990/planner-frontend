import { subscribeLocalChanges, LOCAL_CHANGE_ORIGIN, writeAtomic, type LocalDb } from "../../db";
import { parseFocusSession } from "@/features/focus/focus-store";
import type { FocusSnapshot, FocusStorageSave, FocusStorageSeam } from "@/features/focus/focus-storage";
import { focusPendingTable, focusSessionTable } from "./rows";

/*
 * The Focus storage seam on the profile database: the running session (one row) and the unsent-cycle queue
 * (one row per opId). Nothing here touches localStorage or the network. One save = one transaction.
 */
export function createFocusStorage(db: LocalDb, clock: () => number = () => Date.now()): FocusStorageSeam {
  return {
    async load(): Promise<FocusSnapshot> {
      const [row, pending] = await Promise.all([focusSessionTable(db).get("active"), focusPendingTable(db).orderBy("endAt").toArray()]);
      // Re-validated: a corrupt row never crashes the screen, it reads as "no session" (the row stays for diagnosis).
      return { session: row ? parseFocusSession(JSON.stringify(row.session)) : null, pending };
    },
    async save({ session, pending, removedOpIds }: FocusStorageSave) {
      const updatedAt = clock();
      await writeAtomic(db, [focusSessionTable(db), focusPendingTable(db)], async () => {
        if (session) await focusSessionTable(db).put({ key: "active", session, updatedAt });
        else await focusSessionTable(db).delete("active");
        if (removedOpIds.length) await focusPendingTable(db).bulkDelete([...removedOpIds]);
        if (pending.length) await focusPendingTable(db).bulkPut([...pending]);
      });
    },
    subscribe(onExternalChange) {
      return subscribeLocalChanges(db.name, (change) => {
        // This tab's own saves are already in memory; only another tab's writes matter.
        if (change.origin === LOCAL_CHANGE_ORIGIN) return;
        if (change.tables.some((table) => table === "focusSession" || table === "focusPending")) onExternalChange();
      });
    },
  };
}
