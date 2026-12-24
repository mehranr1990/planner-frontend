// P13 acceptance round 2 (targeted): per-tab drafts, and account A -> B -> A isolation (profile DBs + Focus storage).
// Needs a build with NEXT_PUBLIC_P13_TEST_HOOKS=1 (window.__p13). usage: node scripts/p13-e2e/suite3.mjs <engine>
import fs from "node:fs";
import path from "node:path";
import { BASE, PROFILES, launch, startServer, stopServer, readDb, pollDb, waitShell, controlled, createViaUi, record, save, results, sleep } from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const U = (p = "") => `${BASE}/local/personal/tasks${p}`;
fs.rmSync(path.join(PROFILES, engine), { recursive: true, force: true });

await startServer("A");
let { ctx, logs } = await launch(engine, "round2");
const first = await ctx.newPage();
await first.goto(U());
await waitShell(first);
await first.reload();
await waitShell(first);
await controlled(first);
await first.close();

const openCreate = async () => {
  const p = await ctx.newPage();
  await p.goto(U("/create"));
  await waitShell(p);
  await p.getByLabel("Title").first().waitFor();
  await sleep(400); // the restore/adopt step has finished
  return p;
};
const titleOf = (p) => p.getByLabel("Title").first().inputValue();
const draftRows = async (p) => (await readDb(p)).drafts.map((d) => ({ key: d.key, title: d.value?.title })).sort((a, b) => String(a.title).localeCompare(String(b.title)));

// ---------- D: two tabs, two independent drafts
let tabA = await openCreate();
let tabB = await openCreate();
await tabA.getByLabel("Title").first().fill("DRAFT-A");
await tabB.getByLabel("Title").first().fill("DRAFT-B");
let rows = (await pollDb(tabA, (d) => d.drafts.length === 2)).drafts.map((d) => ({ key: d.key, title: d.value?.title })).sort((a, b) => a.title.localeCompare(b.title));
record("D1", "two tabs typing different drafts: two separate rows, neither overwrote the other", rows.length === 2 && rows[0].title === "DRAFT-A" && rows[1].title === "DRAFT-B" && rows[0].key !== rows[1].key && rows.every((r) => /^route:task-create:.+/.test(r.key)), rows);

await tabA.reload();
await tabB.reload();
await tabA.getByLabel("Title").first().waitFor();
await tabB.getByLabel("Title").first().waitFor();
await sleep(500);
record("D2", "reload (same as the Update reload): each tab restores ITS OWN draft", (await titleOf(tabA)) === "DRAFT-A" && (await titleOf(tabB)) === "DRAFT-B", { a: await titleOf(tabA), b: await titleOf(tabB) });

// ---------- close both tabs, open new ones: each recovers exactly one, none lost, none duplicated
await tabA.close();
await tabB.close();
await sleep(500);
const rowsClosed = await draftRows(await ctx.newPage().then(async (p) => (await p.goto(U()), await waitShell(p), p)));
record("D3a", "closing both tabs keeps both drafts in the database", rowsClosed.length === 2 && rowsClosed.map((r) => r.title).join() === "DRAFT-A,DRAFT-B", rowsClosed);
const recovered = [];
const n1 = await openCreate();
recovered.push(await titleOf(n1));
const n2 = await openCreate();
recovered.push(await titleOf(n2));
const n3 = await openCreate();
recovered.push(await titleOf(n3));
record("D3", "new tabs adopt the closed tabs' drafts one each (both recovered, no duplicates, a third tab starts empty)", recovered.slice(0, 2).sort().join() === "DRAFT-A,DRAFT-B" && recovered[2] === "", recovered);
const rowsAfter = await draftRows(n1);
record("D3b", "adoption MOVES the drafts (still exactly two rows, no copy left behind)", rowsAfter.length === 2, rowsAfter);

// ---------- browser restart: sessionStorage is gone, drafts must still be recoverable
for (const p of [n1, n2, n3]) await p.close().catch(() => {});
await ctx.close();
({ ctx, logs } = await launch(engine, "round2"));
const r1 = await openCreate();
const r2 = await openCreate();
const restartTitles = [await titleOf(r1), await titleOf(r2)].sort();
record("D4", "after a full browser restart both drafts are recovered by new tabs", restartTitles.join() === "DRAFT-A,DRAFT-B", restartTitles);
// a draft submitted from the adopting tab is cleared for good
await r1.getByRole("button", { name: "Create task" }).click();
await r1.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
const afterSubmit = await pollDb(r1, (d) => d.drafts.length === 1);
record("D5", "creating from an adopted draft removes only that draft; the other tab's draft stays", afterSubmit.drafts.length === 1 && afterSubmit.tasks.length === 1, { drafts: afterSubmit.drafts.map((d) => d.value?.title), tasks: afterSubmit.tasks.map((t) => t.title) });
await r1.close();
await r2.close();

// ---------- account isolation A -> B -> A
const page = await ctx.newPage();
await page.goto(U());
await waitShell(page);
await page.waitForFunction(() => !!window.__p13, null, { timeout: 15000 });
const entry = (opId) => ({ opId, day: "2026-12-24", endAt: 1, ms: 1500000, timezone: "Asia/Tehran", cycle: 1, attempts: 0, durable: true });
// a legacy bare-key entry that no account may ever read or send
await page.evaluate((e) => localStorage.setItem("mp-focus-pending-entries", JSON.stringify([e])), entry("legacy-bare"));

const asAccount = async (userId) => {
  await page.evaluate(async (u) => window.__p13.activateAccount(u), userId);
  await page.goto(U("?tab=all"));
  await waitShell(page);
  await page.waitForFunction(() => !!window.__p13);
};
const texts = () => page.evaluate(() => document.body.innerText);

await asAccount("user-a");
await createViaUi(page, "A-task-1");
await page.evaluate((e) => {
  window.__p13.setFocusScope("user-a");
  window.__p13.pendingStore.add([e]);
}, entry("op-a-1"));
const keysA = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("mp-focus")));

await asAccount("user-b");
await page.waitForFunction(() => document.body.innerText.length > 100);
const bList = await texts();
const bFocus = await page.evaluate(() => {
  window.__p13.setFocusScope("user-b");
  return window.__p13.pendingStore.get().map((e) => e.opId);
});
record("AI1", "account B sees none of account A's tasks and none of A's unsent Focus cycles (nor the legacy bare entry)", !bList.includes("A-task-1") && bFocus.length === 0, { bFocus, listHasA: bList.includes("A-task-1") });
await createViaUi(page, "B-task-1");
await page.evaluate((e) => {
  window.__p13.setFocusScope("user-b"); // the scope is per document (the online tree sets it from the session), so set it again after the navigation
  window.__p13.pendingStore.add([e]);
}, entry("op-b-1"));

await asAccount("user-a");
await page.waitForFunction(() => document.body.innerText.includes("A-task-1"), null, { timeout: 15000 });
const aList = await texts();
const aFocus = await page.evaluate(() => {
  window.__p13.setFocusScope("user-a");
  return window.__p13.pendingStore.get().map((e) => e.opId);
});
record("AI2", "back to account A: A's tasks and A's own unsent Focus cycle are back; B's are not visible", aList.includes("A-task-1") && !aList.includes("B-task-1") && aFocus.join() === "op-a-1", { aFocus, hasB: aList.includes("B-task-1") });

const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).sort());
const acctDbs = dbs.filter((n) => /^planexa-local-acct-/.test(n));
const lsAfter = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("mp-focus")).map((k) => [k, localStorage.getItem(k)])));
record("AI3", "separate databases per account; separate Focus storage per account; the legacy bare entry is untouched", acctDbs.length === 2 && !!lsAfter["mp-focus-pending-entries:user-a"] && !!lsAfter["mp-focus-pending-entries:user-b"] && JSON.parse(lsAfter["mp-focus-pending-entries"])[0].opId === "legacy-bare", { dbs, keys: Object.keys(lsAfter), keysA });
const outboxByDb = [];
for (const name of acctDbs) outboxByDb.push([name, (await readDb(page, name)).tasks.map((t) => t.title)]);
const flat = outboxByDb.map(([, t]) => t.join("|")).sort();
record("AI4", "each account database holds only its own tasks", flat.length === 2 && flat.includes("A-task-1") && flat.includes("B-task-1"), outboxByDb);
const apiReq = logs.requests.filter((r) => /\/api\/|get-session|time-entries|\/auth\//.test(r));
record("AI5", "nothing was sent to any API while switching accounts (no Focus entry could reach the wrong account)", apiReq.length === 0, apiReq);

stopServer();
await ctx.close();
save(`suite3-${engine}.json`);
const failed = results.filter((r) => !r.pass);
console.log(`DONE ${engine}: ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
