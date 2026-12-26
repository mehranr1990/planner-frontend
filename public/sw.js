/*
 * Mehran Planner · service worker: Web Push + (P13) the local-first offline shell.
 *
 * Push: the server payload is generic ({ notificationId, tag, type? }); the text
 * shown is fixed and localised here (sw.js?lang=fa|en), so no planner content
 * ever reaches a lock screen. Clicks open only same-origin, allow-listed
 * Planner paths built from a validated id, never a URL from the payload.
 *
 * Local shell: active only when /local-precache.js (generated after `next build`
 * by scripts/local-sw-manifest.mjs) defined self.__LOCAL. Without it this is the
 * original push-only worker (skipWaiting on install, no fetch handler).
 *
 * ONE worker, ONE registration: push (src/features/push/browser-push.ts) and the
 * local shell (src/local/sw) both register "/sw.js?lang=<fa|en>" with scope "/".
 * The lang query only picks notification text. A different query string is a
 * different script URL, so switching language installs a new worker; with a local
 * manifest it then WAITS (same bytes, same cacheId) until the page sends
 * SKIP_WAITING. registerLocalSw() therefore reuses the URL of the existing
 * registration instead of forcing its own lang.
 */

try {
  importScripts("/local-precache.js");
} catch {
  // No local manifest in this build: behave as the push-only worker.
}

const LOCAL = (() => {
  const l = self.__LOCAL;
  return l && typeof l === "object" && Array.isArray(l.assets) && typeof l.cacheId === "string" ? l : null;
})();

const LANG = new URL(self.location.href).searchParams.get("lang") === "en" ? "en" : "fa";

const TEXT = {
  fa: { title: "برنامه‌ریز مهران", reminder: "یک یادآور دارید.", messaging: "فعالیت تازه‌ای دارید.", dir: "rtl" },
  en: { title: "Mehran Planner", reminder: "You have a reminder.", messaging: "You have new activity.", dir: "ltr" },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALLBACK = "/personal";

function readPayload(event) {
  try {
    const data = event.data ? event.data.json() : null;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

/** The in-app destination of a payload: an allow-listed path, never the payload's own URL. */
function destinationOf(data) {
  if (data && data.type === "MESSAGING") return "/messages";
  const id = data && typeof data.notificationId === "string" ? data.notificationId : "";
  return UUID.test(id) ? `/personal?push=${id}` : FALLBACK;
}

/* ---------------- Local shell (P13). Inert when LOCAL is null. ---------------- */
const CACHE_PREFIX = "local-";
const META_CACHE = "local-meta";
// Hashed build files the precache list missed (lazy chunks), kept after the first successful network fetch so a screen
// opened once online also opens offline. Own name: the generation clean-up never touches it; hashes make stale copies harmless.
const RUNTIME_CACHE = "runtime-static-v1";
const cacheName = LOCAL ? CACHE_PREFIX + LOCAL.cacheId : "";
const NEVER_INTERCEPT = ["/sw.js", "/local-precache.js", "/local-precache.json"];
const STATIC_RE = /\/_next\/static\/[A-Za-z0-9_~.%/-]+/g;

const shellUrls = LOCAL && Array.isArray(LOCAL.shellUrls) ? LOCAL.shellUrls.slice().sort((a, b) => b.prefix.length - a.prefix.length) : [];
const publicAssets = new Set(LOCAL ? LOCAL.assets.filter((u) => !u.startsWith("/_next/static/")) : []);

function shellFor(pathname) {
  for (const s of shellUrls) {
    if (pathname === s.prefix || pathname.startsWith(s.prefix + "/")) return s.shell;
  }
  return null;
}

function bypass(pathname) {
  return pathname.startsWith("/api/") || NEVER_INTERCEPT.includes(pathname);
}

function isRsc(req, url) {
  return req.headers.get("RSC") === "1" || url.searchParams.has("_rsc");
}

/**
 * Extension point for the BOOT agent: return a Promise<Response> to answer an RSC
 * request from the worker, or null to leave it untouched (network, fails naturally
 * offline). Never synthesize a payload that is not genuine.
 */
// eslint-disable-next-line no-unused-vars
function handleLocalRsc(event, url) {
  return null;
}

async function pool(items, limit, work) {
  let next = 0;
  const run = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

async function fetchOk(url) {
  const res = await fetch(new Request(url, { cache: "reload" }));
  if (!res.ok) throw new Error("precache failed " + res.status + " " + url);
  return res;
}

async function localPrecache() {
  const cache = await caches.open(cacheName);
  try {
    const have = new Set();
    const shells = Array.from(new Set(shellUrls.map((s) => s.shell)));
    const htmlRefs = new Set();
    // Any single failure rejects, so the install fails and a partial build never activates.
    await pool(shells, 3, async (url) => {
      const res = await fetchOk(url);
      const html = await res.clone().text();
      (html.match(STATIC_RE) || []).forEach((u) => htmlRefs.add(u));
      await cache.put(url, res);
      have.add(url);
    });
    await pool(LOCAL.assets, 6, async (url) => {
      await cache.put(url, await fetchOk(url));
      have.add(url);
    });
    // Safety net for derivation gaps: static files the shell HTML references but the manifest
    // missed. Best effort, never fails the install (identity still comes from the manifest).
    const extra = Array.from(htmlRefs).filter((u) => !have.has(u));
    await pool(extra, 6, async (url) => {
      try {
        await cache.put(url, await fetchOk(url));
      } catch (e) {
        console.warn("[sw] optional static not cached", url, e && e.message);
      }
    });
  } catch (e) {
    await caches.delete(cacheName);
    throw e;
  }
}

async function localActivate() {
  await self.clients.claim();
  // Keep the current cache AND exactly one previous generation: an old tab still running
  // the previous build can lazy-load its chunks from it. Anything older is dropped.
  const names = (await caches.keys()).filter((n) => n.startsWith(CACHE_PREFIX) && n !== META_CACHE && n !== cacheName);
  const meta = await caches.open(META_CACHE);
  const read = async (k) => {
    const r = await meta.match(k);
    return r ? r.text() : null;
  };
  const curName = await read("/__cur");
  let prevName = await read("/__prev");
  if (curName && curName !== cacheName) prevName = curName;
  const keep = new Set([cacheName, prevName].filter(Boolean));
  await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
  if (prevName) await meta.put("/__prev", new Response(prevName));
  await meta.put("/__cur", new Response(cacheName));
}

async function matchGenerations(key, options) {
  const cur = await caches.open(cacheName);
  const hit = await cur.match(key, options);
  if (hit) return hit;
  const meta = await caches.open(META_CACHE);
  const prev = await meta.match("/__prev");
  const prevName = prev ? await prev.text() : null;
  if (!prevName || prevName === cacheName || !(await caches.has(prevName))) return null;
  return (await caches.open(prevName)).match(key, options);
}

/** Cache entries a complete precache holds: every asset plus each distinct shell document. */
function expectedEntries() {
  return LOCAL.assets.length + new Set(shellUrls.map((s) => s.shell)).size;
}

async function replyVersion(event) {
  const reply = LOCAL
    ? { type: "VERSION", version: LOCAL.version, contentHash: LOCAL.contentHash, cacheId: LOCAL.cacheId, expectedEntries: expectedEntries() }
    : { type: "VERSION", version: null, contentHash: null, cacheId: null };
  if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
  else if (event.source && event.source.postMessage) event.source.postMessage(reply);
}

self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "SKIP_WAITING") event.waitUntil(self.skipWaiting());
  else if (msg.type === "GET_VERSION") event.waitUntil(replyVersion(event));
});

if (LOCAL) {
  // No skipWaiting here: a new build waits until the page asks (SKIP_WAITING). The very first
  // install has no previous worker, so it activates on its own.
  self.addEventListener("install", (event) => event.waitUntil(localPrecache()));
  self.addEventListener("activate", (event) => event.waitUntil(localActivate()));
  self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.method !== "GET") return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    const p = url.pathname;
    if (bypass(p)) return;
    if (isRsc(req, url)) {
      const answer = handleLocalRsc(event, url);
      if (answer) event.respondWith(answer);
      return;
    }
    if (req.mode === "navigate") {
      const shell = shellFor(p);
      if (!shell) return;
      event.respondWith(caches.open(cacheName).then((c) => c.match(shell)).then((hit) => hit || fetch(req)));
      return;
    }
    if (p.startsWith("/_next/static/")) {
      // Hashed, so any generation's copy is correct; ignoreSearch drops ?dpl=<deploymentId>.
      event.respondWith(
        matchGenerations(p, { ignoreSearch: true })
          .then(async (hit) => hit || (await caches.open(RUNTIME_CACHE)).match(p, { ignoreSearch: true }))
          .then(async (hit) => {
            if (hit) return hit;
            const res = await fetch(req);
            if (res && res.ok) {
              const copy = res.clone();
              event.waitUntil(caches.open(RUNTIME_CACHE).then((c) => c.put(p, copy)).catch(() => undefined));
            }
            return res;
          }),
      );
    } else if (publicAssets.has(p)) {
      // Unhashed (manifest, icons): current generation only, never a stale older copy.
      event.respondWith(caches.open(cacheName).then((c) => c.match(p, { ignoreSearch: true })).then((hit) => hit || fetch(req)));
    }
  });
} else {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
}

self.addEventListener("push", (event) => {
  const data = readPayload(event);
  const text = TEXT[LANG];
  const tag = typeof data.tag === "string" && UUID.test(data.tag) ? data.tag : undefined;
  event.waitUntil(
    self.registration.showNotification(text.title, {
      body: data.type === "MESSAGING" ? text.messaging : text.reminder,
      lang: LANG,
      dir: text.dir,
      icon: "/favicon.ico",
      tag,
      data: { url: destinationOf(data) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = event.notification.data && typeof event.notification.data.url === "string" ? event.notification.data.url : FALLBACK;
  // Re-validate: only same-origin paths built by destinationOf.
  const target = new URL(path, self.location.origin);
  const url = target.origin === self.location.origin && /^\/(personal|messages)(\/|$)/.test(target.pathname) ? target.href : new URL(FALLBACK, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        try {
          const navigated = await client.navigate(url);
          if (navigated) return navigated.focus();
        } catch {
          // An uncontrolled tab cannot be navigated by the worker: open a new one.
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
