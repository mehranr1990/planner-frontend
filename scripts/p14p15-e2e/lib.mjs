// P14/P15 acceptance harness (Playwright core, production builds). Chromium / Firefox / WebKit desktop engines only.
// Copied from scripts/p13-e2e/lib.mjs with P14 names and the additions listed below (step(), outboxSince(), account wiring ...).
import { chromium, firefox, webkit } from "@playwright/test";
import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const PORT = Number(process.env.P14_PORT || 3924);
export const BASE = `http://127.0.0.1:${PORT}`;
export const EVIDENCE = process.env.P14_EVIDENCE || "D:/New folder/PLANEXA_CLIENT_AUDIT/P14_P15/evidence";
export const PROFILES = process.env.P14_PROFILES || path.join(process.env.TEMP || ".", "p14-profiles");
export const ENGINES = { chromium, firefox, webkit };
export const TZ = "Asia/Tehran";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const NET_ERR = /ERR_(INTERNET_DISCONNECTED|CONNECTION_REFUSED|CONNECTION_RESET|FAILED|NAME_NOT_RESOLVED)|NS_ERROR_(CONNECTION_REFUSED|OFFLINE|NET)|could not connect|cannot connect|Could not connect|offline|Connection refused|NSURLErrorDomain/i;

let server = null;

/**
 * Build identity of a dist dir. next.config.ts only reads the env NAME `P13_DIST` (not ours to edit), so that name is
 * kept; the DIRECTORIES are P14-specific so P13's builds are never clobbered.
 *   B = full build (all migrations, v1..v10).   A = NEXT_PUBLIC_LOCAL_SCHEMA_CAP=2 (the real P13 schema: Dexie v1+v2 only).
 */
export function buildEnv(version) {
  const env = {
    P13_DIST: `.next-${version}`,
    NEXT_PUBLIC_APP_VERSION: `1.0.0-${version}`,
    NEXT_DEPLOYMENT_ID: `p13-${version}`,
    NEXT_PUBLIC_API_ORIGIN: "http://127.0.0.1:9",
  };
  if (version === "A") env.NEXT_PUBLIC_LOCAL_SCHEMA_CAP = "2";
  // P16: a variant whose name ends in "T" is the takeover build (the manifest step must see the same switch as the build).
  if (/T$/.test(version)) env.NEXT_PUBLIC_LOCAL_TAKEOVER = "1";
  if (/^p16/.test(version)) env.NEXT_PUBLIC_API_MODE = "live";
  // p16A: the real client sign-in path against the SYNTHETIC account stub (scripts/p16-e2e/account-stub), same host as the app so the cookie is same-site.
  if (version === "p16A") env.NEXT_PUBLIC_API_ORIGIN = "http://127.0.0.1:4010";
  return env;
}

export async function serverUp() {
  try {
    await fetch(`${BASE}/local/personal/tasks`);
    return true;
  } catch {
    return false;
  }
}
export function stopServer() {
  if (!server) return;
  try {
    execSync(`taskkill /PID ${server.pid} /F /T`, { stdio: "ignore" });
  } catch {}
  server = null;
}
process.on("exit", stopServer);

export async function startServer(version) {
  // A leftover server (a crashed earlier suite) would be reused silently and serve the wrong build.
  if (await serverUp()) throw new Error(`port ${PORT} already serves something: refusing to reuse it`);
  const env = { ...process.env, ...buildEnv(version) };
  execSync(`node scripts/local-sw-manifest.mjs .next-${version} 1.0.0-${version}`, { cwd: ROOT, env, stdio: "pipe" });
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"], { cwd: ROOT, env, stdio: "ignore" });
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/local/personal/tasks`);
      if (r.ok) return server.pid;
    } catch {}
    await sleep(500);
  }
  stopServer();
  throw new Error("server did not start");
}

/** A fresh profile directory per suite AND engine; wiped on entry so no suite depends on another's data. */
export function freshProfileRoot(suite, engine) {
  const dir = path.join(PROFILES, suite, engine);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * launchPersistentContext in <root>/<profile>. `prefs`/`theme` are written by an init script: only when the key is absent
 * (a language chosen in the UI then survives reloads), unless `force` (visual suite: every combination overwrites).
 * No isMobile option (Firefox rejects it): the phone case is a 390x844 viewport only.
 */
export async function launch(engine, root, profile, { prefs = { locale: "en", direction: "ltr" }, theme = null, force = false, guard = false, viewport = { width: 1100, height: 800 }, colorScheme = "light", extra = {} } = {}) {
  const dir = path.join(root, profile);
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await ENGINES[engine].launchPersistentContext(dir, { headless: true, viewport, timezoneId: TZ, locale: prefs.locale === "fa" ? "fa-IR" : "en-US", colorScheme, ...extra });
  const logs = { requests: [], urls: [], failed: [], console: [], errors: [], blocked: [] };
  ctx.on("request", (r) => {
    logs.urls.push(r.url());
    logs.requests.push(`${r.method()} ${r.url().replace(BASE, "")}`);
  });
  ctx.on("requestfailed", (r) => logs.failed.push(`${r.url().replace(BASE, "")} ${r.failure()?.errorText}`));
  // guard: anything that is not this origin is a leak by definition (the build points the API at 127.0.0.1:9): record and abort it.
  // Firefox: an active ctx.route makes offline navigations fail with NS_ERROR_OFFLINE even when the service worker holds the page, so there
  // the guard is observation only (the request log still catches any off-origin request: leaks().offOrigin).
  if (guard && engine !== "firefox") await ctx.route(/^https?:\/\/(?!127\.0\.0\.1:\d+(\/|$))/, (route) => {
    logs.blocked.push(route.request().url());
    return route.abort();
  });
  const hook = (p) => {
    p.on("console", (m) => logs.console.push(`${m.type()}: ${m.text()}`));
    p.on("pageerror", (e) => logs.errors.push(String(e)));
  };
  ctx.on("page", hook);
  ctx.pages().forEach(hook);
  await ctx.addInitScript(
    ([p, t, f]) => {
      try {
        if (f || !localStorage.getItem("planexa.local.prefs")) localStorage.setItem("planexa.local.prefs", JSON.stringify(p));
        if (t && (f || !localStorage.getItem("planexa.local.theme"))) localStorage.setItem("planexa.local.theme", t);
      } catch {}
    },
    [prefs, theme, force],
  );
  return { ctx, logs };
}

// ------------------------------------------------------------------ results
export const results = [];
export function record(id, name, pass, detail) {
  results.push({ id, name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${id} ${name} :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 1100));
}
/** One check: `fn` returns [pass, detail]; a throw (missing selector, timeout) is recorded as FAIL and the suite goes on. */
export async function step(id, name, fn) {
  try {
    const [pass, detail] = await fn();
    record(id, name, pass, detail);
  } catch (e) {
    record(id, name, false, `THREW ${String(e).split("\n")[0]}`);
    if (process.env.P14_DEBUG) console.log("DEBUG", id, String(e));
  }
}
export function save(name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE, name), JSON.stringify(results, null, 2));
}
export function finish(suite, engine) {
  save(`${suite}-${engine}.json`);
  const failed = results.filter((r) => !r.pass);
  console.log(`DONE ${suite} ${engine}: ${results.length - failed.length} passed, ${failed.length} failed`);
  stopServer();
  process.exit(failed.length ? 1 : 0);
}

// ------------------------------------------------------------------ raw IndexedDB (independent of the app's code)
export async function readDb(page, name = "planexa-local-device") {
  return page.evaluate(async (dbName) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(dbName);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const out = { version: db.version, stores: [...db.objectStoreNames] };
    for (const s of out.stores) {
      out[s] = await new Promise((res, rej) => {
        const q = db.transaction(s).objectStore(s).getAll();
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    }
    db.close();
    return out;
  }, name);
}
export const dbNames = (page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).sort());
/** Like readDb but never CREATES a database (opening an unknown name would): null when it does not exist. */
export async function readDbIfExists(page, name) {
  return (await dbNames(page)).includes(name) ? readDb(page, name) : null;
}
export async function pollDb(page, pred, timeout = 8000, name) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await readDb(page, name);
    if (pred(last)) return last;
    await sleep(100);
  }
  return last;
}
export const maxSeq = (db) => db.outbox.reduce((m, o) => Math.max(m, o.seq ?? 0), 0);
/** Outbox rows written after `seq`, as exact [entityType, op, entityId, baseRev, status] tuples (oldest first). */
export const outboxSince = (db, seq) => db.outbox.filter((o) => (o.seq ?? 0) > seq).sort((a, b) => a.seq - b.seq).map((o) => [o.entityType, o.op, o.entityId, o.baseRev ?? null, o.status]);
/** Compact "type:op@baseRev" strings of outboxSince tuples. */
export const opsOf = (list) => list.map((o) => `${o[0]}:${o[1]}${o[3] !== null ? "@" + o[3] : ""}`);

// ------------------------------------------------------------------ page helpers
export const U = (p = "") => `${BASE}/local/personal${p}`;
export async function waitShell(page) {
  await page.waitForSelector("#main-content", { timeout: 20000 });
}
export async function open(page, p) {
  await page.goto(U(p));
  await waitShell(page);
}
export async function controlled(page) {
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 30000 });
}
export const bodyText = (page) => page.evaluate(() => document.body.innerText);
export async function waitText(page, re, timeout = 15000) {
  await page.waitForFunction(([src, flags]) => new RegExp(src, flags).test(document.body.innerText), [re.source, re.flags], { timeout });
}
export async function createViaUi(page, title) {
  await open(page, "/tasks/create");
  await page.getByLabel("Title").first().fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
}
/** Quick-add row of the Tasks list (aria-label "Add a task", Enter submits). */
export async function quickAdd(page, text) {
  const input = page.getByLabel("Add a task");
  await input.fill(text);
  await input.press("Enter");
}
export async function clickUndo(page) {
  await page.getByRole("button", { name: /^Undo/ }).first().click({ timeout: 8000 });
}
export const taskByTitle = (db, t) => db.tasks.find((r) => String(r.title).includes(t));
/** Tehran calendar day of an instant, YYYY-MM-DD (independent of the app). */
export const tehranDay = (ms = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

export async function accountProfileId(page, userId) {
  return page.evaluate(async (u) => {
    if (!u) return "device";
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(u));
    return "acct-" + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
  }, userId);
}
/**
 * Account profiles WITHOUT test hooks. The local tree mounts LocalProfileProvider with no getSession, so the profile it opens is
 * `lastActiveProfile()` = registry DB `planexa-local-registry`, meta row {key:"activeProfile"}. This writes exactly the rows
 * `activateProfileForSession` would (profile row + activeProfile; id = "acct-" + first 24 hex of sha256(userId)) straight into the
 * registry with raw IndexedDB; the caller then reloads. It does NOT exercise sign-in (the local tree has no sign-in UI and no
 * non-hook path to an account profile; P13 used window.__p13.activateAccount for the same job).
 */
export async function setActiveAccount(page, userId) {
  const id = await accountProfileId(page, userId);
  await page.evaluate(
    async ([profile, user]) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open("planexa-local-registry");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (!db.objectStoreNames.contains("profiles")) throw new Error("registry has no profiles store (the app never booted on this origin)");
      await new Promise((res, rej) => {
        const tx = db.transaction(["profiles", "meta"], "readwrite");
        const profiles = tx.objectStore("profiles");
        const get = profiles.get(profile);
        get.onsuccess = () => {
          if (!get.result) {
            const now = Date.now();
            profiles.put({ id: profile, mode: user ? "account-sync-off" : "no-account", ...(user ? { accountRef: user } : {}), createdAt: now, lastOpenedAt: now });
          }
          tx.objectStore("meta").put({ key: "activeProfile", value: profile });
        };
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error);
      });
      db.close();
    },
    [id, userId],
  );
  return id;
}
export const dbNameOf = (profileId) => `planexa-local-${profileId}`;
export const hydration = (logs) => [...logs.console, ...logs.errors].filter((l) => /hydrat|did not match|Minified React error|\b(418|419|423|425)\b/i.test(l));
/** WebKit-reported next/link prefetch rejections and page-teardown Cache API noise are not app errors (P13 matrix finding 2). */
export const realErrors = (logs) => logs.errors.filter((e) => !/Cache API operation failed: Context is stopped|Fetch API cannot load .*[?&]_rsc=/.test(e));
export const leaks = (logs) => ({
  apiish: logs.urls.filter((u) => /\/api\/|get-session|\/auth\/|sign-in|time-entries/.test(u.replace(BASE, ""))),
  offOrigin: logs.urls.filter((u) => !u.startsWith(BASE) && !/^(data|blob|about):/.test(u)),
  blocked: logs.blocked,
});

export const enDigits = (t) =>
  String(t)
    .replace(/[\u06F0-\u06F9]/g, (c) => c.charCodeAt(0) - 0x06f0)
    .replace(/[\u0660-\u0669]/g, (c) => c.charCodeAt(0) - 0x0660);
