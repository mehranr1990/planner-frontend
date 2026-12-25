// P16 lane E (Backup/Restore) owns this file. Pure constant, imported by db/migrations/v14.ts (no runtime imports here).
// Device-local: never part of a backup (TABLE_POLICY.backupJournal).
export const BACKUP_STORES: Record<string, string> = {
  // Restore journal: one row per restore attempt (state, touched tables, snapshot id), id = restore id. `kind` keeps room
  // for other device-local bookkeeping rows.
  backupJournal: "id, startedAt, kind",
  // Durable "this restored entity had unsent work in the backup" marks (merge/import-as-new do not restore outbox rows).
  // Included in backups on purpose (a later backup keeps the information). P18 reads it to find unsent work.
  backupDirtyCarry: "id, table, entityId, backupId, restoreId",
};
