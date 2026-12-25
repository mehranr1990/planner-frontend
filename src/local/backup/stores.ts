// P16 lane E (Backup/Restore) owns this file. Pure constant, imported by db/migrations/v14.ts (no runtime imports here).
// Device-local: never part of a backup (TABLE_POLICY.backupJournal).
export const BACKUP_STORES: Record<string, string> = {
  // Restore journal: one row per restore attempt (state, touched tables, snapshot id), id = restore id. `kind` keeps room
  // for other device-local bookkeeping rows.
  backupJournal: "id, startedAt, kind",
};
