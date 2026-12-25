// P14/P15 round 2, suite 6: upgrade from the REAL P13 source (git tag release/p13-offline-foundation, worktree D:\New folder\planner-p13-tag).
// The old version creates its own data through its own UI (tasks, an unsent draft, pending outbox rows); then the final build (B) is deployed on the
// same origin and the same browser profile; the person presses Update. Checks: records, outbox and tombstones byte-for-byte, drafts kept and restored,
// new tables exist, old-code writes still append in order. Build commands for the P13 tag are in P14_P15_HANDOFF.md (dist .next-P13, deployment p13-tag).
// usage: node scripts/p14p15-e2e/suite6.mjs <chromium|firefox|webkit>
import { spawn, execSync } from "node:child_process";
import path from "node:path";
import {
  BASE, PORT, ROOT, U, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, open, waitShell, controlled,
  createViaUi, record, step, finish, sleep, serverUp,
} from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const P13_ROOT = process.env.P13_TAG_ROOT || path.resolve(ROOT, "../planner-p13-tag");
let p13 = null;
function startP13() {
  const env = { ...process.env, P13_DIST: ".next-P13", NEXT_PUBLIC_APP_VERSION: "1.0.0-P13", NEXT_DEPLOYMENT_ID: "p13-tag", NEXT_PUBLIC_API_ORIGIN: "http://127.0.0.1:9" };
  execSync("node scripts/local-sw-manifest.mjs .next-P13 1.0.0-P13", { cwd: P13_ROOT, env, stdio: "pipe" });
  p13 = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"], { cwd: P13_ROOT, env, stdio: "ignore" });
  return (async () => {
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch(`${BASE}/local/personal/tasks`)).ok) return p13.pid;
      } catch {}
      await sleep(500);
    }
    throw new Error("P13 server did not start");
  })();
}
function stopP13() {
  if (!p13) return;
  try {
    execSync(`taskkill /PID ${p13.pid} /F /T`, { stdio: "ignore" });
  } catch {}
  p13 = null;
}
process.on("exit", stopP13);

if (await serverUp()) throw new Error(`port ${PORT} is already in use`);
const root = freshProfileRoot("suite6", engine);

// ---------------------------------------------------------------- 1. the real P13 code makes the data
await startP13();
let { ctx } = await launch(engine, root, "main");
const tab = await ctx.newPage();
await open(tab, "/tasks?tab=all");
await tab.reload();
await waitShell(tab);
await controlled(tab);
await createViaUi(tab, "p13-real-alpha");
await createViaUi(tab, "p13-real-beta");
await open(tab, "/tasks/create");
await tab.getByLabel("Title").first().fill("P13-UNSENT-DRAFT");
await pollDb(tab, (d) => d.drafts.length >= 1);
const before = await readDb(tab);
const bootBefore = await tab.evaluate(() => window.__planexaBootId);
await step("RU0", "real P13 build (tag release/p13-offline-foundation): schema v2 (IDB 20, 6 stores), 2 tasks made through its own UI with 2 pending outbox creates and an unsent draft", async () => [
  before.version === 20 && before.stores.length === 6 && before.tasks.length === 2 && before.outbox.length === 2 && before.outbox.every((o) => o.op === "create" && o.status === "pending") && before.drafts.some((d) => d.value?.title === "P13-UNSENT-DRAFT" || JSON.stringify(d.value).includes("P13-UNSENT-DRAFT")),
  { version: before.version, stores: before.stores, tasks: before.tasks.map((t) => t.title), outbox: before.outbox.map((o) => [o.op, o.status]), drafts: before.drafts.map((d) => d.key) },
]);
await ctx.close();
stopP13();
await sleep(700);

// ---------------------------------------------------------------- 2. the final build is deployed on the same origin; same profile
await startServer("B");
({ ctx } = await launch(engine, root, "main"));
const page = ctx.pages()[0] ?? (await ctx.newPage());
await open(page, "/tasks/create");
await page.getByLabel("Title").first().waitFor();
const bootOld = await page.evaluate(() => window.__planexaBootId);
await step("RU1", "same profile, new server: the page still runs the cached P13 code until the person updates (no silent reload), then offers Update", async () => {
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.getByRole("button", { name: "Update" }).waitFor({ timeout: 40000 });
  return [(await page.evaluate(() => window.__planexaBootId)) === bootOld, { bootOld }];
});
await step("RU2", "Update: reloads into the final build; DB upgraded 20 -> latest; tasks, outbox, tombstones, schemaLog byte-for-byte; every pre-existing outbox row still pending; new tables present", async () => {
  await page.getByRole("button", { name: "Update" }).click();
  await page.waitForFunction((b) => window.__planexaBootId && window.__planexaBootId !== b, bootOld, { timeout: 40000 });
  await waitShell(page);
  await page.waitForFunction(() => /1\.0\.0-B/.test(document.body.innerText), null, { timeout: 20000 });
  const after = await readDb(page);
  const same = ["tasks", "outbox", "tombstones", "schemaLog"].filter((s) => JSON.stringify(after[s]) === JSON.stringify(before[s]));
  const must = ["taskRecurrences", "planBlocks", "captureInbox", "financeTransactions", "habits", "notesNotes", "timeEntry", "reviewWeekly"];
  const missing = must.filter((s) => !after.stores.includes(s));
  return [after.version >= 100 && same.length === 4 && missing.length === 0 && after.outbox.length === 2 && after.outbox.every((o) => o.status === "pending"), { version: after.version, identical: same, missing }];
});
await step("RU3", "the unsent P13 draft survived the upgrade: still stored and restored into the create form", async () => {
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "P13-UNSENT-DRAFT"), null, { timeout: 15000 });
  const db = await readDb(page);
  return [db.drafts.some((d) => JSON.stringify(d.value).includes("P13-UNSENT-DRAFT")), { drafts: db.drafts.map((d) => d.key) }];
});
await step("RU4", "old records are usable: both P13 tasks listed by the new screens; a write after the upgrade appends [task:create] after the 2 pending ones", async () => {
  await page.getByRole("button", { name: "Create task" }).click();
  await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
  const db = await pollDb(page, (d) => d.tasks.length === 3);
  const o = outboxSince(db, maxSeq(before));
  await open(page, "/tasks?tab=all");
  await page.waitForFunction(() => /p13-real-alpha/.test(document.body.innerText) && /p13-real-beta/.test(document.body.innerText), null, { timeout: 15000 });
  return [db.tasks.length === 3 && o.length === 1 && o[0][0] === "task" && o[0][1] === "create" && db.outbox.slice(0, 2).every((x, i) => x.opId === before.outbox[i].opId), { outbox: o }];
});
await ctx.close();
finish("suite6", engine);
