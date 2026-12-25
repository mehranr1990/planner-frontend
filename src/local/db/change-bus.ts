/*
 * Cross-tab change notification. writeAtomic announces every committed write here (table names only, never
 * record content: journal and private data must not travel further than IndexedDB). Other tabs of the same
 * profile database get it through BroadcastChannel; the same tab gets it through a plain listener set.
 * Subscribers refresh query caches; nothing here reads or writes data.
 */

export interface LocalChange {
  /** Dexie database name (one per profile), so a tab never reacts to another profile's writes. */
  db: string;
  tables: string[];
  /** Random per-tab id; lets a subscriber tell its own announcements from other tabs'. */
  origin: string;
}

const CHANNEL = "planexa-local-change";
const ORIGIN = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());
const listeners = new Set<(change: LocalChange) => void>();
let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
    channel?.addEventListener("message", (event: MessageEvent<LocalChange>) => {
      const data = event.data;
      if (data && typeof data.db === "string" && Array.isArray(data.tables)) deliver(data);
    });
  } catch {
    channel = null;
  }
  return channel;
}

function deliver(change: LocalChange): void {
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch {
      // a subscriber must never break a write
    }
  }
}

/** Called by writeAtomic after the commit. Never throws. */
export function announceLocalChange(db: string, tables: string[]): void {
  const change: LocalChange = { db, tables, origin: ORIGIN };
  deliver(change);
  try {
    getChannel()?.postMessage(change);
  } catch {
    // best effort: the data is committed either way
  }
}

/** Calls `cb` for committed writes to `db` (this tab's and other tabs'). Returns the unsubscribe function. */
export function subscribeLocalChanges(db: string, cb: (change: LocalChange) => void): () => void {
  getChannel();
  const listener = (change: LocalChange) => {
    if (change.db === db) cb(change);
  };
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const LOCAL_CHANGE_ORIGIN = ORIGIN;
