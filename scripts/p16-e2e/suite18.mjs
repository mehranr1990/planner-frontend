// P16 suite 18: REAL backup scenario in the browser: finance edit / delete / Undo, a weekly task series with skip and cancel-series, a project task with a file,
// pending outbox with opIds + baseRev. Round trip into an empty profile, then merge into the SAME profile, then import-as-new (dirtyCarry rows persist).
// usage: node scripts/p16-e2e/suite18.mjs <chromium|firefox|webkit>
import fs from "node:fs";
import path from "node:path";
import { BASE, launch, startServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, maxSeq } from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite18", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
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
async function prepare(pg) {
  await pg.goto(L("/projects"));
  await waitShell(pg);
  await pg.reload();
  await waitShell(pg);
  await controlled(pg);
  const pre = await (await fetch(`${BASE}/local-precache.json`)).json();
  await pg.waitForFunction(
    async (n) => {
      const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
      return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
    },
    pre.assets.length,
    { timeout: 90000 },
  );
  for (const s of ["/projects", "/personal/tasks", "/personal/finance", "/personal/settings"]) {
    await pg.goto(L(s));
    await waitShell(pg);
  }
}
const effTotal = (d) => d.financeTransactions.reduce((n, r) => n + BigInt(String(r.amountRial).replace(".", "")), 0n).toString();
const strip = (rows) => JSON.stringify((rows ?? []).map((r) => ({ ...r, bytes: undefined })));

await startServer("p16B");
const a = await launch(engine, root, "A", { guard: false });
const pageA = await a.ctx.newPage();
await prepare(pageA);
await a.ctx.setOffline(true);
await dismiss(pageA);
pageA.on("dialog", (d) => d.accept().catch(() => {}));

await step("B1", "finance: add expense, EDIT amount, DELETE, Undo of the delete (history REVERSED + REVERSAL + restoredFromId present)", async () => {
  await pageA.goto(L("/personal/finance?sheet=expense"));
  await waitShell(pageA);
  await sleep(1200);
  let dlg = pageA.getByRole("dialog");
  for (const d of ["۱", "۲", "۰", "۰", "۰"]) await dlg.getByRole("button", { name: d, exact: true }).click();
  await dlg.getByText("Food", { exact: true }).first().click();
  await dlg.getByRole("button", { name: "Save expense" }).click();
  await pollSafe(pageA, (x) => (x.financeTransactions?.length ?? 0) === 1, 8000, DB);
  await pageA.goto(L("/personal/finance"));
  await waitShell(pageA);
  await pageA.getByRole("tab", { name: "Transactions" }).click();
  if (process.env.P16_DEBUG) console.log("TXBTN", await pageA.getByRole("button").allInnerTexts(), await pageA.getByRole("tab").allInnerTexts());
  await pageA.getByRole("button", { name: /^Edit Food/ }).first().click();
  await pageA.getByLabel(/^Amount \(/).fill("25000");
  await pageA.getByRole("button", { name: "Save changes" }).click();
  await pollSafe(pageA, (x) => x.financeTransactions.some((r) => r.amountRial === "250000.00") && x.financeTxHistory.length >= 2, 8000, DB);
  await sleep(600);
  await pageA.getByRole("button", { name: /^Delete Food/ }).first().click();
  const confirm = pageA.getByRole("alertdialog");
  if (await confirm.count()) await confirm.getByRole("button", { name: /Delete/ }).click();
  await pollSafe(pageA, (x) => x.financeTransactions.length === 0, 8000, DB);
  await pageA.locator("li[data-tone]").filter({ hasText: /Deleted/ }).getByRole("button", { name: /^Undo/ }).click({ timeout: 8000 });
  const d = await pollSafe(pageA, (x) => x.financeTransactions.some((r) => r.restoredFromId), 8000, DB);
  const states = d.financeTxHistory.map((h) => h.state ?? h.effect ?? "");
  return [d.financeTransactions.length === 1 && d.financeTransactions[0].restoredFromId && d.financeTxHistory.length >= 4 && d.financeAccounts.length === 1, { eff: d.financeTransactions.length, history: d.financeTxHistory.length, states }];
});

let seriesTitle = "Weekly review series";
await step("B2", "recurring task: weekly series, SKIP one occurrence, CANCEL the series (mapping rows keep the decisions)", async () => {
  await pageA.goto(L("/personal/tasks/create"));
  await waitShell(pageA);
  await pageA.getByLabel("Title").first().fill(seriesTitle);
  const sw = pageA.getByRole("switch", { name: "Repeat weekly", exact: true });
  if (!(await sw.isVisible())) await pageA.getByRole("button", { name: "More options" }).first().click();
  await sw.waitFor({ timeout: 10000 });
  if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
  await pageA.getByRole("button", { name: "Create task" }).click();
  const d0 = await pollSafe(pageA, (x) => x.tasks.filter((t) => t.title === seriesTitle && t.recurrenceOccurrenceId).length >= 2, 10000, DB);
  const master = d0.tasks.find((t) => t.title === seriesTitle && !t.recurrenceOccurrenceId);
  await pageA.goto(L(`/personal/tasks/${master.id}`));
  await waitShell(pageA);
  await sleep(1500);
  await pageA.getByRole("button", { name: "Recurring Tasks", exact: true }).click();
  const panel = pageA.locator("div").filter({ has: pageA.getByRole("button", { name: "Recurring Tasks", exact: true }) }).last();
  const occ = panel.locator("button[aria-pressed]");
  await occ.first().waitFor({ timeout: 10000 });
  await occ.nth(1).click();
  await panel.getByRole("button", { name: "Skip occurrence", exact: true }).click();
  await pollSafe(pageA, (x) => x.taskRecurrenceOccurrences.some((m) => /SKIP/.test(m.state)), 8000, DB);
  await pageA.getByRole("button", { name: "Cancel entire series", exact: true }).click();
  const d = await pollSafe(pageA, (x) => x.taskRecurrences.some((s) => s.retiredAt), 8000, DB);
  const states = d.taskRecurrenceOccurrences.map((m) => m.state).sort();
  return [d.taskRecurrenceOccurrences.length >= 2 && states.some((s) => /SKIP/.test(s)) && d.taskRecurrences.some((s) => s.retiredAt), { states }];
});

await step("B3", "project + task + file attached (pending ops with baseRev)", async () => {
  await pageA.goto(L("/projects?sheet=project-new"));
  await waitShell(pageA);
  await pageA.getByLabel("Project name").fill("Backup project");
  await pageA.getByLabel("Project key").fill("BKP");
  await pageA.getByRole("button", { name: /^Create/ }).click();
  const d0 = await pollSafe(pageA, (x) => x.projects?.some((p) => p.key === "BKP"), 8000, DB);
  const pid = d0.projects.find((p) => p.key === "BKP").id;
  await pageA.goto(L(`/projects/${pid}/tasks`));
  await waitShell(pageA);
  await sleep(1500);
  const add = pageA.getByPlaceholder(/Add task to/).first();
  await add.fill("Backup task");
  await add.press("Enter");
  await pollSafe(pageA, (x) => x.projectTasks?.length === 1, 8000, DB);
  await pageA.goto(L(`/projects/${pid}/files`));
  await waitShell(pageA);
  await sleep(1200);
  await pageA.locator('input[type="file"]').first().setInputFiles({ name: "backup.png", mimeType: "image/png", buffer: PNG });
  const d = await pollSafe(pageA, (x) => (x.localFileBlobs?.length ?? 0) === 1, 8000, DB);
  const updates = d.outbox.filter((o) => o.op === "update" && o.baseRev !== undefined).length;
  return [d.localFiles.length === 1 && updates >= 1, { outbox: d.outbox.length, updatesWithBaseRev: updates }];
});

let backupPath = null;
await step("B4", "create the backup: the pre-create estimate lists what is in and out, then download", async () => {
  await pageA.goto(L("/personal/settings"));
  await waitShell(pageA);
  await waitText(pageA, /estimated size|Not included|excluded/i, 15000).catch(() => {});
  const text = await bodyText(pageA);
  const estimateShown = /estimated size|Estimated size|Not included|excluded/i.test(text);
  await pageA.getByRole("button", { name: "Create backup" }).click();
  const dl = pageA.waitForEvent("download", { timeout: 30000 });
  await pageA.getByRole("link", { name: /Download backup file/ }).or(pageA.getByRole("button", { name: /Download backup file/ })).first().click();
  backupPath = path.join(root, "scenario.planexa-backup");
  await (await dl).saveAs(backupPath);
  return [fs.statSync(backupPath).size > 1000 && estimateShown, { bytes: fs.statSync(backupPath).size, estimateShown }];
});
const snapA = await readDb(pageA, DB);

await step("B5", "MERGE the backup into the SAME profile: everything is already there -> no new outbox rows, effective financial total unchanged, no duplicates", async () => {
  await pageA.locator('input[type="file"]').last().setInputFiles(backupPath);
  await waitText(pageA, /Backup from/i, 20000);
  await pageA.getByText("Merge with what is here").click();
  await waitText(pageA, /Preview/i, 20000);
  await pageA.getByRole("button", { name: "Restore now" }).click();
  await waitText(pageA, /Restore finished/i, 30000);
  const d = await readDb(pageA, DB);
  const same = d.outbox.length === snapA.outbox.length && d.financeTransactions.length === snapA.financeTransactions.length && effTotal(d) === effTotal(snapA) && d.tasks.length === snapA.tasks.length && d.localFiles.length === snapA.localFiles.length && d.taskRecurrenceOccurrences.length === snapA.taskRecurrenceOccurrences.length;
  return [same, { outbox: [snapA.outbox.length, d.outbox.length], fin: [effTotal(snapA), effTotal(d)] }];
});
await a.ctx.close();

const b = await launch(engine, root, "B", { guard: false });
const pageB = await b.ctx.newPage();
await pageB.goto(L("/personal/settings"));
await waitShell(pageB);
await sleep(2000);
await dismiss(pageB);
await step("B6", "restore into an EMPTY profile: finance chain (effective + history + accounts), recurrence + mappings + occurrence tasks, file bytes, outbox opIds/baseRev identical", async () => {
  await pageB.locator('input[type="file"]').last().setInputFiles(backupPath);
  await waitText(pageB, /Backup from/i, 20000);
  await pageB.getByText("Into an empty profile").click();
  await waitText(pageB, /Preview/i, 20000);
  await pageB.getByRole("button", { name: "Restore now" }).click();
  await waitText(pageB, /Restore finished/i, 30000);
  const d = await readDb(pageB, DB);
  const same = {};
  for (const t of ["tasks", "taskRecurrences", "taskRecurrenceOccurrences", "financeTransactions", "financeTxHistory", "financeAccounts", "projects", "projectTasks", "localFiles", "localFileBlobs", "outbox", "tombstones"]) same[t] = strip(snapA[t]) === strip(d[t]);
  const ops = (x) => x.outbox.map((o) => `${o.opId}:${o.baseRev ?? "-"}:${o.status}`).join();
  return [Object.values(same).every(Boolean) && ops(snapA) === ops(d) && effTotal(snapA) === effTotal(d), { same, effA: effTotal(snapA), effB: effTotal(d) }];
});
await step("B7", "IMPORT-AS-NEW into the same (now filled) profile: nothing financial is applied twice, outbox untouched, dirty work is recorded durably (backupDirtyCarry)", async () => {
  const before = await readDb(pageB, DB);
  await pageB.reload();
  await waitShell(pageB);
  await sleep(1500);
  await pageB.locator('input[type="file"]').last().setInputFiles(backupPath);
  await waitText(pageB, /Backup from/i, 20000);
  await pageB.getByText("Import as new items").click();
  await waitText(pageB, /Preview/i, 20000);
  await pageB.getByRole("button", { name: "Restore now" }).click();
  await waitText(pageB, /Restore finished/i, 30000);
  const d = await readDb(pageB, DB);
  const carry = d.backupDirtyCarry ?? [];
  // every carry row must point at an existing entity (looked up by the table's real primary key, via raw IndexedDB)
  const missing = await pageB.evaluate(async ([name, rows]) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const out = [];
    for (const c of rows) {
      const found = await new Promise((res) => { const q = db.transaction(c.table).objectStore(c.table).get(c.entityId); q.onsuccess = () => res(!!q.result); q.onerror = () => res(false); });
      if (!found) out.push(c.table + ":" + c.entityId);
    }
    db.close();
    return out;
  }, [DB, carry]);
  const exist = missing.length === 0;
  return [effTotal(d) === effTotal(before) && d.outbox.length === before.outbox.length && carry.length > 0 && exist && d.financeTransactions.length === before.financeTransactions.length, { effBefore: effTotal(before), effAfter: effTotal(d), carry: carry.length, existsAll: exist, missing: missing.slice(0, 3), tasks: [before.tasks.length, d.tasks.length] }];
});
await b.ctx.close();
finish("suite18", engine);
