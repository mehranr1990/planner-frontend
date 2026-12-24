// P13 acceptance suite 1 (Version A): online preparation -> Next unavailable -> offline behaviour.
// usage: node scripts/p13-e2e/suite1.mjs <chromium|firefox|webkit>
import fs from "node:fs";
import path from "node:path";
import { BASE, ENGINES, pollDb, NET_ERR, PROFILES, ROOT, launch, startServer, stopServer, serverUp, readDb, waitShell, controlled, createViaUi, record, save, sleep } from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const U = (p = "") => `${BASE}/local/personal/tasks${p}`;
fs.rmSync(path.join(PROFILES, engine), { recursive: true, force: true });

const pid = await startServer("A");
console.log(engine, "server A pid", pid);
let { ctx, logs, version } = await launch(engine, "main");
console.log("browser", engine, version);
const precache = await (await fetch(`${BASE}/local-precache.json`)).json();
let page = await ctx.newPage();

// ---------- online preparation
await page.goto(U());
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
const hydration = () => [...logs.console, ...logs.errors].filter((l) => /hydrat|did not match|Minified React error|\b(418|419|423|425)\b/i.test(l));
record("P0", "first install needs host: shell + SW controlled after online load; no hydration error", hydration().length === 0, { hydration: hydration(), precacheAssets: precache.assets.length });

await page.waitForFunction(
  async (n) => {
    const keys = await caches.keys();
    const mine = keys.filter((k) => k.startsWith("local-") && k !== "local-meta");
    if (!mine.length) return false;
    return (await (await caches.open(mine[0])).keys()).length >= n;
  },
  precache.assets.length,
  { timeout: 60000 },
);
const cacheInfo = await page.evaluate(async () => {
  const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
  return { keys, entries: (await (await caches.open(keys[0])).keys()).length };
});
record("P1", "precache complete (only local assets, far below the whole static dir)", cacheInfo.entries >= precache.assets.length && cacheInfo.entries < 120, { ...cacheInfo, expected: precache.assets.length });

// create through the real create screen
await createViaUi(page, "alpha-online");
let db = await readDb(page);
const alpha = db.tasks.find((t) => t.title === "alpha-online" || t.title?.toString().includes("alpha-online"));
record("DB1", "task created via the real screen: exact row + exactly one outbox create", !!alpha && alpha.rev === 1 && db.outbox.length === 1 && db.outbox[0].op === "create" && db.outbox[0].entityId === alpha.id && db.outbox[0].status === "pending", { task: alpha && { id: alpha.id, rev: alpha.rev, title: alpha.title }, outbox: db.outbox.map((o) => [o.op, o.entityId, o.status]) });
record("DB1b", "profile DB identity: planexa-local-device at schema version >= 10 (dexie)", db.version >= 10 && db.stores.includes("outbox") && db.stores.includes("drafts"), { version: db.version, stores: db.stores });

// ---------- unsaved form: soft navigation away and back, then hard reload
await page.goto(`${BASE}/local/personal/tasks/create`);
await waitShell(page);
await page.getByLabel("Title").first().fill("DRAFT-keep-me");
await page.evaluate(() => (window.__marker = "same-document"));
await sleep(50); // leave immediately: inside the debounce window on purpose (the unmount flush must save it)
await page.getByRole("link", { name: /^tasks$/i }).first().click().catch(() => {});
await page.waitForURL(/\/local\/personal\/tasks\/?$/, { timeout: 8000 }).catch(() => {});
const marker1 = await page.evaluate(() => window.__marker ?? null);
await page.goBack();
await page.getByLabel("Title").first().waitFor();
await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "DRAFT-keep-me"), null, { timeout: 5000 }).catch(() => {});
const restoredSoft = await page.getByLabel("Title").first().inputValue();
record("F1", "unsaved form survives in-app navigation away and back (no document reload) with exact value", marker1 === "same-document" && restoredSoft === "DRAFT-keep-me", { marker1, restoredSoft });
await page.reload();
await page.getByLabel("Title").first().waitFor();
await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "DRAFT-keep-me"), null, { timeout: 5000 }).catch(() => {});
const restoredHard = await page.getByLabel("Title").first().inputValue();
const draftRow = (await pollDb(page, (d) => d.drafts.length === 1)).drafts;
record("F2", "unsaved form survives a hard reload (restored from the durable draft)", restoredHard === "DRAFT-keep-me" && draftRow.length === 1, { restoredHard, drafts: draftRow.map((d) => d.key) });
// submit: draft must be cleared
await page.getByRole("button", { name: "Create task" }).click();
await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
await sleep(700);
const after = await readDb(page);
record("F3", "successful create clears the draft; two tasks, two outbox creates", after.drafts.length === 0 && after.tasks.length === 2 && after.outbox.length === 2, { drafts: after.drafts.length, tasks: after.tasks.length, outbox: after.outbox.length });

// ---------- online regression: the online app is untouched
const online = await ctx.newPage();
const resp = await online.goto(`${BASE}/personal/tasks`);
await online.waitForLoadState("domcontentloaded");
const onlineHtml = await online.evaluate(() => ({ id: !!document.querySelector("#main-content") || !!document.querySelector("main"), hasLocalProbe: !!window.__planexaBootId, lang: document.documentElement.lang }));
record("R1", "online /personal/tasks is still the online tree (no local takeover by default), HTTP 200", resp.status() === 200 && !onlineHtml.hasLocalProbe, onlineHtml);
const signin = await online.goto(`${BASE}/sign-in`);
record("R2", "online /sign-in renders (HTTP 200)", signin.status() === 200, signin.status());
await online.close();

// ---------- Next unavailable + browser offline
const taskIds = after.tasks.map((t) => t.id);
stopServer();
await sleep(600);
record("OFF0", "Next server stopped (connection refused); no Backend exists in this stack", !(await serverUp()), `pid ${pid} killed`);
await ctx.setOffline(true);
logs.requests.length = 0;
logs.failed.length = 0;
logs.console.length = 0;

// session expiry / API outage: an expired session cookie must not put a login wall in front of local use
await ctx.addCookies([{ name: "better-auth.session_token", value: "expired-token", url: BASE, expires: Math.floor(Date.now() / 1000) - 3600 }, { name: "better-auth.session_token", value: "revoked", url: BASE }]);
await page.goto(U("?tab=all"));
await waitShell(page);
await page.waitForFunction(() => document.body.innerText.includes("alpha-online") && document.body.innerText.includes("DRAFT-keep-me"), null, { timeout: 15000 }).catch(() => {});
const listText = await page.evaluate(() => document.body.innerText);
record("S6", "expired/revoked session cookie + dead API: still on the local URL, no sign-in redirect", new URL(page.url()).pathname.startsWith("/local/personal/tasks") && !/sign-in/i.test(page.url()), page.url());
record("C1", "cold refresh offline: list shows both persisted tasks", listText.includes("alpha-online") && listText.includes("DRAFT-keep-me"), listText.slice(0, 200));

await page.goto(U(`/${taskIds[0]}`));
await waitShell(page);
await page.waitForFunction((ts) => ts.some((t) => document.body.innerText.includes(t)), ["alpha-online", "DRAFT-keep-me"], { timeout: 15000 }).catch(() => {});
const detail = await page.evaluate(() => document.body.innerText);
record("C2", "direct URL to a locally created task offline renders its detail", detail.includes("alpha-online") || detail.includes("DRAFT-keep-me"), detail.slice(0, 200));

await page.goto(U("/zzz-arbitrary-id-12345"));
await waitShell(page);
await sleep(800);
const arb = await page.evaluate(() => ({ text: document.body.innerText.slice(0, 160), shell: !!document.querySelector("#main-content") }));
arb.errors = logs.errors.slice(0, 3);
record("C3", "arbitrary unknown id offline boots the shell (client not-found, no crash; WebKit-reported next/link prefetch rejections for online-page links and page-teardown Cache API noise are ignored; see matrix finding 2)", arb.shell && logs.errors.filter((e) => !/Cache API operation failed: Context is stopped|Fetch API cannot load .*[?&]_rsc=/.test(e)).length === 0, arb);

await createViaUi(page, "beta-offline");
await sleep(500);
db = await readDb(page);
const beta = db.tasks.find((t) => String(t.title).includes("beta-offline"));
record("C4", "task created while Next is down: persisted with exact outbox row", !!beta && db.outbox.filter((o) => o.entityId === beta.id && o.op === "create" && o.status === "pending").length === 1 && db.outbox.length === 3, { beta: beta && beta.id, outbox: db.outbox.length });
await page.goto(U(`/${beta.id}`));
await waitShell(page);
await page.waitForFunction(() => document.body.innerText.includes("beta-offline"), null, { timeout: 10000 });
record("C5", "offline-created record opened by its local URL after a hard load", true, beta.id);

// in-app navigation keeps the document
await page.goto(U());
await waitShell(page);
await page.evaluate(() => (window.__marker = "same-document"));
await page.getByRole("link", { name: /new task|create/i }).first().click().catch(() => {});
await sleep(800);
const nav = await page.evaluate(() => ({ marker: window.__marker ?? null, path: location.pathname }));
record("N1", "in-app navigation offline keeps the same document (no hard reload)", nav.marker === "same-document", nav);

// requests
const apiish = logs.requests.filter((r) => /\/api\/|get-session|\/auth\/|sign-in/.test(r));
const staticMiss = logs.console.filter((l) => /NOT precached/.test(l));
const failedStatic = logs.failed.filter((f) => /_next\/static|local-precache|manifest|icons|favicon/.test(f) && !/_rsc/.test(f));
record("N2", "no login/session/API request during local use; no static asset missed the precache", apiish.length === 0 && staticMiss.length === 0 && failedStatic.length === 0, { apiish, staticMiss, failedStatic: failedStatic.slice(0, 5), requests: logs.requests.length });

// multi-tab: both tabs write; nothing lost
const page2 = await ctx.newPage();
await createViaUi(page2, "gamma-tab2");
await createViaUi(page, "delta-tab1");
await sleep(400);
db = await readDb(page);
const titles = db.tasks.map((t) => String(t.title)).sort();
record("T1", "two tabs both create: all records and outbox rows present (no lost update)", ["alpha-online", "DRAFT-keep-me", "beta-offline", "gamma-tab2", "delta-tab1"].every((x) => titles.some((t) => t.includes(x))) && db.outbox.length === db.tasks.length, { titles, outbox: db.outbox.length });
await page2.goto(U("?tab=all"));
await waitShell(page2);
await page2.waitForFunction(() => document.body.innerText.includes("delta-tab1"), null, { timeout: 15000 }).catch(() => {});
const t2text = await page2.evaluate(() => document.body.innerText);
record("T2", "second tab lists every task after load", ["alpha-online", "beta-offline", "gamma-tab2", "delta-tab1"].every((x) => t2text.includes(x)), t2text.length);
await page2.close();
const finalDb = await readDb(page);

// browser restart, server still down
await ctx.close();
({ ctx, logs } = await launch(engine, "main"));
await ctx.setOffline(true);
page = await ctx.newPage();
await page.goto(U(`/${beta.id}`));
await waitShell(page);
await page.waitForFunction(() => document.body.innerText.includes("beta-offline"), null, { timeout: 15000 });
const afterRestart = await readDb(page);
record("RS1", "after full browser restart with the server still down: cold launch to a local record; DB identical", JSON.stringify(afterRestart.tasks.map((t) => [t.id, t.rev, t.title]).sort()) === JSON.stringify(finalDb.tasks.map((t) => [t.id, t.rev, t.title]).sort()) && afterRestart.outbox.length === finalDb.outbox.length, { tasks: afterRestart.tasks.length, outbox: afterRestart.outbox.length });

// negative controls
await page.evaluate(async () => {
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
  for (const k of await caches.keys()) await caches.delete(k);
});
let err1 = null;
// A URL never visited before: no HTTP cache entry can answer it, so only the service worker could have.
const unseen = U(`/never-visited-${Date.now()}`);
try {
  await page.goto(unseen, { timeout: 8000 });
  await page.waitForSelector("#main-content", { timeout: 3000 });
} catch (e) {
  err1 = String(e);
}
// WebKit reports an offline refusal as "internal error"; any failure other than a timeout proves the page was not served.
record("NEG1", "negative control: SW + caches removed, a never-visited local URL fails offline with a load error (not a timeout)", err1 !== null && !/Timeout/i.test(err1) && (NET_ERR.test(err1) || /internal error/i.test(err1)), err1?.split("\n")[0]);
await ctx.close();
({ ctx, logs } = await launch(engine, "fresh"));
page = await ctx.newPage();
let err2 = null;
try {
  await page.goto(U(), { timeout: 8000 });
} catch (e) {
  err2 = String(e);
}
record("NEG2", "negative control: fresh profile, host down: first-ever install impossible (network error)", err2 !== null && NET_ERR.test(err2), err2?.split("\n")[0]);
await ctx.close();
save(`suite1-${engine}.json`);
const failed = (await import("./lib.mjs")).results.filter((r) => !r.pass);
console.log(`DONE ${engine}: ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
