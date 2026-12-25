// P16 suite 11: upgrade from the REAL published P14/P15 source (checkpoint 3fd0d3b, build "p16base" made in worktree planner-p16-base)
// to the P16 build ("p16B") on the SAME browser profile. usage: node scripts/p16-e2e/suite11.mjs <chromium|firefox|webkit>
import { spawn, execSync } from "node:child_process";
import {
  BASE, ROOT, PORT, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, dbNames, serverUp, realErrors, opsOf, outboxSince, maxSeq,
} from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite11", engine);
const BASE_DIR = "D:/New folder/planner-p16-base";
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
let oldServer = null;
function startOld() {
  const env = { ...process.env, P13_DIST: ".next-p16base", NEXT_PUBLIC_APP_VERSION: "1.0.0-p16base", NEXT_DEPLOYMENT_ID: "p13-p16base", NEXT_PUBLIC_API_ORIGIN: "http://127.0.0.1:9" };
  execSync("node scripts/local-sw-manifest.mjs .next-p16base 1.0.0-p16base", { cwd: BASE_DIR, env, stdio: "pipe" });
  oldServer = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"], { cwd: BASE_DIR, env, stdio: "ignore" });
}
function stopOld() {
  if (!oldServer) return;
  try {
    execSync(`taskkill /PID ${oldServer.pid} /F /T`, { stdio: "ignore" });
  } catch {}
  oldServer = null;
}
process.on("exit", stopOld);
async function waitUp() {
  for (let i = 0; i < 80; i++) {
    if (await serverUp()) return;
    await sleep(500);
  }
  throw new Error("server did not start");
}

// ------------------------------------------------------------ phase 1: the published P14/P15 build creates real data
if (await serverUp()) throw new Error(`port ${PORT} busy`);
startOld();
await waitUp();
const old = await launch(engine, root, "main", { guard: true });
const p1 = await old.ctx.newPage();
await p1.goto(L("/personal/tasks"));
await waitShell(p1);
await p1.reload();
await waitShell(p1);
await controlled(p1);
await sleep(2500);
let oldSnap = null;
await step("U1", "published P14/P15 build: create a task (create screen) and an expense (real UI); DB at v10 (IDB 100)", async () => {
  await p1.goto(L("/personal/tasks/create"));
  await waitShell(p1);
  await p1.getByLabel("Title").first().fill("Legacy task");
  await p1.getByRole("button", { name: "Create task" }).click();
  await p1.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
  await p1.goto(L("/personal/finance?sheet=expense"));
  await waitShell(p1);
  await sleep(1500);
  const dlg = p1.getByRole("dialog");
  for (const d of ["۱", "۲", "۵"]) await dlg.getByRole("button", { name: d, exact: true }).click();
  await dlg.getByText("Food", { exact: true }).first().click();
  await dlg.getByRole("button", { name: "Save expense" }).click();
  oldSnap = await pollDb(p1, (d) => (d.financeTransactions?.length ?? 0) === 1 && d.tasks.some((t) => t.title === "Legacy task"), 10000, DB);
  const ok = oldSnap.version === 100 && oldSnap.tasks.some((t) => t.title === "Legacy task") && oldSnap.financeTransactions.length === 1;
  return [ok, { idbVersion: oldSnap.version, tasks: oldSnap.tasks.length, outbox: oldSnap.outbox.length }];
});
// an unsaved task draft in a second tab while the new build is deployed
const draftTab = await old.ctx.newPage();
await draftTab.goto(L("/personal/tasks/create"));
await waitShell(draftTab);
await draftTab.getByLabel("Title").first().fill("UNSAVED-DURING-P16-UPDATE");
await pollDb(draftTab, (d) => (d.drafts?.length ?? 0) >= 1, 10000, DB);
const bootOld = await draftTab.evaluate(() => window.__planexaBootId);
stopOld();
await sleep(1500);

// ------------------------------------------------------------ phase 2: the P16 build is deployed on the same origin
await startServer("p16B");
await step("U2", "P16 deployed: the open P14/P15 tab OFFERS Update, nothing reloads or migrates by itself (DB still v10)", async () => {
  await p1.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await draftTab.getByRole("button", { name: "Update" }).waitFor({ timeout: 40000 });
  const same = (await draftTab.evaluate(() => window.__planexaBootId)) === bootOld;
  const still = await readDb(draftTab, DB);
  return [same && still.version === 100, { notReloaded: same, idbVersion: still.version }];
});
await step("U2b", "Update in the dirty tab: reloads into P16, draft restored exactly, DB 100 -> 140, old rows + outbox identical, new stores exist", async () => {
  await draftTab.getByRole("button", { name: "Update" }).click();
  await draftTab.waitForFunction((b) => window.__planexaBootId && window.__planexaBootId !== b, bootOld, { timeout: 40000 });
  await waitShell(draftTab);
  await draftTab.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "UNSAVED-DURING-P16-UPDATE"), null, { timeout: 15000 });
  const now = await readDb(draftTab, DB);
  const keep = ["tasks", "outbox", "financeTransactions", "financeAccounts", "tombstones"];
  const same = Object.fromEntries(keep.map((t) => [t, JSON.stringify(oldSnap[t] ?? []) === JSON.stringify(now[t] ?? [])]));
  const hasNew = ["projects", "projectTasks", "localFiles", "localFileBlobs", "backupJournal"].every((x) => now.stores.includes(x));
  return [now.version === 140 && Object.values(same).every(Boolean) && hasNew && now.drafts.some((d) => JSON.stringify(d.value).includes("UNSAVED-DURING-P16-UPDATE")), { idbVersion: now.version, same, hasNew }];
});
const nu = { ctx: old.ctx, logs: old.logs };
const p2 = draftTab;
await step("U3", "legacy data intact in the UI and a new Project works on the upgraded profile", async () => {
  await p2.goto(L("/personal/tasks"));
  await waitShell(p2);
  await p2.locator("button, [role=tab], a").filter({ hasText: /^All\b/ }).first().click({ timeout: 3000 }).catch(() => {});
  await waitText(p2, /Legacy task/, 15000);
  await p2.goto(L("/projects?sheet=project-new"));
  await waitShell(p2);
  await p2.getByLabel("Project name").fill("After upgrade");
  await p2.getByLabel("Project key").fill("UPG");
  await p2.getByRole("button", { name: /^Create/ }).click();
  const d = await pollDb(p2, (x) => x.projects?.length === 1, 10000, DB);
  return [d.projects.length === 1 && d.tasks.some((t) => t.title === "Legacy task"), { projects: d.projects.length }];
});
await step("U4", "the old outbox rows are still pending with their opIds (nothing drained, nothing replayed)", async () => {
  const now = await readDb(p2, DB);
  const oldOps = oldSnap.outbox.map((o) => `${o.opId}:${o.status}`).join();
  const kept = now.outbox.filter((o) => oldSnap.outbox.some((x) => x.opId === o.opId)).map((o) => `${o.opId}:${o.status}`).join();
  return [oldOps === kept && now.outbox.every((o) => o.status === "pending"), { old: oldSnap.outbox.length, now: now.outbox.length }];
});
await step("U5", "no page errors", async () => [realErrors(nu.logs).length === 0, realErrors(nu.logs).slice(0, 3)]);
await nu.ctx.close();
finish("suite11", engine);
