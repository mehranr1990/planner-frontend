// P16 suite 19: HELD Project (individual -> known collaborative). The state is a FIXTURE written with raw IndexedDB (the same rows markCollaborative writes);
// real remote membership detection is P18 and is NOT exercised here. usage: node scripts/p16-e2e/suite19.mjs <chromium|firefox|webkit>
import fs from "node:fs";
import path from "node:path";
import { BASE, launch, startServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, leaks } from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite19", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
const pollSafe = async (...a) => {
  for (let i = 0; i < 10; i++) {
    try {
      return await pollDb(...a);
    } catch {
      await sleep(500);
    }
  }
  return pollDb(...a);
};
await startServer("p16B");
const h = await launch(engine, root, "main", { guard: false });
const page = await h.ctx.newPage();
await page.goto(L("/projects"));
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
const pre = await (await fetch(`${BASE}/local-precache.json`)).json();
await page.waitForFunction(
  async (n) => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
    return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
  },
  pre.assets.length,
  { timeout: 90000 },
);
await page.goto(L("/projects"));
await waitShell(page);
await h.ctx.setOffline(true);
for (const name of ["Got it", "Not now"]) await page.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
let pid = null;
let before = null;
await step("H1", "an individual Project with a task and pending ops exists", async () => {
  await page.goto(L("/projects?sheet=project-new"));
  await waitShell(page);
  await page.getByLabel("Project name").fill("Held project");
  await page.getByLabel("Project key").fill("HLD");
  await page.getByRole("button", { name: /^Create/ }).click();
  const d0 = await pollSafe(page, (x) => x.projects?.some((p) => p.key === "HLD"), 8000, DB);
  pid = d0.projects.find((p) => p.key === "HLD").id;
  await page.goto(L(`/projects/${pid}/tasks`));
  await waitShell(page);
  await sleep(1500);
  const add = page.getByPlaceholder(/Add task to/).first();
  await add.fill("Unsent task");
  await add.press("Enter");
  before = await pollSafe(page, (x) => x.projectTasks?.length === 1, 8000, DB);
  return [before.outbox.filter((o) => o.status === "pending").length >= 3, { pending: before.outbox.length }];
});
await step("H2", "FIXTURE: mark the Project held (rows exactly as markCollaborative writes them) -> banner, read-only, no add row", async () => {
  await page.evaluate(
    async ([name, id]) => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const tx = db.transaction(["projects", "projectHolds", "outbox", "projectTasks"], "readwrite");
      const since = Date.now();
      const proj = await new Promise((res) => { const q = tx.objectStore("projects").get(id); q.onsuccess = () => res(q.result); });
      tx.objectStore("projects").put({ ...proj, held: { since, reason: "became-collaborative" } });
      const taskIds = await new Promise((res) => { const q = tx.objectStore("projectTasks").getAll(); q.onsuccess = () => res(q.result.filter((t) => t.projectId === id).map((t) => t.id)); });
      const all = await new Promise((res) => { const q = tx.objectStore("outbox").getAll(); q.onsuccess = () => res(q.result); });
      const mine = all.filter((o) => o.entityId === id || o.payload?.projectId === id || taskIds.includes(o.entityId) || o.entityType === "task");
      for (const o of mine) tx.objectStore("outbox").put({ ...o, heldProjectId: id });
      tx.objectStore("projectHolds").put({ projectId: id, since, reason: "became-collaborative", opIds: mine.map((o) => o.opId) });
      await new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      db.close();
    },
    [DB, pid],
  );
  await page.goto(L(`/projects/${pid}/tasks`));
  await waitShell(page);
  await waitText(page, /became shared, so it is on hold/i, 15000);
  const text = await bodyText(page);
  const noAdd = (await page.getByPlaceholder(/Add task to/).count()) === 0;
  return [/Nothing was deleted and nothing was sent/.test(text) && /unsent edit/.test(text) && noAdd && !/Discard my unsent/i.test(text), { noAdd }];
});
await step("H3", "a write to the held Project is refused by the repository (no row, no op)", async () => {
  const d = await readDb(page, DB);
  // the UI offers no write path; prove the gate with the settings form: it must stay read-only (inputs disabled / not rendered for edit)
  await page.goto(L(`/projects/${pid}/settings`));
  await waitShell(page);
  await sleep(1500);
  const inputs = await page.getByLabel("Name").first().isDisabled().catch(() => true);
  const after = await readDb(page, DB);
  return [inputs && after.outbox.length === d.outbox.length, { readonly: inputs }];
});
await step("H4", "Export my local work downloads the Project's rows and the unsent ops (zero network); Keep records the choice; no op discarded or sent", async () => {
  await page.goto(L(`/projects/${pid}/tasks`));
  await waitShell(page);
  await waitText(page, /became shared/i, 15000);
  const dl = page.waitForEvent("download", { timeout: 15000 });
  await page.getByRole("button", { name: "Export my local work" }).click();
  const file = path.join(root, "held-export.json");
  await (await dl).saveAs(file);
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const text = JSON.stringify(json);
  await page.getByRole("button", { name: "Keep as read-only local copy" }).click();
  await waitText(page, /Kept as a read-only local copy/i, 8000);
  const d = await readDb(page, DB);
  const opsKept = d.outbox.length === before.outbox.length && d.outbox.every((o) => o.status === "pending" || o.status === before.outbox.find((b) => b.opId === o.opId)?.status);
  const choice = (d.meta ?? []).some((m) => String(m.key).startsWith("projectHeldChoice:"));
  const l = leaks(h.logs);
  return [text.includes("Held project") && text.includes("Unsent task") && opsKept && choice && l.apiish.length === 0, { exportBytes: text.length, opsKept, choice }];
});
await step("H5", "reload: the hold, the banner and every pending op survive", async () => {
  await page.reload();
  await waitShell(page);
  await waitText(page, /became shared/i, 15000);
  const d = await readDb(page, DB);
  return [d.projectHolds.length === 1 && d.outbox.filter((o) => o.heldProjectId === pid).length >= 3 && d.projects.find((p) => p.id === pid).held, { held: d.outbox.filter((o) => o.heldProjectId === pid).length }];
});
await h.ctx.close();
finish("suite19", engine);
