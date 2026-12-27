import type { LocalDb } from "../db";

/**
 * Drops cursors, records and queued requests (not the id mapping, not the recovery area): used before a Backup restore
 * replaces local rows, so no stale cursor or server revision survives. The link stays, switched off, so the data is
 * still bound to its account; nothing is sent until the person turns Sync on again (with a preview).
 */
export async function resetSyncLink(db: LocalDb): Promise<void> {
  if (!db.tables.some((t) => t.name === "syncState")) return;
  await db.transaction("rw", [db.table("syncState"), db.table("syncRecords"), db.table("syncOps")], async () => {
    const link = await db.table("syncState").get("link");
    for (const name of ["syncState", "syncRecords", "syncOps"]) await db.table(name).clear();
    if (link) await db.table("syncState").put({ ...link, status: "off", catalog: [] });
  });
}
