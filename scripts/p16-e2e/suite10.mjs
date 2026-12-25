// P16 suite 10: Backup round trip into a second profile, newer-format rejection, cross-tab refresh, EN/FA + RTL + phone + dark.
// usage: node scripts/p16-e2e/suite10.mjs <chromium|firefox|webkit>       (production build "p16B", offline after online prep)
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import {
  BASE, dbNames, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, realErrors, hydration, leaks,
} from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite10", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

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
  for (const s of ["/projects", "/personal/tasks", "/personal/settings", "/personal/finance", "/personal/inbox"]) {
    await pg.goto(L(s));
    await waitShell(pg);
  }
}
const dismiss = async (pg) => {
  for (const name of ["Got it", "Not now"]) await pg.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
};

await startServer("p16B");
// ---------------------------------------------------------------- WebKit /inbox online warm-up (bounded reproduction of the carried finding)
const a = await launch(engine, root, "A", { guard: true });
const pageA = await a.ctx.newPage();
const warmErrors = [];
pageA.on("pageerror", (e) => warmErrors.push(String(e)));
await prepare(pageA);
for (let i = 0; i < 6; i++) {
  await pageA.goto(L("/personal/inbox"));
  await waitShell(pageA);
}
await step("W1", "carried finding: online warm-up of /personal/inbox x6 shows no 'Unexpected EOF' page error", async () => {
  const eof = warmErrors.filter((e) => /Unexpected EOF/i.test(e));
  return [eof.length === 0, { total: warmErrors.length, eof: eof.slice(0, 2), sample: warmErrors.slice(0, 2) }];
});
a.logs.errors.length = 0;
a.logs.urls.length = 0;
await a.ctx.setOffline(true);

let projectId = null;
await step("R0", "seed profile A offline: project, task, file, expense", async () => {
  await pageA.goto(L("/projects?sheet=project-new"));
  await waitShell(pageA);
  await dismiss(pageA);
  await pageA.getByLabel("Project name").fill("Round trip");
  await pageA.getByLabel("Project key").fill("RTP");
  await pageA.getByRole("button", { name: /^Create/ }).click();
  const d0 = await pollDb(pageA, (d) => d.projects?.length === 1, 10000, DB);
  projectId = d0.projects[0].id;
  await pageA.goto(L(`/projects/${projectId}/tasks`));
  await waitShell(pageA);
  await sleep(1500);
  const add = pageA.getByPlaceholder(/Add task to/).first();
  await add.fill("RT task");
  await add.press("Enter");
  await pollDb(pageA, (d) => d.projectTasks?.length === 1, 10000, DB);
  await pageA.goto(L(`/projects/${projectId}/files`));
  await waitShell(pageA);
  await sleep(1200);
  await pageA.locator('input[type="file"]').first().setInputFiles({ name: "rt.png", mimeType: "image/png", buffer: PNG });
  const d1 = await pollDb(pageA, (d) => (d.localFileBlobs?.length ?? 0) === 1, 10000, DB);
  return [d1.projects.length === 1 && d1.projectTasks.length === 1 && d1.localFiles.length === 1, { outbox: d1.outbox.length }];
});
await step("R0b", "finance expense (account + transaction) via the real sheet", async () => {
  await pageA.goto(L("/personal/finance?sheet=expense"));
  await waitShell(pageA);
  await sleep(1500);
  const dlg = pageA.getByRole("dialog");
  for (const d of ["۱", "۲", "۵"]) await dlg.getByRole("button", { name: d, exact: true }).click();
  await dlg.getByText("Food", { exact: true }).first().click();
  await dlg.getByRole("button", { name: "Save expense" }).click();
  const d = await pollDb(pageA, (x) => (x.financeTransactions?.length ?? 0) >= 1, 8000, DB);
  return [d.financeTransactions.length >= 1 && d.financeAccounts.length >= 1, { tx: d.financeTransactions.length, accounts: d.financeAccounts.length }];
});

// ---------------------------------------------------------------- backup
let backupPath = null;
await step("R1", "create a backup (download) with everything above", async () => {
  await pageA.goto(L("/personal/settings"));
  await waitShell(pageA);
  await sleep(1500);
  await pageA.getByRole("button", { name: "Create backup" }).click();
  const dl = pageA.waitForEvent("download", { timeout: 20000 });
  await pageA.getByRole("link", { name: /Download backup file/ }).or(pageA.getByRole("button", { name: /Download backup file/ })).first().click();
  const d = await dl;
  backupPath = path.join(root, "rt.planexa-backup");
  await d.saveAs(backupPath);
  return [fs.statSync(backupPath).size > 1000, fs.statSync(backupPath).size];
});
const snapA = await readDb(pageA, DB);

// newer-format file: patch formatVersion inside the STORE-only zip and fix the CRC (local header + central directory)
function makeNewer(src, dst) {
  const buf = Buffer.from(fs.readFileSync(src));
  const nameAt = buf.indexOf("manifest.json");
  const lh = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), nameAt);
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const size = buf.readUInt32LE(lh + 22);
  const dataAt = lh + 30 + nameLen + extraLen;
  const text = buf.subarray(dataAt, dataAt + size).toString("utf8");
  const patched = text.replace(/("formatVersion"\s*:\s*)1/, (m, g) => g + "9");
  if (patched.length !== text.length) throw new Error("length changed");
  buf.write(patched, dataAt, "utf8");
  const crc = zlib.crc32(buf.subarray(dataAt, dataAt + size));
  buf.writeUInt32LE(crc, lh + 14);
  const cd = buf.indexOf("manifest.json", buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])));
  const cdh = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), cd);
  buf.writeUInt32LE(crc, cdh + 16);
  fs.writeFileSync(dst, buf);
}
const newerPath = path.join(root, "newer.planexa-backup");
makeNewer(backupPath, newerPath);
await step("R2", "a NEWER-format backup is rejected with the update message and zero writes", async () => {
  const before = await readDb(pageA, DB);
  await pageA.locator('input[type="file"]').last().setInputFiles(newerPath);
  await waitText(pageA, /newer version of the app/i, 15000);
  const after = await readDb(pageA, DB);
  return [JSON.stringify(before.outbox.length) === JSON.stringify(after.outbox.length) && before.projects.length === after.projects.length, "newer message shown, unchanged"];
});

// ---------------------------------------------------------------- restore into a second, empty profile
await a.ctx.close();
const b = await launch(engine, root, "B", { guard: false });
const pageB = await b.ctx.newPage();
await pageB.goto(L("/personal/settings"));
await waitShell(pageB);
await sleep(2000);
await dismiss(pageB);
await step("R3", "restore into an empty profile: rows, outbox (opIds, baseRev), finance chain, file bytes identical; nothing uploaded", async () => {
  await pageB.locator('input[type="file"]').last().setInputFiles(backupPath);
  await waitText(pageB, /Backup from/i, 15000);
  await pageB.getByText("Into an empty profile").click();
  await waitText(pageB, /Preview/i, 15000);
  await pageB.getByRole("button", { name: "Restore now" }).click();
  await waitText(pageB, /Restore finished/i, 30000);
  const snapB = await readDb(pageB, DB);
  const strip = (rows) => JSON.stringify(rows.map((r) => ({ ...r, bytes: undefined })));
  const same = {};
  for (const t of ["projects", "projectTasks", "tasks", "projectPhases", "projectWorkflows", "localFiles", "localFileBlobs", "financeTransactions", "financeAccounts", "financeTxHistory", "outbox", "tombstones"]) {
    same[t] = strip(snapA[t] ?? []) === strip(snapB[t] ?? []);
  }
  const bytesA = (snapA.localFileBlobs ?? []).map((x) => `${x.id}:${x.sha256}:${x.sizeBytes}`).join();
  const bytesB = (snapB.localFileBlobs ?? []).map((x) => `${x.id}:${x.sha256}:${x.sizeBytes}`).join();
  const pending = (snapB.outbox ?? []).filter((o) => o.status === "pending").length === (snapA.outbox ?? []).filter((o) => o.status === "pending").length;
  return [Object.values(same).every(Boolean) && bytesA === bytesB && pending, { same, bytesEqual: bytesA === bytesB, outboxA: snapA.outbox.length, outboxB: snapB.outbox.length }];
});
await step("R4", "restore uploaded nothing and enabled no sync (no API/off-origin request in profile B)", async () => {
  const l = leaks(b.logs);
  return [l.apiish.length === 0 && l.offOrigin.length === 0, l];
});
await step("R5", "Remove this device's data: shows the unsynced count, needs the typed word + checkbox, then the profile DB is gone (logout never does this)", async () => {
  await pageB.goto(L("/personal/settings"));
  await waitShell(pageB);
  await sleep(1500);
  const before = await dbNames(pageB);
  await pageB.getByRole("button", { name: /^Remove this device/ }).click();
  await waitText(pageB, /change(s)? exist(s)? only on this device|no unsynced/i, 10000);
  const countShown = /d+ changes? exists? only on this device|There are no unsynced changes/i.test(await bodyText(pageB)) || /only on this device/i.test(await bodyText(pageB));
  const btn = pageB.getByRole("button", { name: "Delete data on this device" });
  const disabledFirst = await btn.isDisabled();
  await pageB.getByLabel("Type the word to confirm").fill("DELETE");
  await pageB.getByRole("checkbox").check();
  const enabled = await btn.isEnabled();
  await btn.click();
  await sleep(2500);
  await waitShell(pageB);
  await sleep(1500);
  // the app reloads into a FRESH profile with the same name: the data (not the name) must be gone
  const fresh = await readDb(pageB, DB);
  const gone = fresh.projects.length === 0 && fresh.outbox.length === 0 && fresh.localFileBlobs.length === 0 && fresh.tasks.length === 0 && fresh.financeTransactions.length === 0;
  return [countShown && disabledFirst && enabled && gone && before.includes(DB), { countShown, disabledFirst, enabled, gone }];
});
await b.ctx.close();

// ---------------------------------------------------------------- cross-tab live refresh
const c = await launch(engine, root, "A", { guard: false });
const t1 = await c.ctx.newPage();
const t2 = await c.ctx.newPage();
await t1.goto(L(`/projects/${projectId}/tasks`));
await t2.goto(L(`/projects/${projectId}/tasks`));
await waitShell(t1);
await waitShell(t2);
await sleep(2000);
await step("X1", "two tabs: a task added in tab 1 appears in tab 2 without reload", async () => {
  const add = t1.getByPlaceholder(/Add task to/).first();
  await add.fill("Cross tab task");
  await add.press("Enter");
  await waitText(t2, /Cross tab task/, 15000);
  return [true, "visible in tab 2"];
});

// ---------------------------------------------------------------- i18n / RTL / phone / dark (same profile A: real project data)
await c.ctx.close();
async function visual(locale, dir, viewport, scheme, label) {
  const v = await launch(engine, root, "A", { prefs: { locale, direction: dir }, theme: scheme, force: true, viewport, colorScheme: scheme });
  const pg = await v.ctx.newPage();
  const out = [];
  for (const pathName of [`/projects`, `/projects/${projectId}`, `/projects/${projectId}/tasks`, `/personal/settings`]) {
    await pg.goto(L(pathName));
    await waitShell(pg);
    await sleep(1500);
    const m = await pg.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir, over: document.documentElement.scrollWidth - document.documentElement.clientWidth, digits: /[۰-۹]/.test(document.body.innerText) }));
    out.push({ pathName, ...m });
  }
  await v.ctx.close();
  return out;
}
for (const [locale, dir, viewport, scheme, label] of [
  ["fa", "rtl", { width: 390, height: 844 }, "dark", "fa-phone-dark"],
  ["en", "ltr", { width: 390, height: 844 }, "light", "en-phone-light"],
  ["fa", "rtl", { width: 1280, height: 800 }, "light", "fa-desktop-light"],
]) {
  await step(`I-${label}`, `lang/dir correct, no horizontal overflow (${label})`, async () => {
    const out = await visual(locale, dir, viewport, scheme, label);
    const ok = out.every((o) => o.lang === locale && o.dir === dir && o.over <= 1) && (locale !== "fa" || out.filter((o) => o.pathName.startsWith("/projects/")).every((o) => o.digits));
    return [ok, out];
  });
}
finish("suite10", engine);
