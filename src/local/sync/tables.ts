import type { Table } from "dexie";
import type { LocalDb } from "../db";
import type { IdRow, LeaseRow, LinkRow, OpRow, RecordRow, RecoveryRow, ScopeRow } from "./types";

export const stateTable = (db: LocalDb): Table<LinkRow | ScopeRow | LeaseRow, string> => db.table("syncState");
export const recordsTable = (db: LocalDb): Table<RecordRow, string> => db.table("syncRecords");
export const opsTable = (db: LocalDb): Table<OpRow, string> => db.table("syncOps");
export const idsTable = (db: LocalDb): Table<IdRow, string> => db.table("syncIds");
export const recoveryTable = (db: LocalDb): Table<RecoveryRow, string> => db.table("syncRecovery");

export const readLink = async (db: LocalDb): Promise<LinkRow | undefined> => (await stateTable(db).get("link")) as LinkRow | undefined;
export const scopeKey = (scopeId: string) => `scope:${scopeId}`;
export const readScopes = async (db: LocalDb): Promise<ScopeRow[]> =>
  (await stateTable(db).where(":id").startsWith("scope:").toArray()) as ScopeRow[];
