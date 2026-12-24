"use client";

// Page side of the local-first service worker (P13). No side effects at import and nothing here
// ever reloads the page: the page (update flow) decides when to reload after applyUpdate().
import { GET_VERSION_MESSAGE, SKIP_WAITING_MESSAGE, parseVersionReply, resolveWorkerUrl, type WorkerVersion } from "./protocol";

export type { WorkerVersion } from "./protocol";

export interface SwState {
  supported: boolean;
  registered: boolean;
  controlled: boolean;
  installing: boolean;
  waiting: boolean;
  waitingVersion?: string;
  activeVersion?: string;
  /** Extra identity for the version badge / readiness (cache name = "local-" + cacheId). */
  activeContentHash?: string;
  activeCacheId?: string;
  activeExpectedEntries?: number;
  waitingCacheId?: string;
  error?: string;
  controllerChanges: number;
  controllerChangedSincePageLoad: boolean;
}

const SERVER_STATE: SwState = {
  supported: false,
  registered: false,
  controlled: false,
  installing: false,
  waiting: false,
  controllerChanges: 0,
  controllerChangedSincePageLoad: false,
};

let state: SwState = SERVER_STATE;
const listeners = new Set<() => void>();
let registration: ServiceWorkerRegistration | null = null;
let wired = false;
let registering: Promise<ServiceWorkerRegistration | null> | null = null;

function set(patch: Partial<SwState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

/** useSyncExternalStore-compatible store. */
export const swStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot(): SwState {
    return state;
  },
  getServerSnapshot(): SwState {
    return SERVER_STATE;
  },
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Ask a worker for its identity over a MessageChannel (GET_VERSION -> VERSION). Null on timeout / push-only worker. */
export function askVersion(worker: ServiceWorker | null | undefined, timeoutMs = 3000): Promise<WorkerVersion | null> {
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeoutMs);
    ch.port1.onmessage = (e: MessageEvent) => {
      clearTimeout(timer);
      resolve(parseVersionReply(e.data));
    };
    try {
      worker.postMessage(GET_VERSION_MESSAGE, [ch.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function refresh() {
  const reg = registration;
  if (!reg) return;
  const [active, waiting] = await Promise.all([askVersion(reg.active), askVersion(reg.waiting)]);
  set({
    registered: true,
    controlled: !!navigator.serviceWorker.controller,
    installing: !!reg.installing,
    waiting: !!reg.waiting,
    activeVersion: active?.version,
    activeContentHash: active?.contentHash,
    activeCacheId: active?.cacheId,
    activeExpectedEntries: active?.expectedEntries,
    waitingVersion: waiting?.version,
    waitingCacheId: waiting?.cacheId,
  });
}

function trackInstalling(worker: ServiceWorker | null) {
  if (!worker) return;
  set({ installing: true });
  worker.addEventListener("statechange", () => {
    void refresh();
  });
}

function wire(reg: ServiceWorkerRegistration) {
  if (wired) return;
  wired = true;
  reg.addEventListener("updatefound", () => trackInstalling(reg.installing));
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    set({ controllerChanges: state.controllerChanges + 1, controllerChangedSincePageLoad: true, controlled: !!navigator.serviceWorker.controller });
    void refresh();
  });
  trackInstalling(reg.installing);
}

/**
 * Registers (or adopts) the single "/sw.js" worker with scope "/", same one push uses. Resolves null
 * when service workers are unavailable (iOS in-app browsers, Firefox private windows, insecure context)
 * or registration fails; the reason is in swStore state. Safe to call repeatedly.
 */
export function registerLocalSw(opts: { lang?: string } = {}): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !navigator.serviceWorker) return Promise.resolve(null);
  registering ??= (async () => {
    set({ supported: true, controlled: !!navigator.serviceWorker.controller });
    try {
      const existing = await navigator.serviceWorker.getRegistration("/");
      const lang = opts.lang ?? (typeof document !== "undefined" ? document.documentElement.lang : undefined);
      const url = resolveWorkerUrl([existing?.installing?.scriptURL, existing?.waiting?.scriptURL, existing?.active?.scriptURL], lang, location.origin);
      // updateViaCache "none": the worker and /local-precache.js are always revalidated.
      const reg = await navigator.serviceWorker.register(url, { scope: "/", updateViaCache: "none" });
      registration = reg;
      wire(reg);
      await refresh();
      return reg;
    } catch (e) {
      registering = null;
      set({ error: message(e) });
      return null;
    }
  })();
  return registering;
}

/** Ask the browser to look for a new worker now (it is also checked on navigations). */
export async function checkForUpdate(): Promise<void> {
  if (!registration) return;
  try {
    await registration.update();
  } catch (e) {
    set({ error: message(e) });
  }
  await refresh();
}

/** Tell the waiting worker to take over. Does NOT reload: watch controllerChangedSincePageLoad. */
export function applyUpdate(): void {
  registration?.waiting?.postMessage(SKIP_WAITING_MESSAGE);
}
