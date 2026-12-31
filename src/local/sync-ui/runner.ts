/*
 * When a sync cycle runs (P12 §3.3). Pure: the engine, the clock and the browser events are injected. While Sync is
 * off nothing is asked of the engine, so nothing reaches the network.
 */
import type { CycleReport } from "../sync/engine";

export const INTERVAL_MS = 60_000;
export const DEBOUNCE_MS = 3_000;
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 300_000;
export const BUSY_RETRY_MS = 5_000;
/** Coming back to the tab does not start a cycle right after one. */
export const VISIBLE_MIN_GAP_MS = 10_000;

export interface RunnerState {
  /** null until the link row was read. */
  on: boolean | null;
  running: boolean;
  /** Result of the last finished cycle of this tab. */
  report: CycleReport | null;
  /** The last cycle threw (a bug or a closed database). */
  failed: boolean;
  /** A change was made here after the last cycle started. */
  changed: boolean;
  /** Automatic runs wait until then. */
  retryAt: number | null;
  /** The server asked to wait: nothing, not even "Sync now", runs before then. */
  serverUntil: number | null;
  lastSyncedAt: number | null;
  /** Counts up after every cycle and refresh, so readers know to re-read. */
  revision: number;
}

export interface RunnerDeps {
  /** The profile's link row exists and is on. Local read only. */
  isOn(): Promise<boolean>;
  cycle(): Promise<CycleReport>;
  /** Highest outbox sequence (0 = empty): rises only with a change made by the person, never by the engine. */
  lastSeq(): Promise<number>;
  subscribeChanges(listener: (tables: string[]) => void): () => void;
  /** Settings live in browser storage and write no outbox row. */
  subscribeSettings?(listener: () => void): () => void;
  now?: () => number;
  random?: () => number;
  window?: Pick<Window, "addEventListener" | "removeEventListener">;
  document?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
}

export function createSyncRunner(deps: RunnerDeps) {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const win = deps.window ?? window;
  const doc = deps.document ?? document;

  let state: RunnerState = { on: null, running: false, report: null, failed: false, changed: false, retryAt: null, serverUntil: null, lastSyncedAt: null, revision: 0 };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<RunnerState>) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };

  let stopped = true;
  let failures = 0;
  let startSeq = 0;
  let lastRunAt = -Infinity;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let later: ReturnType<typeof setTimeout> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  let serverWait: ReturnType<typeof setTimeout> | undefined;
  let offChanges: (() => void) | undefined;
  let offSettings: (() => void) | undefined;
  let settingsEdits = 0;
  let sentEdits = 0;
  let current: Promise<void> | null = null;

  const after = (ms: number) => {
    clearTimeout(later);
    later = setTimeout(() => void run("auto"), ms);
  };

  async function cycle(): Promise<void> {
    // This cycle answers whatever was scheduled.
    clearTimeout(debounce);
    clearTimeout(later);
    lastRunAt = now();
    if (!(await deps.isOn())) {
      failures = 0;
      set({ on: false, report: null, failed: false, changed: false, retryAt: null, revision: state.revision + 1 });
      return;
    }
    set({ on: true, running: true, retryAt: null });
    let report: CycleReport | null = null;
    let failed = false;
    try {
      startSeq = await deps.lastSeq();
      sentEdits = settingsEdits;
      report = await deps.cycle();
    } catch (error) {
      failed = true;
      console.error("Sync cycle failed", error);
    }
    // Turned off while the cycle ran: off wins over whatever it reports.
    const on = await deps.isOn().catch(() => true);
    const changed = (await deps.lastSeq().catch(() => startSeq)) > startSeq || settingsEdits > sentEdits;
    let retryAt: number | null = null;
    let serverUntil = state.serverUntil;
    if (on && (failed || report?.state === "offline" || report?.state === "backoff")) {
      failures += 1;
      const exponential = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (failures - 1)) * (0.5 + random() / 2);
      const asked = (report?.retryAfterSeconds ?? 0) * 1000;
      if (asked) {
        serverUntil = now() + asked;
        clearTimeout(serverWait);
        serverWait = setTimeout(() => set({ serverUntil: null }), asked);
      }
      const delay = Math.max(asked, exponential);
      retryAt = now() + delay;
      after(delay);
    } else {
      failures = 0;
      if (on && report?.state === "busy") after(BUSY_RETRY_MS);
      else if (on && (changed || report?.more) && report?.state !== "paused") schedule();
    }
    set({
      on,
      running: false,
      report: on ? report : null,
      failed: on && failed,
      changed: on && changed,
      retryAt,
      serverUntil,
      lastSyncedAt: report?.state === "synced" ? now() : state.lastSyncedAt,
      revision: state.revision + 1,
    });
  }

  function run(source: "auto" | "manual"): Promise<void> {
    if (stopped) return Promise.resolve();
    // One at a time; "changed" above asks for one more run when it matters.
    if (current) return current;
    if (state.serverUntil !== null && now() < state.serverUntil) return Promise.resolve();
    if (source === "auto") {
      if (state.retryAt !== null && now() < state.retryAt) return Promise.resolve();
      // A newer client is needed: asking again every minute would not help.
      if (state.report?.state === "paused" && state.report.reason === "upgrade") return Promise.resolve();
    }
    current = cycle()
      .catch((error) => console.error("Sync runner failed", error))
      .finally(() => {
        current = null;
      });
    return current;
  }

  function schedule(): void {
    clearTimeout(debounce);
    debounce = setTimeout(() => void run("auto"), DEBOUNCE_MS);
  }

  async function onChange(tables: string[]): Promise<void> {
    // Writes of the engine always name its state table; a person's write never does.
    if (tables.includes("syncState") || stopped) return;
    if ((await deps.lastSeq()) <= startSeq || !(await deps.isOn())) return;
    if (!state.changed) set({ changed: true });
    if (!current) schedule();
  }

  async function onSettings(): Promise<void> {
    if (stopped || !(await deps.isOn())) return;
    settingsEdits += 1;
    set({ changed: true });
    if (!current) schedule();
  }

  const onOnline = () => {
    failures = 0;
    set({ retryAt: null });
    void run("auto");
  };
  const onVisible = () => {
    if (doc.visibilityState === "visible" && now() - lastRunAt >= VISIBLE_MIN_GAP_MS) void run("auto");
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start() {
      if (!stopped) return;
      stopped = false;
      offChanges = deps.subscribeChanges((tables) => void onChange(tables).catch(() => undefined));
      offSettings = deps.subscribeSettings?.(() => void onSettings().catch(() => undefined));
      win.addEventListener("online", onOnline);
      doc.addEventListener("visibilitychange", onVisible);
      interval = setInterval(() => {
        // Not right after a retry that fell on the same moment.
        if (doc.visibilityState !== "hidden" && now() - lastRunAt >= INTERVAL_MS / 2) void run("auto");
      }, INTERVAL_MS);
      void run("auto");
    },
    stop() {
      stopped = true;
      offChanges?.();
      offSettings?.();
      win.removeEventListener("online", onOnline);
      doc.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
      clearTimeout(debounce);
      clearTimeout(later);
      clearTimeout(serverWait);
    },
    /** "Sync now", and after turning on, resolving or sharing again. */
    async syncNow(): Promise<void> {
      // A cycle already under way may have started before the person's choice: run once more after it.
      if (current) await current;
      await run("manual");
    },
    /** Re-read the link (after turning off). */
    async refresh(): Promise<void> {
      if (current) await current;
      if (await deps.isOn()) return set({ on: true, revision: state.revision + 1 });
      failures = 0;
      clearTimeout(later);
      clearTimeout(debounce);
      set({ on: false, report: null, failed: false, changed: false, retryAt: null, revision: state.revision + 1 });
    },
  };
}

export type SyncRunner = ReturnType<typeof createSyncRunner>;
