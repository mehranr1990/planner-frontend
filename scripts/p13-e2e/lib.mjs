// P13 acceptance harness (Playwright core, production builds). Chromium / Firefox / WebKit (desktop engines only).
import { chromium, firefox, webkit } from "@playwright/test";
import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const PORT = Number(process.env.P13_PORT || 3923);
export const BASE = `http://127.0.0.1:${PORT}`;
export const EVIDENCE = process.env.P13_EVIDENCE || "D:/New folder/PLANEXA_CLIENT_AUDIT/P13/evidence";
export const PROFILES = process.env.P13_PROFILES || path.join(process.env.TEMP || ".", "p13-profiles");
export const ENGINES = { chromium, firefox, webkit };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const NET_ERR = /ERR_(INTERNET_DISCONNECTED|CONNECTION_REFUSED|CONNECTION_RESET|FAILED|NAME_NOT_RESOLVED)|NS_ERROR_(CONNECTION_REFUSED|OFFLINE|NET)|could not connect|cannot connect|Could not connect|offline|Connection refused|NSURLErrorDomain/i;

let server = null;

/** Build identity of a dist dir (A or B): the env that produced it must be passed again to `next start`. */
export function buildEnv(version) {
  return {
    P13_DIST: `.next-${version}`,
    NEXT_PUBLIC_APP_VERSION: `1.0.0-${version}`,
    NEXT_DEPLOYMENT_ID: `p13-${version}`,
    NEXT_PUBLIC_API_ORIGIN: "http://127.0.0.1:9",
  };
}

export async function startServer(version) {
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
  throw new Error("server did not start");
}
export function stopServer() {
  if (!server) return;
  try {
    execSync(`taskkill /PID ${server.pid} /F /T`, { stdio: "ignore" });
  } catch {}
  server = null;
}
export async function serverUp() {
  try {
    await fetch(`${BASE}/local/personal/tasks`);
    return true;
  } catch {
    return false;
  }
}

export async function launch(engine, profile, { prefs = { locale: "en", direction: "ltr" } } = {}) {
  const dir = path.join(PROFILES, engine, profile);
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await ENGINES[engine].launchPersistentContext(dir, { headless: true, viewport: { width: 1100, height: 800 } });
  const logs = { requests: [], failed: [], console: [], errors: [] };
  ctx.on("request", (r) => logs.requests.push(`${r.method()} ${r.url().replace(BASE, "")}`));
  ctx.on("requestfailed", (r) => logs.failed.push(`${r.url().replace(BASE, "")} ${r.failure()?.errorText}`));
  const hook = (p) => {
    p.on("console", (m) => logs.console.push(`${m.type()}: ${m.text()}`));
    p.on("pageerror", (e) => logs.errors.push(String(e)));
  };
  ctx.on("page", hook);
  ctx.pages().forEach(hook);
  // English LTR for stable selectors (only when the profile has no saved preference yet).
  await ctx.addInitScript((p) => {
    try {
      if (!localStorage.getItem("planexa.local.prefs")) localStorage.setItem("planexa.local.prefs", JSON.stringify(p));
    } catch {}
  }, prefs);
  return { ctx, logs, version: ctx.browser()?.version?.() ?? "persistent" };
}

export const results = [];
export function record(id, name, pass, detail) {
  results.push({ id, name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${id} ${name} :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 900));
}
export function save(name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE, name), JSON.stringify(results, null, 2));
}

// ---- raw IndexedDB reads (independent of the app's own code) ----
export async function readDb(page, name = "planexa-local-device") {
  return page.evaluate(async (dbName) => {
    const open = () =>
      new Promise((res, rej) => {
        const r = indexedDB.open(dbName);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    const db = await open();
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
export async function waitShell(page) {
  await page.waitForSelector("#main-content", { timeout: 20000 });
}
export async function controlled(page) {
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 30000 });
}
export async function createViaUi(page, title) {
  await page.goto(`${BASE}/local/personal/tasks/create`);
  await waitShell(page);
  await page.getByLabel("Title").first().fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  await page.waitForFunction((t) => document.body.innerText.includes(t) || /added (to|without)/i.test(document.body.innerText), title, { timeout: 15000 });
}

/** Polls the raw IndexedDB until `pred(db)` holds (async checks cannot go through waitForFunction). */
export async function pollDb(page, pred, timeout = 8000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await readDb(page);
    if (pred(last)) return last;
    await sleep(100);
  }
  return last;
}
