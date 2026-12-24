import Dexie from "dexie";
import { classifyStorageError } from "./errors";
import { dbNameFor } from "./names";
import { applyMigrations } from "./schema";
import type { LocalDb, ProfileId } from "./types";

export type ClosedReason = "versionchange" | "close";

interface ConnState {
  opened: boolean;
  closed: boolean;
  intentional: boolean;
  sawVersionChange: boolean;
  notifyScheduled: boolean;
}
interface Entry {
  db: LocalDb;
  state: ConnState;
  promise: Promise<LocalDb>;
}

const cache = new Map<ProfileId, Entry>();
const states = new WeakMap<Dexie, ConnState>();
const listeners = new Map<ProfileId, Set<(reason: ClosedReason) => void>>();

function fire(profile: ProfileId, reason: ClosedReason): void {
  for (const cb of [...(listeners.get(profile) ?? [])]) {
    try {
      cb(reason);
    } catch {
      // a listener must never break connection handling
    }
  }
}

function build(profile: ProfileId): Entry {
  const db = new Dexie(dbNameFor(profile)) as LocalDb;
  applyMigrations(db);
  const state: ConnState = {
    opened: false,
    closed: false,
    intentional: false,
    sawVersionChange: false,
    notifyScheduled: false,
  };
  states.set(db, state);

  const onGone = () => {
    state.closed = true;
    if (cache.get(profile)?.db === db) cache.delete(profile);
    if (state.intentional || state.notifyScheduled) return;
    state.notifyScheduled = true;
    // Dexie's default versionchange handler closes first, so "close" fires before our versionchange
    // listener runs; settle the reason one microtask later.
    queueMicrotask(() => fire(profile, state.sawVersionChange ? "versionchange" : "close"));
  };
  db.on("versionchange", () => {
    state.sawVersionChange = true;
    // Dexie already closes the connection; keep it closed (no silent auto re-open on a stale schema).
    db.close({ disableAutoOpen: true });
    onGone();
  });
  db.on("close", onGone);

  const promise = db.open().then(
    () => {
      state.opened = true;
      return db;
    },
    (e: unknown) => {
      state.closed = true;
      if (cache.get(profile)?.db === db) cache.delete(profile);
      throw classifyStorageError(e);
    },
  );
  return { db, state, promise };
}

export function openLocalDb(profile: ProfileId): Promise<LocalDb> {
  const cached = cache.get(profile);
  if (cached) {
    const stale = cached.state.closed || (cached.state.opened && !cached.db.isOpen());
    if (!stale) return cached.promise;
    cache.delete(profile);
  }
  const entry = build(profile);
  cache.set(profile, entry);
  return entry.promise;
}

export function closeLocalDb(profile: ProfileId): void {
  const entry = cache.get(profile);
  if (!entry) return;
  cache.delete(profile);
  entry.state.intentional = true;
  entry.state.closed = true;
  entry.db.close();
}

/** True when this connection was closed (versionchange, close(), or never opened). */
export function isConnectionClosed(db: Dexie): boolean {
  const s = states.get(db);
  return !!s?.closed || !db.isOpen();
}

export function onDbClosed(profile: ProfileId, cb: (reason: ClosedReason) => void): () => void {
  let set = listeners.get(profile);
  if (!set) listeners.set(profile, (set = new Set()));
  const mine = set;
  mine.add(cb);
  return () => {
    mine.delete(cb);
  };
}
