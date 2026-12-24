/*
 * P08 SH-1 — the polling / recovery engine of one open conversation (pure: no React, no fetch, no DOM).
 *
 * Server semantics it relies on (Backend message-media.service.ts):
 *  - `media-changes` is a change log keyed by an opaque, user- and conversation-bound cursor. Each item carries the
 *    message's CURRENT view (CREATE / EDIT / DELETE / HIDE / REACTION / PIN / MENTION), so replaying a change is idempotent.
 *  - A cursor that is malformed, from another conversation/user or out of range answers 400 (INVALID_CURSOR); a cursor
 *    issued under different membership / role / policy answers 409 (CURSOR_AUTHORITY_CHANGED). Both mean "resync".
 *  - `recovery` is a finite snapshot (paged, `hasMore`) of the messages visible to me at one fixed position, and hands out
 *    the `changeCursor` to continue from. It is the only resync the server offers; the engine never guesses a cursor.
 *  - 403 / 404 on any read = access revoked / removed / blocked / unknown conversation: polling stops for good.
 *
 * Rules: one request at a time, one timer; only while visible; back off on errors and honour Retry-After;
 * dedupe by message id; no real-time simulation (this is plain interval polling).
 */

export interface FeedItem {
  id: string;
  sequence: string;
  revision: number;
  state: string;
}

export interface RecoveryPage<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  /** The fixed position the snapshot was taken at. */
  throughSequence?: string;
  changeCursor: string;
}

export interface ChangesPage<T> {
  items: { sequence: string; kind: string; message: T }[];
  nextCursor: string | null | undefined;
  hasMore: boolean;
}

export interface FeedSource<T> {
  recover(cursor: string | undefined): Promise<RecoveryPage<T>>;
  changes(cursor: string): Promise<ChangesPage<T>>;
}

/** What the engine tells the UI: `replace` = the complete visible list, `merge` = upserts and removals by id. */
export interface FeedUpdate<T> {
  mode: "replace" | "merge";
  /** Ordered by sequence; unique by id. */
  items: T[];
  /** Ids that are no longer visible to me (state HIDDEN). */
  removed: string[];
  /** Change kinds seen in this update (merge only). */
  kinds: string[];
}

export type StopReason = "revoked" | "unauthorized";

export interface Visibility {
  visible(): boolean;
  /** Calls back on every visibility (or online) change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface Timers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const realTimers: Timers = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface PollerOptions<T extends FeedItem> {
  source: FeedSource<T>;
  onUpdate: (update: FeedUpdate<T>) => void;
  /** Polling ended and will not restart (revoked = 403/404). `status` is the HTTP status. */
  onStop: (reason: StopReason, status: number) => void;
  /** Resync could not converge: the UI must reload the conversation cleanly (the engine has stopped). */
  onReload: () => void;
  visibility: Visibility;
  timers?: Timers;
  random?: () => number;
  /** Poll interval while there is activity. */
  intervalMs?: number;
  /** The interval grows up to this while nothing changes. */
  maxIntervalMs?: number;
  /**
   * True while nothing can change on its own (e.g. a direct conversation whose pair is blocked: sending is refused and
   * history is static). The idle interval then keeps doubling (from the second empty read) up to staticMaxIntervalMs.
   * Any change, user action (reseed / poke) or returning to the tab resets it to the base interval.
   */
  staticHistory?: () => boolean;
  staticMaxIntervalMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** No successful read for this long (hidden tab, sleep, offline) → recovery instead of the cursor. */
  gapMs?: number;
  maxPagesPerTick?: number;
  maxRecoveryRestarts?: number;
}

export interface Poller<T extends FeedItem> {
  /** Begin polling; `changeCursor` comes from the timeline read that is on screen (absent → recovery first). */
  start(changeCursor?: string): void;
  /** The screen reloaded the timeline: replay changes from that read's cursor (idempotent). */
  reseed(changeCursor?: string): void;
  /** Immediate catch-up read (e.g. back online). */
  poke(): void;
  stop(): void;
  readonly state: { stopped: boolean; inFlight: boolean; requests: number; cursor: string | undefined; failures: number };
  /** Test hook: the ids the engine considers delivered. */
  known(): ReadonlySet<string>;
  readonly _type?: T;
}

const statusOf = (error: unknown): number | undefined => {
  if (typeof error === "object" && error !== null && "status" in error && typeof error.status === "number") return error.status;
  return undefined;
};
const retryAfterOf = (error: unknown): number | undefined => {
  if (typeof error === "object" && error !== null && "retryAfter" in error && typeof error.retryAfter === "number") return error.retryAfter;
  return undefined;
};

const bySequence = (a: FeedItem, b: FeedItem) => {
  const x = BigInt(a.sequence);
  const y = BigInt(b.sequence);
  return x < y ? -1 : x > y ? 1 : 0;
};

export function createPoller<T extends FeedItem>(options: PollerOptions<T>): Poller<T> {
  const timers = options.timers ?? realTimers;
  const random = options.random ?? Math.random;
  const intervalMs = options.intervalMs ?? 5_000;
  const maxIntervalMs = options.maxIntervalMs ?? 30_000;
  const staticMaxIntervalMs = options.staticMaxIntervalMs ?? 120_000;
  const backoffBaseMs = options.backoffBaseMs ?? 2_000;
  const backoffMaxMs = options.backoffMaxMs ?? 60_000;
  const gapMs = options.gapMs ?? 300_000;
  const maxPages = options.maxPagesPerTick ?? 10;
  const maxRestarts = options.maxRecoveryRestarts ?? 2;
  const MAX_RECOVERY_PAGES = 200;

  const known = new Map<string, string>(); // id → signature of what was delivered
  let cursor: string | undefined;
  let needRecovery = false;
  let started = false;
  let stopped = false;
  let inFlight = false;
  let timer: unknown;
  let unsubscribe: (() => void) | undefined;
  let failures = 0;
  let restarts = 0;
  let idle = 0;
  let lastOk = timers.now();
  let requests = 0;
  let generation = 0;

  const clear = () => {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (ms: number) => {
    clear();
    if (stopped || !started || !options.visibility.visible()) return;
    timer = timers.setTimeout(() => {
      timer = undefined;
      void tick();
    }, ms);
  };
  const activeInterval = () => {
    if (idle >= 2 && options.staticHistory?.()) return Math.min(staticMaxIntervalMs, intervalMs * 2 ** (idle - 1));
    return regularInterval();
  };
  const regularInterval = () => (idle < 3 ? intervalMs : Math.min(maxIntervalMs, intervalMs * 2 ** (Math.floor((idle - 3) / 3) + 1)));
  const backoff = (retryAfter?: number) => {
    const exponential = Math.min(backoffMaxMs, backoffBaseMs * 2 ** Math.max(0, failures - 1));
    const jittered = exponential * (1 + 0.2 * random());
    return retryAfter !== undefined ? Math.max(retryAfter * 1000, backoffBaseMs) : jittered;
  };
  const sig = (item: T) => JSON.stringify(item);

  const finish = (reason: StopReason, status: number) => {
    stopped = true;
    clear();
    unsubscribe?.();
    unsubscribe = undefined;
    options.onStop(reason, status);
  };

  /** Dedupe by id (last wins), drop what the screen already has byte-for-byte, order by sequence. */
  const fresh = (items: readonly T[]) => {
    const latest = new Map<string, T>();
    for (const item of items) latest.set(item.id, item);
    const out: T[] = [];
    const removed: string[] = [];
    for (const item of latest.values()) {
      if (item.state === "HIDDEN") {
        if (known.delete(item.id)) removed.push(item.id);
        continue;
      }
      const s = sig(item);
      if (known.get(item.id) === s) continue;
      known.set(item.id, s);
      out.push(item);
    }
    return { items: out.sort(bySequence), removed };
  };

  const recover = async (gen: number) => {
    const collected: T[] = [];
    let at: string | undefined;
    let changeCursor = "";
    for (let page = 0; page < MAX_RECOVERY_PAGES; page++) {
      requests++;
      const result = await options.source.recover(at);
      if (gen !== generation || stopped) return;
      collected.push(...result.items);
      changeCursor = result.changeCursor;
      if (!result.hasMore || !result.nextCursor) {
        known.clear();
        const { items } = fresh(collected);
        cursor = changeCursor;
        needRecovery = false;
        restarts = 0;
        options.onUpdate({ mode: "replace", items, removed: [], kinds: [] });
        return;
      }
      at = result.nextCursor;
    }
    throw Object.assign(new Error("recovery did not finish"), { status: 409 });
  };

  const drain = async (gen: number) => {
    const batch: T[] = [];
    const kinds = new Set<string>();
    let next = cursor!;
    let more = true;
    let pages = 0;
    while (more && pages < maxPages) {
      requests++;
      pages++;
      const result = await options.source.changes(next);
      if (gen !== generation || stopped) return;
      for (const change of result.items) {
        batch.push(change.message);
        kinds.add(change.kind);
      }
      if (result.nextCursor) next = result.nextCursor;
      more = result.hasMore && Boolean(result.nextCursor);
    }
    const { items, removed } = fresh(batch);
    cursor = next;
    if (more) needRecovery = true; // a long backlog: resync rather than keep paging
    if (items.length || removed.length) {
      idle = 0;
      options.onUpdate({ mode: "merge", items, removed, kinds: [...kinds] });
    } else idle++;
  };

  async function tick() {
    if (stopped || !started || inFlight) return;
    if (!options.visibility.visible()) return;
    inFlight = true;
    clear();
    const gen = generation;
    let recovering = false;
    let delay = activeInterval();
    try {
      if (!cursor || needRecovery || timers.now() - lastOk > gapMs) {
        recovering = true;
        await recover(gen);
        idle = 0;
      } else await drain(gen);
      if (gen !== generation || stopped) return;
      failures = 0;
      lastOk = timers.now();
      if (needRecovery) delay = 0;
      else delay = activeInterval();
    } catch (error) {
      if (gen !== generation || stopped) return;
      const status = statusOf(error);
      if (status === 403 || status === 404) return finish("revoked", status);
      if (status === 401) return finish("unauthorized", status);
      if (status === 400 || status === 409) {
        // Stale / invalid cursor or changed authority: resync through recovery; never guess a cursor.
        if (recovering) restarts++;
        needRecovery = true;
        if (restarts > maxRestarts) {
          stopped = true;
          clear();
          unsubscribe?.();
          unsubscribe = undefined;
          options.onReload();
          return;
        }
        delay = recovering ? backoff() / 4 : 0;
      } else {
        failures++;
        delay = backoff(status === 429 || status === 503 ? retryAfterOf(error) : undefined);
      }
    } finally {
      inFlight = false;
      if (!stopped && started) schedule(delay);
    }
  }

  const onVisibility = () => {
    if (stopped || !started) return;
    if (!options.visibility.visible()) return clear();
    // Resume with an immediate catch-up read (a long gap makes tick() choose recovery).
    idle = 0;
    if (!inFlight) {
      clear();
      void tick();
    }
  };

  return {
    start(changeCursor) {
      if (started || stopped) return;
      started = true;
      cursor = changeCursor;
      needRecovery = changeCursor === undefined;
      lastOk = timers.now();
      unsubscribe = options.visibility.subscribe(onVisibility);
      if (options.visibility.visible()) schedule(0);
    },
    reseed(changeCursor) {
      if (stopped) return;
      generation++; // an in-flight read belongs to the old baseline
      known.clear();
      cursor = changeCursor;
      needRecovery = changeCursor === undefined;
      restarts = 0;
      idle = 0; // a screen-side reload is a user action (send, mark read, refresh): resume the base cadence
      if (started && options.visibility.visible()) schedule(activeInterval());
    },
    poke() {
      if (stopped || !started || inFlight || !options.visibility.visible()) return;
      idle = 0;
      clear();
      void tick();
    },
    stop() {
      stopped = true;
      generation++;
      clear();
      unsubscribe?.();
      unsubscribe = undefined;
    },
    get state() {
      return { stopped, inFlight, requests, cursor, failures };
    },
    known: () => new Set(known.keys()),
  };
}

/** One poller per conversation id, shared by reference count: two views of one conversation never poll twice. */
export function createPollerRegistry<T extends FeedItem>() {
  const entries = new Map<string, { poller: Poller<T>; refs: number }>();
  return {
    acquire(key: string, create: () => Poller<T>): { poller: Poller<T>; created: boolean } {
      const existing = entries.get(key);
      if (existing && !existing.poller.state.stopped) {
        existing.refs++;
        return { poller: existing.poller, created: false };
      }
      existing?.poller.stop();
      const poller = create();
      entries.set(key, { poller, refs: 1 });
      return { poller, created: true };
    },
    release(key: string) {
      const entry = entries.get(key);
      if (!entry) return;
      entry.refs--;
      if (entry.refs <= 0) {
        entry.poller.stop();
        entries.delete(key);
      }
    },
    size: () => entries.size,
  };
}
