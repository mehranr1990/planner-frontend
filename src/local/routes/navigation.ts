// Runtime side of local navigation: one history-backed store, no document load, no Next router fetch.
// Next patches history.pushState/replaceState, so Next's own usePathname/useSearchParams follow these writes;
// the local tree reads this store (through router-context.tsx) so real screens see the *logical* path.
import { drawerFor, makeState, readMarker, wantsDrawer } from "./drawer";
import { decideClick } from "./click";
import { defaultUrlMode, logicalPathFor, resolveLocalHref, splitHref, type UrlMode } from "./path";

export interface LocalLocation {
  /** Logical path: `/personal/tasks`. */
  pathname: string;
  search: string;
  hash: string;
  /** The real address-bar URL (path + search + hash). */
  url: string;
  /** Task detail shown as a drawer over `from` (logical href), else null. */
  drawer: boolean;
  from: string | null;
}

declare global {
  interface Window {
    __planexaBootId?: string;
  }
}

let fallbackBootId: string | undefined;
/** Per-document id (set by the inline boot script; generated here if that did not run). */
export function getBootId(): string {
  if (typeof window === "undefined") return "ssr";
  window.__planexaBootId ??= fallbackBootId ??= Math.random().toString(36).slice(2);
  return window.__planexaBootId;
}

let version = 0;
let cache: { key: string; value: LocalLocation } | null = null;
const listeners = new Set<() => void>();
const leaveHooks = new Set<() => void>();
let mode: UrlMode | undefined;

export function setUrlModeForTests(next: UrlMode | undefined) {
  mode = next;
  cache = null;
}
const urlMode = () => mode ?? defaultUrlMode();

/** Hooks run (best effort, synchronous start) before anything that may unload the document. */
export function addLeaveHook(hook: () => void): () => void {
  leaveHooks.add(hook);
  return () => void leaveHooks.delete(hook);
}

export function runLeaveHooks() {
  for (const hook of [...leaveHooks]) {
    try {
      hook();
    } catch {
      // a failing flush must not block navigation
    }
  }
}

function notify() {
  version++;
  cache = null;
  for (const l of [...listeners]) l();
}

export function readLocation(loc: Pick<Location, "pathname" | "search" | "hash">, state: unknown): LocalLocation {
  const pathname = logicalPathFor(loc.pathname);
  const d = drawerFor(state, getBootId(), pathname);
  return { pathname, search: loc.search, hash: loc.hash, url: `${loc.pathname}${loc.search}${loc.hash}`, drawer: d.drawer, from: d.from };
}

const SSR_LOCATION: LocalLocation = { pathname: "/", search: "", hash: "", url: "/", drawer: false, from: null };

export function getLocationSnapshot(): LocalLocation {
  if (typeof window === "undefined") return SSR_LOCATION;
  const key = `${version}|${window.location.href}`;
  if (cache?.key !== key) cache = { key, value: readLocation(window.location, window.history.state) };
  return cache.value;
}

export function subscribeLocation(cb: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("popstate", notify);
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener("popstate", notify);
  };
}

export interface NavigateOptions {
  replace?: boolean;
}

/**
 * Soft navigation inside the local tree. Paths the local tree does not serve (online pages, other origins)
 * are a hard navigation: leave hooks run first so unsaved input is persisted or the user is warned.
 */
export function localNavigate(href: string, opts: NavigateOptions = {}): void {
  const target = resolveLocalHref(href, window.location.href, urlMode());
  if (!target) {
    runLeaveHooks();
    if (opts.replace) window.location.replace(href);
    else window.location.assign(href);
    return;
  }
  const now = readLocation(window.location, window.history.state);
  const same = target.url === now.url;
  const replace = opts.replace || same;
  const boot = getBootId();
  let state: Record<string, unknown>;
  if (replace) {
    // router.replace on the same page (filters in the query string) keeps the drawer marker.
    const keep = readMarker(window.history.state, boot);
    state = target.logical === now.pathname && keep ? makeState(boot, keep) : makeState(boot);
  } else if (wantsDrawer(now.pathname, target.logical)) {
    state = makeState(boot, { drawer: true, from: `${now.pathname}${now.search}` });
  } else {
    state = makeState(boot);
  }
  if (replace) window.history.replaceState(state, "", target.url);
  else window.history.pushState(state, "", target.url);
  notify();
}

export const localBack = () => window.history.back();
export const localForward = () => window.history.forward();

/** Capture-phase delegation on the document: also reaches portalled content (sheets, popovers). */
export function installClickDelegation(doc: Document = document): () => void {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    const a = (event.target as Element | null)?.closest?.("a[href]");
    if (!a) return;
    const decision = decideClick(event, a, { currentUrl: window.location.href, mode: urlMode() });
    if (decision.kind === "navigate") {
      event.preventDefault(); // next/link bails out on defaultPrevented, so Next's router never fetches
      localNavigate(decision.target.url);
      return;
    }
    // A same-origin link to an online page: Next will soft-navigate across root layouts (a hard load). Flush first.
    const href = a.getAttribute("href") ?? "";
    const { path } = splitHref(href);
    if (path.startsWith("/") && !a.hasAttribute("download") && (a.getAttribute("target") ?? "_self") === "_self") runLeaveHooks();
  };
  doc.addEventListener("click", onClick, true);
  return () => doc.removeEventListener("click", onClick, true);
}
