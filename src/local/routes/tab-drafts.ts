// Per-tab drafts (P13 acceptance round): two tabs editing the same form must never overwrite each other, and a
// closed tab's draft must stay recoverable. Each tab owns a draft key `<base>:<tabId>`; the tab id lives in
// sessionStorage (survives reload and the Update reload), and a Web Lock named after it marks the tab as alive.
// A new tab with no draft of its own adopts the newest draft whose owner is gone (closed tab, earlier session).

export interface DraftRow {
  key: string;
  updatedAt: number;
}

const TAB_ID_KEY = "planexa.local.tabId";
const LOCK_PREFIX = "planexa-local-tab:";
/** Without the Web Locks API a draft counts as orphaned once it has not been written for this long. */
export const STALE_MS = 2 * 60 * 1000;

/** Pure: which stored draft may this tab adopt? Never its own, never one owned by a live tab. Newest first. */
export function pickOrphan(rows: readonly DraftRow[], base: string, ownKey: string, liveTabIds: ReadonlySet<string> | null, now: number): DraftRow | undefined {
  return [...rows]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .find((row) => {
      if (row.key === ownKey) return false;
      const owner = row.key === base ? "" : row.key.startsWith(`${base}:`) ? row.key.slice(base.length + 1) : null;
      if (owner === null) return false;
      if (liveTabIds) return owner === "" || !liveTabIds.has(owner);
      return now - row.updatedAt > STALE_MS;
    });
}

type LockManagerLike = {
  request(name: string, options: { ifAvailable: true }, cb: (lock: unknown) => Promise<void> | void): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
};
const locks = (): LockManagerLike | null => (typeof navigator !== "undefined" && "locks" in navigator ? (navigator.locks as unknown as LockManagerLike) : null);

let claimed: Promise<string> | null = null;

/** This tab's id, held through a Web Lock for the life of the document. A duplicated tab (copied sessionStorage) gets a fresh id. */
export function claimTabId(): Promise<string> {
  claimed ??= (async () => {
    const lm = locks();
    let id = "";
    try {
      id = sessionStorage.getItem(TAB_ID_KEY) ?? "";
    } catch {
      // storage blocked: a per-document id still works
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const candidate = attempt === 0 && id ? id : crypto.randomUUID();
      if (!lm) {
        id = candidate;
        break;
      }
      const got = await new Promise<boolean>((resolve) => {
        lm.request(LOCK_PREFIX + candidate, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return;
          }
          resolve(true);
          return new Promise<void>(() => {}); // held until the document goes away
        }).catch(() => resolve(true));
      });
      if (got) {
        id = candidate;
        break;
      }
    }
    if (!id) id = crypto.randomUUID();
    try {
      sessionStorage.setItem(TAB_ID_KEY, id);
    } catch {
      // ignore
    }
    return id;
  })();
  return claimed;
}

/** Tab ids that currently hold their lock, or null when the Web Locks API is unavailable. */
export async function liveTabIds(): Promise<Set<string> | null> {
  const lm = locks();
  if (!lm) return null;
  try {
    const { held = [] } = await lm.query();
    return new Set(held.map((h) => h.name ?? "").filter((n) => n.startsWith(LOCK_PREFIX)).map((n) => n.slice(LOCK_PREFIX.length)));
  } catch {
    return null;
  }
}
