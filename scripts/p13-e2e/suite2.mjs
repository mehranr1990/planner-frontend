// P13 acceptance suite 2: Version A -> Version B (new SW, Dexie v1 -> v2) with pending data, a dirty form and old tabs.
// usage: node scripts/p13-e2e/suite2.mjs <chromium|firefox|webkit>
import fs from "node:fs";
import path from "node:path";
import { BASE, NET_ERR, PROFILES, launch, startServer, stopServer, readDb, pollDb, waitShell, controlled, createViaUi, record, save, results, sleep } from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const U = (p = "") => `${BASE}/local/personal/tasks${p}`;
fs.rmSync(path.join(PROFILES, engine), { recursive: true, force: true });

const bootId = (page) => page.evaluate(() => window.__planexaBootId);
const body = (page) => page.evaluate(() => document.body.innerText);

const pidA = await startServer("A");
let { ctx, logs } = await launch(engine, "upd");
const tab1 = await ctx.newPage(); // old tab: stays on Version A, idle
await tab1.goto(U("?tab=all"));
await waitShell(tab1);
await tab1.reload();
await waitShell(tab1);
await controlled(tab1);
await createViaUi(tab1, "pending-1");
await createViaUi(tab1, "pending-2");
await tab1.goto(U("?tab=all"));
await waitShell(tab1);
const seeded = await readDb(tab1);
record("U0", "Version A seeded: 2 tasks, 2 pending outbox creates, raw IDB version 10 (schema v1 only), no schemaLog", seeded.tasks.length === 2 && seeded.outbox.length === 2 && seeded.version === 10 && !seeded.stores.includes("schemaLog"), { tasks: seeded.tasks.length, outbox: seeded.outbox.length, idbVersion: seeded.version, stores: seeded.stores });
await tab1.goto(U("/create"));
await waitShell(tab1);
await tab1.getByLabel("Title").first().waitFor();
const bootT1 = await bootId(tab1);

const tab2 = await ctx.newPage(); // the editing tab: unsaved form
await tab2.goto(U("/create"));
await waitShell(tab2);
await tab2.getByLabel("Title").first().fill("UNSAVED-DURING-UPDATE");
await pollDb(tab2, (d) => d.drafts.length === 1);
const bootT2 = await bootId(tab2);
// a second editing tab with its own, different unsaved draft (must stay independent through the whole update)
const tab5 = await ctx.newPage();
await tab5.goto(U("/create"));
await waitShell(tab5);
await tab5.getByLabel("Title").first().fill("OTHER-TAB-DRAFT");
await pollDb(tab5, (d) => d.drafts.length === 2);

// ---- deploy Version B
stopServer();
await sleep(500);
const pidB = await startServer("B");
record("U1", "Version B deployed on the same origin (A stopped, B started; asset set and content hash differ)", pidA !== pidB, { pidA, pidB });
await tab1.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
await tab1.getByRole("button", { name: "Update" }).waitFor({ timeout: 30000 });
await tab2.getByRole("button", { name: "Update" }).waitFor({ timeout: 30000 });
const verA = await tab1.evaluate(async () => document.body.innerText.match(/1\.0\.0-[AB] · [0-9a-f]{8}/)?.[0]);
record("U2", "update detected; explicit Update/Later in every tab; nothing reloaded or switched", (await bootId(tab1)) === bootT1 && (await bootId(tab2)) === bootT2 && /1\.0\.0-A/.test(verA ?? ""), { verA, banner: (await body(tab1)).match(/[^\n]*(version|ready)[^\n]*/i)?.[0] });

// Later: no reload, banner gone, a NEW tab is still served version A
await tab1.getByRole("button", { name: "Later" }).click();
await sleep(1500);
const tab3 = await ctx.newPage();
await tab3.goto(U("?tab=all"));
await waitShell(tab3);
const v3 = await tab3.evaluate(() => document.body.innerText.match(/1\.0\.0-[AB] · [0-9a-f]{8}/)?.[0]);
record("U3", "Later: tab 1 keeps running A without reload; a newly opened tab is still served A by the controlling worker", (await bootId(tab1)) === bootT1 && (await tab1.getByRole("button", { name: "Update" }).count()) === 0 && /1\.0\.0-A/.test(v3 ?? ""), { v3 });
await tab3.close();

// lazy chunk of the old version while the server only has B
const tab4 = await ctx.newPage();
await tab4.goto(U("/create")); // hard load of an A document + its lazy screen chunk from the SW cache
await waitShell(tab4);
await tab4.getByLabel("Title").first().waitFor({ timeout: 15000 });
const nopre = logs.console.filter((l) => /NOT precached/.test(l));
const v4 = await tab4.evaluate(() => document.body.innerText.match(/1\.0\.0-[AB]/)?.[0]);
record("U4", "while the server only has B, a hard-loaded A document opens a screen it never loaded before: served from the retained A cache, nothing missed", v4 === "1.0.0-A" && nopre.length === 0, { v4, nopre });
await tab4.close();

// Update in the EDITING tab (dirty form): draft persisted first, tab reloads into B, form restored
await tab2.getByRole("button", { name: "Update" }).click();
await tab2.waitForFunction((b) => window.__planexaBootId && window.__planexaBootId !== b, bootT2, { timeout: 40000 }); // the document really reloaded
await waitShell(tab2);
await tab2.waitForFunction(() => /1\.0\.0-B/.test(document.body.innerText), null, { timeout: 20000 });
await tab2.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "UNSAVED-DURING-UPDATE"), null, { timeout: 10000 }).catch(() => {});
const restored = await tab2.getByLabel("Title").first().inputValue();
record("U5", "Update chosen with an unsaved form: tab reloaded into B and the form content is restored exactly", restored === "UNSAVED-DURING-UPDATE" && (await bootId(tab2)) !== bootT2, { restored });

const after = await readDb(tab2);
record("U6", "records + pending outbox preserved across the schema upgrade; schemaLog written once; raw IDB version 20; draft kept", after.tasks.length === 2 && after.outbox.length === 2 && after.outbox.every((o) => o.status === "pending") && JSON.stringify(after.tasks.map((t) => [t.id, t.rev, t.title]).sort()) === JSON.stringify(seeded.tasks.map((t) => [t.id, t.rev, t.title]).sort()) && after.version === 20 && after.schemaLog?.length === 1 && after.drafts.map((d) => d.value?.title).sort().join() === "OTHER-TAB-DRAFT,UNSAVED-DURING-UPDATE", { tasks: after.tasks.length, outbox: after.outbox.length, idbVersion: after.version, schemaLog: after.schemaLog, drafts: after.drafts.length });

// old tab 1: not auto-reloaded; its DB connection was closed by the upgrade -> writes refused, nothing partial
await sleep(1500);
const noticeText = await body(tab1);
const sameBoot = (await bootId(tab1)) === bootT1;
let writeErr = null;
try {
  await tab1.getByLabel("Title").first().fill("WRITE-FROM-OLD-TAB");
  await tab1.getByRole("button", { name: "Create task" }).click();
  await sleep(1500);
} catch (e) {
  writeErr = String(e);
}
const afterOld = await readDb(tab2);
record("U7", "old tab (A): not reloaded, shows the reload-required notice, and its write after the upgrade is refused with no partial row", sameBoot && /reload required|Reload/i.test(noticeText) && !afterOld.tasks.some((t) => String(t.title).includes("WRITE-FROM-OLD-TAB")) && afterOld.outbox.length === 2, { sameBoot, notice: /reload required/i.test(noticeText), tasks: afterOld.tasks.length, outbox: afterOld.outbox.length, writeErr });
record("U7b", "old tab keeps its unsaved input on screen (not destroyed)", (await tab1.getByLabel("Title").first().inputValue()) === "WRITE-FROM-OLD-TAB", "input retained");

// B writes after upgrade, then offline cold launch of B after restart
await tab2.getByRole("button", { name: "Create task" }).click();
await tab2.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
const pre = await pollDb(tab2, (d) => d.tasks.length === 3 && d.drafts.length === 1);
record("U8", "Version B writes after the upgrade; the restored draft became a task; ONLY that tab's draft was cleared (the other tab's draft remains)", pre.tasks.length === 3 && pre.outbox.length === 3 && pre.drafts.length === 1 && pre.drafts[0].value?.title === "OTHER-TAB-DRAFT", { tasks: pre.tasks.length, outbox: pre.outbox.length, drafts: pre.drafts.length });

stopServer();
await sleep(600);
await ctx.close();
({ ctx, logs } = await launch(engine, "upd"));
await ctx.setOffline(true);
const t4 = await ctx.newPage();
await t4.goto(U("?tab=all"));
await waitShell(t4);
await t4.waitForFunction(() => document.body.innerText.includes("UNSAVED-DURING-UPDATE"), null, { timeout: 15000 }).catch(() => {});
const txt = await body(t4);
const ver4 = txt.match(/1\.0\.0-[AB] · [0-9a-f]{8}/)?.[0];
const idb4 = await readDb(t4);
record("U9", "after browser restart with the server down, Version B cold-launches offline with every record and pending change", /1\.0\.0-B/.test(ver4 ?? "") && txt.includes("UNSAVED-DURING-UPDATE") && idb4.tasks.length === 3 && idb4.outbox.length === 3, { ver4, tasks: idb4.tasks.length, outbox: idb4.outbox.length });
const apiish = logs.requests.filter((r) => /\/api\/|get-session|\/auth\//.test(r));
record("U10", "no API/session request after the update", apiish.length === 0, apiish);
await ctx.close();
save(`suite2-${engine}.json`);
const failed = results.filter((r) => !r.pass);
console.log(`DONE ${engine}: ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
