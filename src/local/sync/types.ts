import type { LocalDb, OutboxRecord } from "../db";

/*
 * The adapter contract of the sync engine. ONE adapter per server entity type. The engine owns everything else:
 * cursors, records, request bytes, retries, leases, merge, conflicts, recovery.
 *
 * Rules for adapter authors:
 * - `tables` must list every Dexie table any method touches: the engine opens ONE transaction with all of them.
 *   Inside a method use Dexie only (no fetch, no crypto.subtle, no timers).
 * - `write` / `remove` write tables directly. NEVER emit outbox rows there.
 * - `write` merges: fields the server does not carry stay as they are in the local row.
 * - `Fields` hold only what both sides carry, as JSON values with a stable shape (null, never undefined), so that
 *   `toFields(server)` and `read(local)` of the same record are equal.
 */

export type Fields = Record<string, unknown>;

export interface Ref {
  type: string;
  localId: string;
}

export interface LocalRecord<F extends Fields = Fields> {
  /** null = deleted on this device (tombstone or an equivalent mark). */
  fields: F | null;
  /** Local id of the individual Project this record lives in; absent = the personal scope. */
  projectLocalId?: string | null;
  /**
   * The change cannot be sent by sync (e.g. deleting a Project needs the password online). While set, the record is
   * left completely alone: nothing is applied to it, nothing is sent, and it is listed in `status()`.
   */
  waiting?: string;
  /** Records that must exist on the server before a command for this one can be built. */
  requires?: Ref[];
}

export interface Command {
  operation: string;
  /** Defaults to the record's server id; null = send none (server picks, e.g. OCCURRENCE_*). */
  resourceId?: string | null;
  parentId?: string;
  localDate?: string;
  clientEntryId?: string;
  /** Defaults to the record's server revision. */
  baseRevision?: number;
  body: unknown;
  /** An account-level command: sent to the personal feed even for a "project" record. */
  account?: boolean;
  /** Closes the door behind it (archive): built only once nothing else is left to send. */
  afterChildren?: boolean;
}

export interface AdapterCtx {
  db: LocalDb;
  /** Stable server id (UUID) of a local record; allocates and stores one when the local id is not a UUID. */
  serverId(type: string, localId: string): Promise<string>;
  /** Local id of a server record; the server id itself when no mapping exists. */
  localId(type: string, serverId: string): Promise<string>;
  /** Server revision last seen for a record (0 = not on the server yet). */
  rev(type: string, localId: string): Promise<number>;
  now(): number;
  /** Set by `prepare` of one pass: files it moved (worth another pass), and a "wait this many seconds" answer. */
  moved?: number;
  throttled?: number;
  /** Files whose transfer failed in this cycle: a further pass leaves them alone. */
  failed?: Set<string>;
}

export interface CommandInput<F extends Fields = Fields> {
  localId: string;
  id: string;
  /** What the server should hold after merging (null = deleted). */
  desired: F | null;
  /** What the server holds now (null = no live record). */
  server: F | null;
  serverData: unknown;
  rev: number;
  /** The server has a tombstone / deleted row for this id. */
  serverDeleted: boolean;
}

export interface EntityAdapter<F extends Fields = Fields> {
  /** Server entity type, e.g. "GOAL". */
  type: string;
  /** Raise when the adapter starts carrying more fields or records: its records are then planned again. */
  version?: number;
  /** Never sends anything: its records are what stays on this device. */
  deviceOnly?: boolean;
  /**
   * A generated row the person never touched (e.g. a materialised occurrence): on first contact it takes the server
   * state instead of raising a conflict.
   */
  pristine?(ctx: AdapterCtx, localId: string): Promise<boolean>;
  /** The server row at this revision was never edited: on first contact this device's values win without asking. */
  untouched?(rev: number): boolean;
  /**
   * The server row is exactly the copy the server makes by itself (an occurrence task nobody has changed). A deletion
   * made here before the row was ever synced is then sent: this device's own request is what created it there.
   */
  untouchedCopy?(ctx: AdapterCtx, data: unknown): Promise<boolean>;
  /** A server state that is a deletion by another name (a cancelled reminder): treated exactly like one. */
  gone?(data: unknown): boolean;
  /** Two local rows turned out to be one server record (natural key): move references to `into`, drop `from`. */
  merge?(ctx: AdapterCtx, from: string, into: string): Promise<void>;
  /** Upload order: parents before children. */
  order: number;
  /** "project" = lives in an individual Project's feed. */
  space: "personal" | "project";
  tables: readonly string[];
  /** Fields where a change on both sides needs the person's decision (also every `text` field). */
  important: readonly (keyof F & string)[];
  /** Long text: a two-sided change keeps both versions. */
  text: readonly (keyof F & string)[];
  /** Outbox entityType -> local ids of this adapter's records that the row changes. */
  outbox: Readonly<Record<string, (op: OutboxRecord, db: LocalDb) => Promise<string[]> | string[]>>;
  /**
   * Network work `command` depends on (it runs inside a transaction), e.g. a policy version or file bytes. Called once
   * per cycle, after the pull and before building. Await `assertAccount()` immediately before every request that
   * carries user data: cookies are shared by tabs. `fresh` asks the server anew: for a request it would accept under
   * any account (a new personal file).
   */
  prepare?(ctx: AdapterCtx, assertAccount: (fresh?: boolean) => Promise<void>): Promise<void>;
  /** Every live local record (first upload is built from this, never from old outbox rows). */
  listLocal(ctx: AdapterCtx): Promise<string[]>;
  /** null = no such record and no trace of a deletion. */
  read(ctx: AdapterCtx, localId: string): Promise<LocalRecord<F> | null>;
  /**
   * Preview only: an item that travels partly in a record of another type is counted once, as itself. `id` names that
   * record; `fold` merges the two in the cloud's items and returns, per item key, the record it now takes its data from.
   */
  previewCopy?: { type: string; id(localId: string): string; fold(cloud: Map<string, unknown>): Map<string, string> };
  /** Local id for a server record seen for the first time (default: the id mapping, else the server id). */
  localIdOf?(ctx: AdapterCtx, serverId: string, data: unknown): Promise<string | null> | string | null;
  toFields(ctx: AdapterCtx, data: unknown): Promise<F> | F;
  /** The NEXT single command that moves the server towards `desired`; null when nothing more can or must be sent. */
  command(ctx: AdapterCtx, input: CommandInput<F>): Promise<Command | null> | Command | null;
  /** Creates or updates the local record. false = cannot yet (a parent is missing); the engine retries later. */
  write(ctx: AdapterCtx, input: { localId: string; fields: F; data: unknown; scopeId: string }): Promise<boolean | void>;
  /** The server deleted it (or it left the feed): remove locally, leaving the usual tombstone. */
  /** `removed` = it only left the feed (hidden or moved): drop the copy without recording a deletion. */
  remove(ctx: AdapterCtx, localId: string, removed?: boolean): Promise<void>;
}

/** Project-scoped purge and read-only handling; provided by the adapter set that owns Projects. */
export interface ProjectScopeAdapter {
  tables: readonly string[];
  /** Server project id -> local project id. */
  entityType: string;
  /** Removes every local row and downloaded file of the Project; returns them so unsent edits can be preserved. */
  /** `clean` holds "TYPE|localId" of records provably on the server. `unsent` = what only this device has. */
  purge(ctx: AdapterCtx, projectLocalId: string, clean: ReadonlySet<string>): Promise<{ removed: Record<string, unknown[]>; unsent: Record<string, unknown[]> }>;
  /** The server allows no writes (shared / suspended): make the local copy read-only, keeping it. */
  hold(ctx: AdapterCtx, projectLocalId: string): Promise<void>;
  /** Writes are allowed again: undo `hold`. */
  release(ctx: AdapterCtx, projectLocalId: string): Promise<void>;
  /** Extra tables `softDelete` needs (looked up in the open database). */
  dbTables?(db: LocalDb): string[];
  /** The Project was deleted on the server: the ordinary recoverable delete, without outbox rows. */
  softDelete(ctx: AdapterCtx, projectLocalId: string): Promise<void>;
}

/** Adapters have different field shapes; the engine only treats them as JSON. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAdapter = EntityAdapter<any>;

export interface SyncRegistry {
  adapters: readonly AnyAdapter[];
  projects?: ProjectScopeAdapter;
}

// ── stored rows ────────────────────────────────────────────────────────────────────────────────────────────────

export interface ServerItem {
  entity: string;
  id: string;
  revision: number;
  deleted: boolean;
  data: unknown;
  removed?: boolean;
}

export type LinkStatus = "linking" | "linked" | "paused" | "off";

export interface LinkRow {
  key: "link";
  accountId: string;
  status: LinkStatus;
  pausedReason?: "auth" | "upgrade" | "account" | "user";
  /** Outbox seq at consent: older rows were written while Sync was off and are never replayed. */
  watermark: number;
  consent: { textVersion: string; at: number };
  /** "TYPE@version" entries that already have their local records planned (a new adapter is planned on first run). */
  catalog: string[];
}

export interface ScopeRow {
  key: string; // scope:<scopeId or "">
  scopeId: string;
  projectId?: string;
  cursor?: string;
  epoch?: string;
  /** Bootstrap generation for mark-and-sweep. */
  gen: number;
  sweeping: boolean;
  status: string;
  /** A deleted Project: until when its deletion can be taken back, as the server last said. Absent = it can not. */
  recoverableUntil?: string;
  mode: "READ_WRITE" | "READ_ONLY";
  /** This account has had write access to the Project here: it is the person's own, not one shared with them. */
  own?: boolean;
  lastPulledAt?: string;
}

export interface LeaseRow {
  key: "lease";
  owner: string;
  until: number;
}

export interface RecordRow {
  key: string; // type|serverId
  localKey: string; // type|localId
  type: string;
  id: string;
  localId: string;
  scope: string;
  /** Server revision of `base` (never the local rev). */
  rev: number;
  /** Last server state the local row agreed with. */
  base: Fields | null;
  baseData: unknown;
  /** The server holds a deleted record. */
  deleted: boolean;
  /** A newer server state not yet written locally (local edits are pending). */
  shadow?: { rev: number; deleted: boolean; data: unknown; removed?: boolean };
  gen: number;
  /** Part of an upload plan: compare local with server even without an outbox row. */
  planned: 0 | 1;
  waiting?: string;
  /** The person was told why it waits and chose to leave it here: still named, no longer asked about. */
  acknowledged?: boolean;
  /** The person chose "keep only on this device": never sent until they share it again. */
  keptLocal?: boolean;
  /** Kept only because this record (its parent) is: shared again together with it. */
  keptWith?: string;
  /** Local and cloud still differ and no command can express it: never reported as synced. */
  differs?: boolean;
  /** A bootstrap did not deliver this ledger record, which the server never deletes. */
  undelivered?: boolean;
  /** Cloud data outside the fields is still to be written here (an edit was pending when it arrived). */
  unwritten?: boolean;
  /** Waiting for a person's decision. */
  blocked?: "conflict" | "refused";
  lastCommand?: string;
  conflicts?: number;
}

export interface OpRow {
  opId: string;
  recordKey: string;
  type: string;
  scope: string;
  createdSeq: number;
  /** The exact JSON of this operation, fixed before the first send and resent unchanged. */
  bytes: string;
  signature: string;
  /** Local fields when the command was built (3-way base for the acknowledgement). */
  snapshot: Fields | null;
  state: "pending" | "held" | "rejected";
  attempts: number;
  error?: string;
}

export interface IdRow {
  key: string; // type|localId
  server: string; // type|serverId
}

export interface RecoveryRow {
  id: string;
  recordKey: string;
  kind: "conflict" | "deleted-elsewhere" | "delete-kept-remote" | "access-revoked" | "refused";
  type: string;
  localId: string;
  at: number;
  local: unknown;
  remote: unknown;
  base: unknown;
  code?: string;
  /** Deletion copies: the server's own data of the item, and what hung on it (read by "Recover as new"). */
  data?: unknown;
  children?: KeptChild[];
  /** The new record the person made from this copy. The link to the original exists on this device only. */
  recoveredAs?: { type: string; localId: string; at: number; dropped: string[] };
}

export interface KeptChild {
  type: string;
  localId: string;
  fields: Fields;
}
