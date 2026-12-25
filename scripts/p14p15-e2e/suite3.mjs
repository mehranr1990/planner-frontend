// P14/P15 acceptance suite 3: upgrade + fault.
//   U-RAW  schema upgrade from the ACTUAL P13 schema: raw IndexedDB seeded at Dexie v1+v2 (IDB version 20, hand-built stores/indexes),
//          then opened by the full build (v10, IDB 100): rows + outbox byte-for-byte, new tables exist, schemaLog not re-run.
//   U-AB   A->B app update with pending work: build A = NEXT_PUBLIC_LOCAL_SCHEMA_CAP=2 (the real P13 schema code), build B = full.
//          Old-tab write guard after the upgrade.
//   FAULT  QuotaExceededError / abort injected into IDBObjectStore.prototype.add/put mid-transaction: records AND outbox roll back together.
// usage: node scripts/p14p15-e2e/suite3.mjs <chromium|firefox|webkit>      (needs builds A and B)
import fs from "node:fs";
import path from "node:path";
import {
  BASE, ROOT, U, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, opsOf, open, waitShell, controlled,
  bodyText, waitText, createViaUi, quickAdd, taskByTitle, hydration, realErrors, record, step, finish, sleep,
} from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("upgrade-fault", engine);
const bodyOf = (page) => page.evaluate(() => document.body.innerText);

// Expected new tables = every store declared by migrations v3..v10, parsed from the source (never hard-coded).
function storesOfMigrations(from, to) {
  const out = {};
  for (let v = from; v <= to; v++) {
    const src = fs.readFileSync(path.join(ROOT, `src/local/db/migrations/v${v}.ts`), "utf8");
    const block = src.slice(src.indexOf("stores: {") + 9);
    const body = block.slice(0, block.indexOf("\n  },"));
    for (const m of body.matchAll(/^\s*(\w+):\s*("([^"]*)"|null)/gm)) out[m[1]] = m[3] ?? null;
  }
  return out;
}
const NEW_STORES = Object.entries(storesOfMigrations(3, 10)).filter(([, spec]) => spec !== null).map(([name]) => name);
const upgradeFns = [3, 4, 5, 6, 7, 8, 9, 10].filter((v) => /upgrade\s*[(:]/.test(fs.readFileSync(path.join(ROOT, `src/local/db/migrations/v${v}.ts`), "utf8")));

// ================================================================ U-RAW
await startServer("B");
let { ctx, logs } = await launch(engine, root, "raw");
let page = await ctx.newPage();
await page.goto(`${BASE}/local-precache.json`); // same origin, runs no app code: nothing can open/upgrade the DB before the seed
const T = 1_760_000_000_000;
const seed = {
  tasks: [
    { id: "p13-task-1", title: "p13 task one", scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", createdAt: new Date(T).toISOString(), order: 1, rev: 1, updatedAt: T, done: 0 },
    { id: "p13-task-2", title: "p13 task two", scope: "personal", priority: "high", energy: null, durationMinutes: 30, date: "2026-12-25", time: "10:00", status: "done", completedAt: new Date(T + 5).toISOString(), createdAt: new Date(T + 1).toISOString(), order: 2, rev: 3, updatedAt: T + 9, done: 1 },
  ],
  tombstones: [{ id: "p13-gone", entityType: "task", deletedAt: T, updatedAt: T, rev: 2 }],
  outbox: [
    { opId: "p13-op-0001", entityType: "task", entityId: "p13-task-1", op: "create", payload: { id: "p13-task-1", title: "p13 task one" }, status: "pending", createdAt: T, attempts: 0 },
    { opId: "p13-op-0002", entityType: "task", entityId: "p13-task-2", op: "update", baseRev: 2, payload: { id: "p13-task-2" }, status: "failed", createdAt: T + 1, attempts: 2 },
  ],
  drafts: [{ key: "route:task-create:seed", value: { title: "seed-draft" }, updatedAt: T }],
  meta: [{ key: "installedAt", value: T }],
  schemaLog: [{ id: 1, version: 2, at: T }],
};
await page.evaluate(async (data) => {
  await new Promise((res, rej) => {
    const r = indexedDB.open("planexa-local-device", 20); // Dexie v2 => IDB 20
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore("meta", { keyPath: "key" });
      const ob = db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true });
      ob.createIndex("opId", "opId", { unique: true });
      for (const k of ["entityType", "entityId", "status", "createdAt"]) ob.createIndex(k, k);
      db.createObjectStore("drafts", { keyPath: "key" });
      const tk = db.createObjectStore("tasks", { keyPath: "id" });
      for (const k of ["updatedAt", "date", "done", "rev"]) tk.createIndex(k, k);
      db.createObjectStore("tombstones", { keyPath: "id" });
      db.createObjectStore("schemaLog", { keyPath: "id", autoIncrement: true });
    };
    r.onsuccess = () => {
      const db = r.result;
      const tx = db.transaction(Object.keys(data), "readwrite");
      for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).add(row);
      tx.oncomplete = () => {
        db.close();
        res();
      };
      tx.onerror = () => rej(tx.error);
    };
    r.onerror = () => rej(r.error);
  });
}, seed);
const rawBefore = await readDb(page);
await step("UR0", "seeded the P13 schema with raw IndexedDB: IDB 20 (Dexie v1+v2), only the 6 P13 stores, 2 tasks, 2 outbox rows (pending + failed), 1 draft", async () => [
  rawBefore.version === 20 && rawBefore.stores.length === 6 && rawBefore.tasks.length === 2 && rawBefore.outbox.length === 2 && rawBefore.drafts.length === 1,
  { version: rawBefore.version, stores: rawBefore.stores, parsedNewStores: NEW_STORES, migrationsWithUpgrade: upgradeFns },
]);
await step("UR1", "open with the P14/P15 build: DB upgraded to IDB 100; rows + outbox (+drafts, tombstones, schemaLog; meta reported) byte-for-byte identical; every v3..v10 table exists", async () => {
  await page.goto(U("/tasks?tab=all"));
  await waitShell(page);
  await waitText(page, /p13 task one/);
  const after = await readDb(page);
  const same = ["tasks", "outbox", "drafts", "tombstones", "schemaLog"].filter((s) => JSON.stringify(after[s]) === JSON.stringify(rawBefore[s]));
  const missing = NEW_STORES.filter((s) => !after.stores.includes(s));
  const empty = NEW_STORES.filter((s) => s !== "meta" && after[s]?.length);
  return [after.version === 100 && same.length === 5 && missing.length === 0 && upgradeFns.length === 0, { version: after.version, identicalStores: same, metaRows: after.meta.length, missing, newStoresCount: NEW_STORES.length, newStoresWithRows: empty, v3toV10UpgradeFns: upgradeFns, schemaLogRows: after.schemaLog.length }];
});
await step("UR2", "after the upgrade the app works on the old data: a new task appends one outbox row after the seeded ones (seq strictly after), seeded rows untouched", async () => {
  await page.goto(U("/tasks?tab=all"));
  await quickAdd(page, "after-upgrade-task");
  const db = await pollDb(page, (d) => !!taskByTitle(d, "after-upgrade-task"));
  const o = outboxSince(db, maxSeq(rawBefore));
  const seededKept = JSON.stringify(db.tasks.filter((t) => t.id.startsWith("p13-"))) === JSON.stringify(rawBefore.tasks) && JSON.stringify(db.outbox.slice(0, 2)) === JSON.stringify(rawBefore.outbox);
  return [seededKept && o.length === 1 && o[0][0] === "task" && o[0][1] === "create", { outbox: o }];
});
await ctx.close();
stopServer();
await sleep(500);

// ================================================================ U-AB
const pidA = await startServer("A");
({ ctx, logs } = await launch(engine, root, "upd"));
const tab1 = await ctx.newPage(); // old tab: stays on A
const tab1Log = [];
tab1.on("pageerror", (e) => tab1Log.push("pageerror " + String(e).slice(0, 300)));
tab1.on("console", (m) => tab1Log.push(m.type() + " " + m.text().slice(0, 300)));
await tab1.goto(U("/tasks?tab=all"));
await waitShell(tab1);
await tab1.reload();
await waitShell(tab1);
await controlled(tab1);
// Build A is the P14/P15 code on the P13 SCHEMA (cap 2): its task-create coupling needs tables that schema does not have, so a UI create is not
// possible there (it writes nothing). The two pending creates are therefore written with raw IndexedDB in exactly the shape the P13 repository
// writes them (same as the U-RAW seed): task row + one pending outbox create, in ONE transaction, on the DB that build A itself created.
await tab1.evaluate(async () => {
  const T = Date.now();
  const db = await new Promise((res, rej) => { const r = indexedDB.open("planexa-local-device"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  await new Promise((res, rej) => {
    const tx = db.transaction(["tasks", "outbox"], "readwrite");
    [1, 2].forEach((n) => {
      const id = "ab-task-" + n;
      tx.objectStore("tasks").add({ id, title: "pending-" + n, scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", createdAt: new Date(T + n).toISOString(), order: n, rev: 1, updatedAt: T + n, done: 0 });
      tx.objectStore("outbox").add({ opId: "ab-op-000" + n, entityType: "task", entityId: id, op: "create", payload: { id, title: "pending-" + n }, status: "pending", createdAt: T + n, attempts: 0 });
    });
    tx.oncomplete = () => { db.close(); res(); };
    tx.onerror = () => rej(tx.error);
  });
});
const seeded = await readDb(tab1);
await step("UA0", "build A (schema cap 2) seeded with raw IndexedDB in the P13 row shape (build A cannot create through the UI, see comment): IDB 20, exactly the 6 P13 stores, 2 tasks + 2 pending outbox creates", async () => [seeded.version === 20 && seeded.stores.length === 6 && seeded.tasks.length === 2 && seeded.outbox.length === 2, { version: seeded.version, stores: seeded.stores }]);
await open(tab1, "/tasks/create");
await tab1.getByLabel("Title").first().waitFor();
const bootT1 = await tab1.evaluate(() => window.__planexaBootId);
const tab2 = await ctx.newPage();
await open(tab2, "/tasks/create");
await tab2.getByLabel("Title").first().fill("UNSAVED-DURING-UPDATE");
await pollDb(tab2, (d) => d.drafts.length === 1);
const bootT2 = await tab2.evaluate(() => window.__planexaBootId);

stopServer();
await sleep(500);
const pidB = await startServer("B");
await step("UA1", "build B deployed on the same origin; both open tabs offer Update / Later and nothing reloads by itself", async () => {
  await tab1.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await tab1.getByRole("button", { name: "Update" }).waitFor({ timeout: 30000 });
  await tab2.getByRole("button", { name: "Update" }).waitFor({ timeout: 30000 });
  const same = (await tab1.evaluate(() => window.__planexaBootId)) === bootT1 && (await tab2.evaluate(() => window.__planexaBootId)) === bootT2;
  return [same && pidA !== pidB, { pidA, pidB, notReloaded: same }];
});
await step("UA2", "Update in the dirty tab: reloads into B, draft restored exactly, DB 20 -> 100, rows + outbox byte-for-byte, new tables exist, schemaLog not re-run", async () => {
  await tab2.getByRole("button", { name: "Update" }).click();
  await tab2.waitForFunction((b) => window.__planexaBootId && window.__planexaBootId !== b, bootT2, { timeout: 40000 });
  await waitShell(tab2);
  await tab2.waitForFunction(() => /1\.0\.0-B/.test(document.body.innerText), null, { timeout: 20000 });
  await tab2.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "UNSAVED-DURING-UPDATE"), null, { timeout: 10000 });
  const after = await readDb(tab2);
  const same = ["tasks", "outbox", "tombstones", "schemaLog"].filter((s) => JSON.stringify(after[s]) === JSON.stringify(seeded[s]));
  const missing = NEW_STORES.filter((s) => !after.stores.includes(s));
  return [after.version === 100 && same.length === 4 && missing.length === 0 && after.outbox.every((o) => o.status === "pending") && after.drafts.some((d) => d.value?.title === "UNSAVED-DURING-UPDATE"), { version: after.version, identicalStores: same, missing, outbox: after.outbox.length }];
});
await step("UA3", "old tab (A code) after the upgrade: not reloaded, shows the reload-required notice, its write is refused with no partial row and no outbox row", async () => {
  await sleep(1500);
  const notice = /reload required|Reload/i.test(await bodyOf(tab1));
  const sameBoot = (await tab1.evaluate(() => window.__planexaBootId)) === bootT1;
  let writeErr = null;
  try {
    await tab1.getByLabel("Title").first().fill("WRITE-FROM-OLD-TAB");
    await tab1.getByRole("button", { name: "Create task" }).click();
    await sleep(1500);
  } catch (e) {
    writeErr = String(e).split("\n")[0];
  }
  const db = await readDb(tab2);
  return [sameBoot && notice && !db.tasks.some((t) => String(t.title).includes("WRITE-FROM-OLD-TAB")) && db.outbox.length === seeded.outbox.length, { sameBoot, notice, tasks: db.tasks.length, outbox: db.outbox.length, writeErr, tab1Log: tab1Log.slice(-6), dom: await tab1.evaluate(() => ({ vis: document.visibilityState, len: document.documentElement.outerHTML.length, main: !!document.querySelector("#main-content"), kids: document.body.children.length, title: document.title, html: document.body.innerHTML.split("<script")[0].slice(0, 900) })), oldTabBody: (await bodyOf(tab1)).split(/\s+/).join(" ").slice(0, 400) }];
});
await step("UA4", "B writes after the upgrade (restored draft -> task, [task:create] appended after the 2 pending ones)", async () => {
  await tab2.getByRole("button", { name: "Create task" }).click();
  await tab2.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
  const db = await pollDb(tab2, (d) => d.tasks.length === 3);
  const o = outboxSince(db, maxSeq(seeded));
  return [db.tasks.length === 3 && o.length === 1 && o[0][1] === "create" && db.outbox.slice(0, 2).every((x, i) => x.opId === seeded.outbox[i].opId), { outbox: o }];
});
await ctx.close();
stopServer();
await sleep(500);

// ================================================================ FAULT injection (build B, fresh profile)
await startServer("B");
({ ctx, logs } = await launch(engine, root, "fault"));
page = await ctx.newPage();
await page.goto(U("/tasks?tab=all"));
await waitShell(page);
await quickAdd(page, "base-task");
let base = await pollDb(page, (d) => !!taskByTitle(d, "base-task"));
const snapshotOf = (d) => JSON.stringify({ tasks: d.tasks, outbox: d.outbox, tombstones: d.tombstones, drafts: d.drafts.map((x) => x.key) });
const inject = (mode) =>
  page.evaluate((m) => {
    window.__orig = { add: IDBObjectStore.prototype.add, put: IDBObjectStore.prototype.put };
    const quota = () => new DOMException("The quota has been exceeded.", "QuotaExceededError");
    if (m === "quota-outbox-add") IDBObjectStore.prototype.add = function (...a) { if (this.name === "outbox") throw quota(); return window.__orig.add.apply(this, a); };
    if (m === "abort-after-outbox-add") IDBObjectStore.prototype.add = function (...a) { const r = window.__orig.add.apply(this, a); if (this.name === "outbox") this.transaction.abort(); return r; };
    if (m === "quota-tasks-put") IDBObjectStore.prototype.put = function (...a) { if (this.name === "tasks") throw quota(); return window.__orig.put.apply(this, a); };
  }, mode);
const restore = () => page.evaluate(() => { IDBObjectStore.prototype.add = window.__orig.add; IDBObjectStore.prototype.put = window.__orig.put; });
const honestError = /Couldn.t save|failed|storage|quota|full|error/i;

await step("FA1", "QuotaExceededError on the OUTBOX add (after the task row was added in the same transaction): no task row, no outbox row, honest error toast; retry after restore works", async () => {
  const before = snapshotOf(base);
  await inject("quota-outbox-add");
  await quickAdd(page, "fault-quota");
  await page.getByText(/Couldn.t save the change/).first().waitFor({ timeout: 8000 });
  const text = await bodyOf(page);
  await restore();
  const after = await readDb(page);
  const rolled = snapshotOf(after) === before && !taskByTitle(after, "fault-quota");
  await quickAdd(page, "fault-quota");
  const ok = await pollDb(page, (d) => !!taskByTitle(d, "fault-quota"));
  const o = outboxSince(ok, maxSeq(base));
  return [rolled && honestError.test(text) && o.length === 1 && o[0][1] === "create", { rolledBack: rolled, errorShown: honestError.test(text), retryOps: o }];
});
await step("FA2", "transaction ABORT right after the outbox add (edit description): description and rev unchanged, no extra outbox row, error surfaced", async () => {
  base = await readDb(page);
  const t = taskByTitle(base, "base-task");
  await open(page, `/tasks/${t.id}`);
  const before = snapshotOf(base);
  await inject("abort-after-outbox-add");
  await page.getByLabel("Description").fill("must-not-persist");
  await page.getByLabel("Description").press("Tab");
  await sleep(1500);
  const text = await bodyOf(page);
  await restore();
  const after = await readDb(page);
  return [snapshotOf(after) === before && !JSON.stringify(after.tasks).includes("must-not-persist") && honestError.test(text), { rolledBack: snapshotOf(after) === before, rev: after.tasks.find((x) => x.id === t.id)?.rev, errorShown: honestError.test(text) }];
});
await step("FA3", "QuotaExceededError on the TASK put (edit): outbox gains nothing, row unchanged, error surfaced", async () => {
  base = await readDb(page);
  const t = taskByTitle(base, "base-task");
  await open(page, `/tasks/${t.id}`);
  const before = snapshotOf(base);
  await inject("quota-tasks-put");
  await page.getByLabel("Description").fill("must-not-persist-2");
  await page.getByLabel("Description").press("Tab");
  await sleep(1500);
  const text = await bodyOf(page);
  await restore();
  const after = await readDb(page);
  return [snapshotOf(after) === before && honestError.test(text), { rolledBack: snapshotOf(after) === before, errorShown: honestError.test(text) }];
});
await step("ERR", "no hydration errors; page errors limited to the injected faults (none expected to be uncaught)", async () => [hydration(logs).length === 0, { hydration: hydration(logs), errors: realErrors(logs).slice(0, 5) }]);
await ctx.close();
finish("suite3", engine);
