import { RepositoryError } from "@/data/repositories";
import { listProfiles, profileIdForAccount, type LocalDb } from "../../db";
import { writeFocus } from "./write";
import { FOCUS_PENDING_KEY, FOCUS_STORAGE_KEY, parseFocusSession, parsePendingEntries, type PendingFocusEntry } from "@/features/focus/focus-store";
import type { FocusSession } from "@/features/focus/domain/timer";
import { focusMetaTable, focusPendingTable, focusSessionTable, timeEntryTable } from "./rows";
import { claimAdoption, completeAdoption, readAdoption, recordDiscard, seedAdoption, type AdoptionRecord } from "./adoption-registry";

/*
 * Browser-storage Focus data written by the online tree, as the local tree meets it (P15).
 *
 * - OWNERLESS data: the BARE keys (`mp-focus-session`, `mp-focus-pending-entries`) and the SCOPED keys
 *   (`mp-focus-*:<userId>`) of a user id that has no profile on this device. It is never attributed to whichever
 *   profile opens. An explicit Adopt copies it into ONE profile; the destination is recorded in the DEVICE-level
 *   registry (adoption-registry.ts) first, so the same batch can never be copied into a second profile. A crash
 *   between claim and copy is finished by the same profile's retry (copy is idempotent by opId, the claim row is
 *   compare-and-set). Imported cycles stay pending (opId preserved, never sent). Discard is explicit, confirmed and
 *   recorded. Nothing here deletes or imports anything on its own.
 * - SCOPED keys of THIS account (`mp-focus-*:<userId>` whose profile is the open one): an explicit, idempotent import
 *   that keeps the source until the import is verified (and removes it only on request).
 * The server mirror key (`mp-focus-server`) is never read: it names server sessions of one account.
 * The old shared marker `mp-focus-legacy-state` is only read to seed the registry (see seedFromOldMarker).
 */

export const LEGACY_STATE_KEY = "mp-focus-legacy-state";
/** Typed by the person to re-adopt a batch the old marker called adopted without saying where. */
export const CONFIRM_READOPT_TEXT = "ADOPT";

export type BatchState =
  /** Not adopted anywhere: can be adopted by this profile (or discarded). */
  | "unassigned"
  /** This profile claimed it and the copy did not finish: Adopt finishes the same adoption. */
  | "resume"
  | "adopted-here"
  /** Read-only: another profile on this device already holds this batch. */
  | "adopted-elsewhere"
  /** The old marker said adopted, the destination is unknown: Adopt needs the confirmation text. */
  | "adopted-unknown"
  | "discarded";

/** Where scoped keys of an account belong. */
export type ScopedTarget = "this-profile" | "other-profile" | "none";

export interface FocusBatch {
  id: string;
  kind: "bare" | "scoped";
  userId?: string;
  target?: ScopedTarget;
  state: BatchState;
  /** The profile that holds the batch (adopted-here / adopted-elsewhere / resume). */
  by?: string;
  session: FocusSession | null;
  pending: readonly PendingFocusEntry[];
  /** A key holds text that could not be read: kept untouched (Adopt refuses it, Discard still can). */
  unreadable: boolean;
  /** Discarded, but the keys are still there (a crash before they were removed): Discard finishes it. */
  leftover: boolean;
}

const defaultStorage = (): Storage => window.localStorage;
const isEmptyList = (raw: string | null) => raw === null || raw.trim() === "[]";

/** 64 bits from two independent string hashes plus the length: the identity of a batch's exact content. */
function fingerprint(...parts: (string | null)[]): string {
  const text = parts.map((part) => part ?? "<none>").join("|");
  let djb = 5381;
  let fnv = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    djb = ((djb << 5) + djb + code) | 0;
    fnv = Math.imul(fnv ^ code, 0x01000193);
  }
  return `${text.length}.${(djb >>> 0).toString(16)}${(fnv >>> 0).toString(16)}`;
}

/** The fingerprint the old shared marker used (only to recognise the batch it described). */
function oldFingerprint(...parts: (string | null)[]): string {
  let hash = 5381;
  const text = parts.map((part) => part ?? "<none>").join("|");
  for (let index = 0; index < text.length; index += 1) hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

interface Source {
  sessionKey: string;
  pendingKey: string;
  rawSession: string | null;
  rawPending: string | null;
  session: FocusSession | null;
  pending: readonly PendingFocusEntry[];
  unreadable: boolean;
  present: boolean;
}

function readSource(storage: Storage, userId?: string): Source {
  const suffix = userId === undefined ? "" : `:${userId}`;
  const sessionKey = `${FOCUS_STORAGE_KEY}${suffix}`;
  const pendingKey = `${FOCUS_PENDING_KEY}${suffix}`;
  const rawSession = storage.getItem(sessionKey);
  const rawPending = storage.getItem(pendingKey);
  const session = parseFocusSession(rawSession);
  const pending = parsePendingEntries(rawPending);
  const unreadable = (rawSession !== null && session === null) || (!isEmptyList(rawPending) && pending.length === 0);
  return { sessionKey, pendingKey, rawSession, rawPending, session, pending, unreadable, present: rawSession !== null || !isEmptyList(rawPending) };
}

const batchId = (source: Source, userId?: string) => `${userId === undefined ? "bare" : `scoped:${userId}`}:${fingerprint(source.rawSession, source.rawPending)}`;

function scopedUserIds(storage: Storage): string[] {
  const ids = new Set<string>();
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key) continue;
    for (const base of [FOCUS_STORAGE_KEY, FOCUS_PENDING_KEY]) if (key.startsWith(`${base}:`) && key.length > base.length + 1) ids.add(key.slice(base.length + 1));
  }
  return [...ids].sort();
}

interface OldMarker {
  status: "adopted" | "discarded";
  fingerprint: string;
  profile?: string;
}

function readOldMarker(storage: Storage): OldMarker | null {
  try {
    const raw = storage.getItem(LEGACY_STATE_KEY);
    const value = raw ? (JSON.parse(raw) as Partial<OldMarker>) : null;
    return value && (value.status === "adopted" || value.status === "discarded") && typeof value.fingerprint === "string" ? (value as OldMarker) : null;
  } catch {
    return null;
  }
}

/**
 * The shared marker told "adopted" or "discarded" for the bare keys with no destination in a device-level place.
 * It becomes a registry record once (create-only, never overwrites): adopted with a known profile stays that
 * profile's; adopted without one is "adopted-unknown" (offered again only with explicit confirmation text).
 */
async function seedFromOldMarker(source: Source, id: string, storage: Storage, now: number): Promise<AdoptionRecord | null> {
  const marker = readOldMarker(storage);
  if (!marker || marker.fingerprint !== oldFingerprint(source.rawSession, source.rawPending)) return null;
  const status = marker.status === "discarded" ? "discarded" : marker.profile ? "adopted" : "adopted-unknown";
  return seedAdoption({ batchId: id, status, ...(status === "adopted" && marker.profile ? { profile: marker.profile } : {}), at: now });
}

function stateOf(record: AdoptionRecord | null, me: string, live: ReadonlySet<string>): { state: BatchState; by?: string } {
  if (!record) return { state: "unassigned" };
  if (record.status === "discarded") return { state: "discarded" };
  if (record.status === "adopted-unknown") return { state: "adopted-unknown" };
  const by = record.profile;
  if (by === me) return { state: record.status === "claimed" ? "resume" : "adopted-here", by };
  // A claim of a profile that no longer exists and never completed is free again.
  if (record.status === "claimed" && by && !live.has(by)) return { state: "unassigned" };
  return { state: "adopted-elsewhere", ...(by ? { by } : {}) };
}

/**
 * Looks (and seeds the registry from the old marker). Lists the bare batch and every scoped batch, each with what
 * would be imported (counts) and its state for `profileId`. `db` (the open profile) lets a verified scoped import
 * show as done.
 */
export async function scanFocusSources(profileId: string, db: LocalDb | null = null, storage: Storage = defaultStorage(), now: () => number = () => Date.now()): Promise<FocusBatch[]> {
  const live = new Set((await listProfiles()).map((profile) => profile.id));
  const batches: FocusBatch[] = [];
  const bare = readSource(storage);
  if (bare.present) {
    const id = batchId(bare);
    const record = (await readAdoption(id)) ?? (await seedFromOldMarker(bare, id, storage, now()));
    const { state, by } = stateOf(record, profileId, live);
    batches.push({ id, kind: "bare", state, ...(by ? { by } : {}), session: bare.session, pending: bare.pending, unreadable: bare.unreadable, leftover: state === "discarded" });
  }
  for (const userId of scopedUserIds(storage)) {
    const source = readSource(storage, userId);
    if (!source.present) continue;
    const owner = await profileIdForAccount(userId);
    const target: ScopedTarget = owner === profileId ? "this-profile" : live.has(owner) ? "other-profile" : "none";
    const id = batchId(source, userId);
    const found = stateOf(await readAdoption(id), profileId, live);
    const by = found.by;
    let state = found.state;
    if (target === "this-profile" && db) {
      const marker = (await focusMetaTable(db).get(importKey(userId)))?.value as ImportMarker | undefined;
      if (marker?.status === "verified") state = "adopted-here";
    }
    batches.push({ id, kind: "scoped", userId, target, state, ...(by ? { by } : {}), session: source.session, pending: source.pending, unreadable: source.unreadable, leftover: state === "discarded" });
  }
  return batches;
}

export type AdoptStatus = "adopted" | "resumed" | "already-adopted" | "taken" | "discarded" | "needs-confirmation";

export interface AdoptResult {
  status: AdoptStatus;
  /** Pending cycles newly copied into the profile. */
  adopted: number;
  /** Cycles already in the profile (queued or recorded): left as they are. */
  alreadyKnown: number;
  sessionAdopted: boolean;
  /** The profile holding the batch when `taken`. */
  by?: string;
}

const refused = (status: AdoptStatus, by?: string): AdoptResult => ({ status, adopted: 0, alreadyKnown: 0, sessionAdopted: false, ...(by ? { by } : {}) });

/** Cycles of `entries` the profile does not hold yet (neither queued nor recorded). */
async function unknownEntries(db: LocalDb, entries: readonly PendingFocusEntry[]) {
  const fresh: PendingFocusEntry[] = [];
  for (const entry of entries) {
    const known = (await focusPendingTable(db).get(entry.opId)) || (await timeEntryTable(db).where("opId").equals(entry.opId).first());
    if (!known) fresh.push(entry);
  }
  return fresh;
}

export interface AdoptOptions {
  clock?: () => number;
  storage?: Storage;
  /** `CONFIRM_READOPT_TEXT`, typed by the person, to adopt a batch the old marker called adopted with no destination. */
  confirmText?: string;
  /** Scoped batches only: the account id whose keys are adopted (it must have no profile on this device). */
  userId?: string;
}

/**
 * Explicit Adopt of an OWNERLESS batch into `profileId` (the open profile `db`):
 *   1. claim it in the device registry (compare-and-set, one transaction): one profile wins;
 *   2. copy into the profile DB in one transaction (cycles by opId, kept pending; the session only when there is none);
 *   3. mark the registry row adopted.
 * A crash after 1 (or 2) is finished by calling this again from the same profile. The localStorage keys stay.
 * An active session that differs from the batch's is never replaced: Adopt then refuses ("conflict") before claiming.
 */
export async function adoptFocusBatch(db: LocalDb, profileId: string, options: AdoptOptions = {}): Promise<AdoptResult> {
  const clock = options.clock ?? (() => Date.now());
  const storage = options.storage ?? defaultStorage();
  const userId = options.userId;
  if (userId !== undefined && (await profileIdForAccount(userId)) === profileId) throw new RepositoryError("invalid", "These keys belong to this account: use the import instead");
  const live = new Set((await listProfiles()).map((profile) => profile.id));
  if (userId !== undefined && live.has(await profileIdForAccount(userId))) throw new RepositoryError("invalid", "This account has its own profile on this device");
  const source = readSource(storage, userId);
  if (!source.present) throw new RepositoryError("not-found", "No earlier Focus data to adopt");
  if (source.unreadable) throw new RepositoryError("invalid", "The earlier Focus data cannot be read; it was kept untouched");
  const id = batchId(source, userId);
  if (userId === undefined) await seedFromOldMarker(source, id, storage, clock());
  const existing = await readAdoption(id);
  const fresh = !existing || existing.profile !== profileId;
  if (fresh && source.session) {
    const active = await focusSessionTable(db).get("active");
    if (active && JSON.stringify(active.session) !== JSON.stringify(source.session)) throw new RepositoryError("conflict", "Finish or clear the current Focus session first");
  }
  const claim = await claimAdoption(id, profileId, { now: clock(), liveProfiles: live, confirmedUnknown: options.confirmText === CONFIRM_READOPT_TEXT });
  if (claim.kind === "taken") return refused("taken", claim.record.profile);
  if (claim.kind === "discarded") return refused("discarded");
  if (claim.kind === "needs-confirmation") return refused("needs-confirmation");
  if (claim.kind === "already-adopted") return refused("already-adopted", profileId);
  const now = clock();
  const outcome = await writeFocus(db, [focusSessionTable(db), focusPendingTable(db), timeEntryTable(db), focusMetaTable(db)], async () => {
    const missing = await unknownEntries(db, source.pending);
    let sessionAdopted = false;
    if (source.session) {
      const active = await focusSessionTable(db).get("active");
      if (active && JSON.stringify(active.session) !== JSON.stringify(source.session)) throw new RepositoryError("conflict", "Finish or clear the current Focus session first");
      if (!active) {
        await focusSessionTable(db).put({ key: "active", session: source.session, updatedAt: now });
        sessionAdopted = true;
      }
    }
    if (missing.length) await focusPendingTable(db).bulkPut(missing);
    await focusMetaTable(db).put({ key: `legacy-adopted:${id}`, value: { opIds: source.pending.map((entry) => entry.opId), sessionAdopted }, updatedAt: now });
    return { adopted: missing.length, alreadyKnown: source.pending.length - missing.length, sessionAdopted };
  });
  if (!(await completeAdoption(id, profileId, clock()))) throw new RepositoryError("conflict", "The adoption record changed; nothing more was written");
  return { status: claim.kind === "resume" ? "resumed" : "adopted", ...outcome };
}

/**
 * Explicit Discard of an ownerless batch. Needs `confirmed: true` (the UI asks first). The decision is recorded in the
 * registry first, then the keys are removed; repeating it after a crash only removes what is left. Refused ("conflict")
 * for a batch a profile claimed or adopted.
 */
export async function discardFocusBatch(options: { confirmed: boolean; userId?: string; at?: number; storage?: Storage }): Promise<void> {
  if (options.confirmed !== true) throw new RepositoryError("invalid", "Discarding earlier Focus data needs confirmation");
  const storage = options.storage ?? defaultStorage();
  const source = readSource(storage, options.userId);
  if (!source.present) return;
  const id = batchId(source, options.userId);
  if (options.userId === undefined) await seedFromOldMarker(source, id, storage, options.at ?? Date.now());
  if (!(await recordDiscard(id, options.at ?? Date.now()))) throw new RepositoryError("conflict", "A profile on this device already holds this data");
  storage.removeItem(source.sessionKey);
  storage.removeItem(source.pendingKey);
}

/* ----- scoped keys (P13) -> the profile of that account ----- */

export interface ScopedImportResult {
  status: "imported" | "already-imported" | "nothing-to-import" | "unreadable" | "taken" | "discarded";
  entries: number;
  alreadyKnown: number;
  sessionImported: boolean;
  /** The profile already had another session: the source session was not copied (the source key is kept). */
  sessionKept: boolean;
  verified: boolean;
}

interface ImportMarker {
  status: "written" | "verified";
  opIds: string[];
  sessionImported: boolean;
}

const importKey = (userId: string) => `import:${userId}`;
const noImport = (status: ScopedImportResult["status"], verified = false): ScopedImportResult => ({ status, entries: 0, alreadyKnown: 0, sessionImported: false, sessionKept: false, verified });

/**
 * Explicit, idempotent one-time import of `mp-focus-*:<userId>` into the profile of that account. Copies in one
 * transaction (cycles by opId), reads the profile back, and only then writes the verified marker. The source keys
 * are kept; `removeScopedFocusSource` deletes them on request, and only after verification. The batch is also claimed
 * in the device registry for this profile, so it is never offered to (or adopted by) another profile.
 */
export async function importScopedFocus(db: LocalDb, userId: string, clock: () => number = () => Date.now(), storage: Storage = defaultStorage()): Promise<ScopedImportResult> {
  if (!userId) throw new RepositoryError("invalid", "An account id is needed to import its Focus data");
  const profileId = await profileIdForAccount(userId);
  const existing = await focusMetaTable(db).get(importKey(userId));
  if ((existing?.value as ImportMarker | undefined)?.status === "verified") return noImport("already-imported", true);
  const source = readSource(storage, userId);
  const { session, pending } = source;
  if (source.unreadable) return noImport("unreadable");
  if (!source.present) return noImport("nothing-to-import");
  const id = batchId(source, userId);
  const claim = await claimAdoption(id, profileId, { now: clock(), liveProfiles: new Set((await listProfiles()).map((profile) => profile.id)) });
  if (claim.kind === "taken") return noImport("taken");
  if (claim.kind === "discarded") return noImport("discarded");
  const now = clock();
  const outcome = await writeFocus(db, [focusSessionTable(db), focusPendingTable(db), timeEntryTable(db), focusMetaTable(db)], async () => {
    const fresh = await unknownEntries(db, pending);
    let sessionImported = false;
    let sessionKept = false;
    if (session) {
      const active = await focusSessionTable(db).get("active");
      if (active) sessionKept = JSON.stringify(active.session) !== JSON.stringify(session);
      else {
        await focusSessionTable(db).put({ key: "active", session, updatedAt: now });
        sessionImported = true;
      }
    }
    if (fresh.length) await focusPendingTable(db).bulkPut(fresh);
    await focusMetaTable(db).put({ key: importKey(userId), value: { status: "written", opIds: pending.map((entry) => entry.opId), sessionImported } satisfies ImportMarker, updatedAt: now });
    return { entries: fresh.length, alreadyKnown: pending.length - fresh.length, sessionImported, sessionKept };
  });
  // Verification: every source cycle is now queued or recorded in the profile, and the session is there or deliberately kept.
  const missing = (await unknownEntries(db, pending)).length;
  const sessionThere = !session || outcome.sessionKept || (await focusSessionTable(db).get("active")) !== undefined;
  const verified = missing === 0 && sessionThere;
  if (verified) {
    await focusMetaTable(db).put({ key: importKey(userId), value: { status: "verified", opIds: pending.map((entry) => entry.opId), sessionImported: outcome.sessionImported } satisfies ImportMarker, updatedAt: clock() });
    await completeAdoption(id, profileId, clock());
  }
  return { status: "imported", ...outcome, verified };
}

/** Deletes the scoped source keys of `userId`; refuses until their import was verified. */
export async function removeScopedFocusSource(db: LocalDb, userId: string, storage: Storage = defaultStorage()): Promise<void> {
  const marker = (await focusMetaTable(db).get(importKey(userId)))?.value as ImportMarker | undefined;
  if (marker?.status !== "verified") throw new RepositoryError("invalid", "The Focus data of this account was not imported and verified yet");
  storage.removeItem(`${FOCUS_STORAGE_KEY}:${userId}`);
  storage.removeItem(`${FOCUS_PENDING_KEY}:${userId}`);
}
