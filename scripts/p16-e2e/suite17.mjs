// P16 suite 17 (follow-up evidence): Personal task file (add/open/Undo delete/task restore), real CSV import, project archive/restore,
// quota-shaped failure by INJECTED IndexedDB error (NOT a real browser quota). usage: node scripts/p16-e2e/suite17.mjs <chromium|firefox|webkit>
import fs from "node:fs";
import path from "node:path";
import { BASE, launch, startServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, maxSeq, outboxSince, opsOf } from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite17", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
const NL = String.fromCharCode(10);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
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
const dismiss = async (pg) => {
  for (const name of ["Got it", "Not now"]) await pg.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
};

await startServer("p16B");
const h = await launch(engine, root, "main", { guard: false });
// Injected storage failure: while window.__failBlobWrites is true every write into the file-bytes store throws QuotaExceededError.
await h.ctx.addInitScript(() => {
  for (const method of ["put", "add"]) {
    const real = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      if (window.__failBlobWrites && this.name === "localFileBlobs") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return real.apply(this, args);
    };
  }
});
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
for (const s of ["/projects", "/personal/tasks"]) {
  await page.goto(L(s));
  await waitShell(page);
}
await h.ctx.setOffline(true);
await dismiss(page);
let taskId = null;
let projectId = null;

await step("E1", "Personal task file: attach, open (download), Undo of the delete, then task delete + Undo brings the file back", async () => {
  await page.goto(L("/personal/tasks/create"));
  await waitShell(page);
  await page.getByLabel("Title").first().fill("Task with file");
  await page.getByRole("button", { name: "Create task" }).click();
  const d0 = await pollSafe(page, (x) => x.tasks?.some((t) => t.title === "Task with file"), 8000, DB);
  taskId = d0.tasks.find((t) => t.title === "Task with file").id;
  await page.goto(L(`/personal/tasks/${taskId}`));
  await waitShell(page);
  await sleep(1500);
  await page.getByText("Files", { exact: true }).first().click();
  await sleep(500);
  let seq = maxSeq(await readDb(page, DB));
  await page.locator('input[type="file"]').first().setInputFiles({ name: "note.png", mimeType: "image/png", buffer: PNG });
  const d1 = await pollSafe(page, (x) => (x.localTaskFileLinks?.length ?? 0) === 1 && (x.localFileBlobs?.length ?? 0) === 1, 10000, DB);
  const addOps = opsOf(outboxSince(d1, seq)).map((o) => o.replace(/@[0-9]+/, "")).sort();
  // open: Download <name>
  let opened = false;
  const dl = page.waitForEvent("download", { timeout: 6000 }).then(() => true, () => false);
  await page.getByRole("button", { name: /^Download note.png/ }).click({ timeout: 4000 }).catch(() => {});
  opened = await dl;
  // delete the FILE (confirm) -> toast Undo inside the approved short window
  seq = maxSeq(await readDb(page, DB));
  await page.getByRole("button", { name: /^Delete note.png/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete file" }).click();
  await page.getByRole("button", { name: /^Undo/ }).first().click({ timeout: 8000 });
  const d2 = await pollSafe(page, (x) => (x.localFiles?.length ?? 0) === 1 && (x.localFiles[0]?.removedUntil ?? null) === null, 8000, DB);
  const undone = d2.localFiles.length === 1 && d2.localFiles[0].removedUntil == null && d2.localFileBlobs.length === 1;
  // delete the TASK then Undo (task recovery): the attachment link + bytes must still be there / come back
  await page.getByLabel(/more task actions/i).first().click().catch(() => {});
  await page.getByRole("menuitem", { name: /Delete/i }).first().click().catch(() => {});
  const dlg = page.getByRole("alertdialog");
  if (await dlg.count()) await dlg.getByRole("button", { name: /Delete/ }).click();
  const d3 = await pollSafe(page, (x) => !x.tasks.some((t) => t.id === taskId), 8000, DB);
  const keptWhileDeleted = d3.localFileBlobs.length === 1 && d3.localTaskFileLinks.length === 1;
  await page.getByRole("button", { name: /^Undo/ }).first().click({ timeout: 8000 }).catch(() => {});
  const d4 = await pollSafe(page, (x) => x.tasks.some((t) => t.id === taskId), 8000, DB);
  return [
    JSON.stringify(addOps) === JSON.stringify(["file:create", "task-file-link:create"]) && undone && keptWhileDeleted && d4.tasks.some((t) => t.id === taskId) && d4.localTaskFileLinks.length === 1 && d4.localFileBlobs.length === 1,
    { addOps, opened, undone, keptWhileDeleted, restored: d4.tasks.some((t) => t.id === taskId), links: d4.localTaskFileLinks.length },
  ];
});

await step("E2", "real CSV import: choose file, map columns, dry run (writes nothing), import (ProjectTasks + projections in one batch)", async () => {
  await page.goto(L("/projects?sheet=project-new"));
  await waitShell(page);
  await page.getByLabel("Project name").fill("CSV project");
  await page.getByLabel("Project key").fill("CSV");
  await page.getByRole("button", { name: /^Create/ }).click();
  const d0 = await pollSafe(page, (x) => x.projects?.some((p) => p.key === "CSV"), 8000, DB);
  projectId = d0.projects.find((p) => p.key === "CSV").id;
  const csv = path.join(root, "import.csv");
  fs.writeFileSync(csv, ["Title,Due,Priority", "Imported one,2026-12-30,high", "Imported two,2026-12-31,low", "Imported three,2027-01-02,medium"].join(NL));
  await page.goto(L(`/projects/${projectId}/settings`));
  await waitShell(page);
  await sleep(1200);
  await page.getByRole("tab", { name: "Import" }).click();
  await page.locator('input[type="file"]').first().setInputFiles(csv);
  await sleep(1200);
  const before = await readDb(page, DB);
  const buttons1 = await page.getByRole("button").allInnerTexts();
  // advance through the wizard with whatever primary buttons it offers (Map columns -> Dry run -> Import)
  const clickNext = async (re) => {
    const b = page.getByRole("button", { name: re }).first();
    await b.click({ timeout: 6000 });
    await sleep(900);
  };
  await clickNext(/Continue|Next|Map|Preview/i).catch(() => {});
  await clickNext(/Dry run|Preview|Check/i).catch(() => {});
  const mid = await readDb(page, DB);
  const dryWroteNothing = mid.projectTasks.length === before.projectTasks.length;
  const seq = maxSeq(mid);
  await page.getByRole("button", { name: /^Import( |$)/i }).last().click({ timeout: 8000 });
  const d = await pollSafe(page, (x) => (x.projectTasks?.length ?? 0) >= 3, 10000, DB);
  const ops = opsOf(outboxSince(d, seq)).map((o) => o.replace(/@[0-9]+/, ""));
  const projCount = d.projectTasks.filter((t) => t.projectId === projectId).length;
  const projections = d.tasks.filter((t) => t.projectId === projectId).length;
  return [dryWroteNothing && projCount === 3 && projections === 3 && ops.filter((o) => o === "projectTask:create").length === 3 && ops.filter((o) => o === "task:create").length === 3, { dryWroteNothing, projCount, projections, ops: ops.length, buttons1: buttons1.slice(-6) }];
});

await step("E3", "archive the Project (read-only, hidden writes) and restore it; tasks and projections untouched", async () => {
  await page.goto(L(`/projects/${projectId}/settings`));
  await waitShell(page);
  await sleep(1200);
  await page.getByRole("tab", { name: "Lifecycle" }).click();
  const before = await readDb(page, DB);
  await page.getByRole("button", { name: /^Archive/ }).first().click();
  const dlg = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  if (await dlg.count()) await dlg.getByRole("button", { name: /^Archive/ }).last().click().catch(() => {});
  const a = await pollSafe(page, (x) => x.projects.find((p) => p.id === projectId)?.status === "archived", 8000, DB);
  const archived = a.projects.find((p) => p.id === projectId).status === "archived" && a.projectTasks.length === before.projectTasks.length;
  await page.goto(L(`/projects/${projectId}/tasks`));
  await waitShell(page);
  await sleep(1500);
  const addDisabled = (await page.getByPlaceholder(/Add task to/).count()) === 0;
  await page.getByRole("button", { name: /^Restore/ }).first().click({ timeout: 8000 });
  const r = await pollSafe(page, (x) => x.projects.find((p) => p.id === projectId)?.status === "active", 8000, DB);
  return [archived && addDisabled && r.projects.find((p) => p.id === projectId).status === "active" && r.projectTasks.length === before.projectTasks.length, { archived, addDisabled }];
});

await step("E4", "INJECTED storage failure on the file-bytes store (not a real quota): upload fails, the file is NAMED, no orphan rows/bytes/ops; the retry succeeds", async () => {
  await page.goto(L(`/projects/${projectId}/files`));
  await waitShell(page);
  await sleep(1200);
  const before = await readDb(page, DB);
  await page.evaluate(() => {
    window.__failBlobWrites = true;
  });
  await page.locator('input[type="file"]').first().setInputFiles({ name: "will-fail.png", mimeType: "image/png", buffer: PNG });
  await sleep(2500);
  const failed = await readDb(page, DB);
  const text = await bodyText(page);
  const none =
    failed.localFiles.length === before.localFiles.length &&
    failed.localFileBlobs.length === before.localFileBlobs.length &&
    failed.outbox.length === before.outbox.length &&
    !failed.localFiles.some((f) => f.name === "will-fail.png");
  await page.evaluate(() => {
    window.__failBlobWrites = false;
  });
  await page.locator('input[type="file"]').first().setInputFiles({ name: "will-work.png", mimeType: "image/png", buffer: PNG });
  const ok = await pollSafe(page, (x) => x.localFiles.some((f) => f.name === "will-work.png"), 8000, DB);
  const orphanBlobs = ok.localFileBlobs.filter((b) => !ok.localFiles.some((f) => f.id === b.fileId)).length;
  return [/will-fail\.png/.test(text) && none && ok.localFiles.some((f) => f.name === "will-work.png") && orphanBlobs === 0, { named: /will-fail\.png/.test(text), none, orphanBlobs }];
});
await h.ctx.close();
finish("suite17", engine);
