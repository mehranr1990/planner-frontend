import type Dexie from "dexie";
import type { Table } from "dexie";

export type ProfileId = string;
export type ProfileMode = "no-account" | "account-sync-off" | "account-sync-on";
export interface ProfileRecord {
  id: ProfileId;
  mode: ProfileMode;
  accountRef?: string;
  createdAt: number;
  lastOpenedAt: number;
}

export type OutboxStatus = "pending" | "sending" | "failed";
export type OutboxOpKind = "create" | "update" | "delete";

export interface OutboxOp {
  opId?: string;
  entityType: string;
  entityId: string;
  op: OutboxOpKind;
  baseRev?: number;
  payload: unknown;
}

export interface OutboxRecord {
  seq?: number;
  opId: string;
  entityType: string;
  entityId: string;
  op: OutboxOpKind;
  baseRev?: number;
  payload: unknown;
  status: OutboxStatus;
  createdAt: number;
  attempts: number;
}

export interface MetaRecord {
  key: string;
  value: unknown;
}
export interface DraftRecord {
  key: string;
  value: unknown;
  updatedAt: number;
}
/** Minimal shape; the repo layer may add fields. NB: IndexedDB cannot index booleans, store `done` as 0/1 to query it. */
export interface TaskRecord {
  id: string;
  rev: number;
  updatedAt: number;
  date?: string;
  done?: number | boolean;
  [field: string]: unknown;
}
export interface TombstoneRecord {
  id: string;
  entityType?: string;
  rev?: number;
  updatedAt: number;
}
export interface SchemaLogRecord {
  id?: number;
  version: number;
  at: number;
}

export interface LocalDb extends Dexie {
  meta: Table<MetaRecord, string>;
  outbox: Table<OutboxRecord, number>;
  drafts: Table<DraftRecord, string>;
  tasks: Table<TaskRecord, string>;
  tombstones: Table<TombstoneRecord, string>;
  /** v2+: one row per upgrade that ran (proves migrations). */
  schemaLog: Table<SchemaLogRecord, number>;
}

export type StorageErrorKind =
  | "quota"
  | "blocked-version"
  | "version-downgrade"
  | "closed"
  | "unavailable"
  | "aborted"
  | "unknown";

export interface StorageStatus {
  persisted: boolean | null;
  usage: number | null;
  quota: number | null;
  ratio: number | null;
  level: "ok" | "warn" | "critical" | "unknown";
}
