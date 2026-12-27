/** Dexie index strings of the sync tables (v16). Domain adapters never add to these; they are generic. */
export const SYNC_STORES = {
  syncState: "key",
  syncRecords: "key, type, scope, localKey",
  syncOps: "opId, recordKey, state, createdSeq",
  syncIds: "key, server",
  syncRecovery: "id, recordKey, kind",
} as const;
