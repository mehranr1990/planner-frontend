// P16 suite 13: browser proof of quota / interrupted write, incomplete backup, interrupted restore.
// usage: node scripts/p16-e2e/suite13.mjs <chromium|firefox|webkit>   (quota section needs CDP = Chromium only; says so)
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import {
  BASE, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, record, maxSeq, outboxSince, opsOf,
} from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite13", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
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
  for (const s of ["/projects", "/personal/settings"]) {
    await pg.goto(L(s));
    await waitShell(pg);
  }
}
const rawBulkTasks = (pg, n) =>
  pg.evaluate(
    async ([name, count]) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open(name);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const base = await new Promise((res) => {
        const q = db.transaction("tasks").objectStore("tasks").getAll();
        q.onsuccess = () => res(q.result[0]);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction("tasks", "readwrite");
        const st = tx.objectStore("tasks");
        for (let i = 0; i < count; i++) st.put({ ...base, id: crypto.randomUUID(), title: `bulk ${i}`, description: "x".repeat(300), rev: 1, updatedAt: Date.now() });
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    },
    [DB, n],
  );
function patchManifest(src, dst, fn) {
  const buf = Buffer.from(fs.readFileSync(src));
  const nameAt = buf.indexOf("manifest.json");
  const lh = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), nameAt);
  const size = buf.readUInt32LE(lh + 22);
  const dataAt = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
  const text = buf.subarray(dataAt, dataAt + size).toString("utf8");
  const patched = fn(text);
  if (patched.length !== text.length) throw new Error("length changed");
  buf.write(patched, dataAt, "utf8");
  const crc = zlib.crc32(buf.subarray(dataAt, dataAt + size));
  buf.writeUInt32LE(crc, lh + 14);
  const cdh = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), buf.indexOf("manifest.json", buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))));
  buf.writeUInt32LE(crc, cdh + 16);
  fs.writeFileSync(dst, buf);
}

await startServer("p16B");
const a = await launch(engine, root, "A", { guard: false });
const pageA = await a.ctx.newPage();
await prepare(pageA);
await a.ctx.setOffline(true);
await dismiss(pageA);
let projectId = null;
await pageA.goto(L("/projects?sheet=project-new"));
await waitShell(pageA);
await pageA.getByLabel("Project name").fill("Quota test");
await pageA.getByLabel("Project key").fill("QTA");
await pageA.getByRole("button", { name: /^Create/ }).click();
projectId = (await pollDb(pageA, (d) => d.projects?.length === 1, 10000, DB)).projects[0].id;

// ---------------------------------------------------------------- quota / interrupted write (Chromium CDP only)
if (engine === "chromium") {
  await step("Q1", "tiny storage quota: the upload fails, the file is NAMED in the error, zero localFiles/localFileBlobs rows, outbox unchanged", async () => {
    await pageA.goto(L(`/projects/${projectId}/files`));
    await waitShell(pageA);
    await sleep(1200);
    const before = await readDb(pageA, DB);
    const cdp = await a.ctx.newCDPSession(pageA);
    const usage = await cdp.send("Storage.getUsageAndQuota", { origin: BASE });
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: BASE, quotaSize: Math.ceil(usage.usage) + 1024 });
    await sleep(1000);
    const big = Buffer.alloc(9 * 1024 * 1024, 7);
    await pageA.locator('input[type="file"]').first().setInputFiles({ name: "huge-image.png", mimeType: "image/png", buffer: big });
    await sleep(4000);
    const after = await readDb(pageA, DB);
    const text = await bodyText(pageA);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: BASE });
    const named = /huge-image\.png/.test(text);
    const none = (after.localFiles?.length ?? 0) === (before.localFiles?.length ?? 0) && (after.localFileBlobs?.length ?? 0) === (before.localFileBlobs?.length ?? 0) && after.outbox.length === before.outbox.length;
    return [named && none, { named, none, files: after.localFiles.length, blobs: after.localFileBlobs.length, snippet: text.split(String.fromCharCode(10)).filter((l) => /huge|storage|space|could not/i.test(l)).slice(0, 3) }];
  });
} else {
  record("Q1", "tiny storage quota (CDP Storage.overrideQuotaForOrigin)", true, `NOT RUN on ${engine}: no CDP quota override outside Chromium (unit proof only)`);
}

// ---------------------------------------------------------------- backup with bulk data
await pageA.goto(L("/personal/settings"));
await waitShell(pageA);
await rawBulkTasks(pageA, 20000);
await sleep(1000);
await pageA.reload();
await waitShell(pageA);
await sleep(1500);
await pageA.getByRole("button", { name: "Create backup" }).click();
const dl = pageA.waitForEvent("download", { timeout: 120000 });
await pageA.getByRole("link", { name: /Download backup file/ }).or(pageA.getByRole("button", { name: /Download backup file/ })).first().click();
const backupPath = path.join(root, "bulk.planexa-backup");
await (await dl).saveAs(backupPath);

await step("I1", "INCOMPLETE backup (manifest count patched, CRC fixed): rejected as incomplete, zero writes", async () => {
  const bad = path.join(root, "incomplete.planexa-backup");
  patchManifest(backupPath, bad, (t) => t.replace(/("projects"\s*:\s*\{[^}]*"count"\s*:\s*)1/, (m, g) => g + "2"));
  const before = await readDb(pageA, DB);
  await pageA.locator('input[type="file"]').last().setInputFiles(bad);
  await waitText(pageA, /incomplete|damaged|could not be checked/i, 20000);
  const after = await readDb(pageA, DB);
  const text = await bodyText(pageA);
  return [/incomplete|damaged/i.test(text) && before.tasks.length === after.tasks.length && before.outbox.length === after.outbox.length, { shown: text.split(String.fromCharCode(10)).filter((l) => /incomplete|damaged|checked/i.test(l)).slice(0, 2) }];
});
await a.ctx.close();

// ---------------------------------------------------------------- interrupted restore: kill the browser mid-restore, reopen, rollback
const b = await launch(engine, root, "B", { guard: false });
const pageB = await b.ctx.newPage();
await pageB.goto(L("/personal/settings"));
await waitShell(pageB);
await sleep(2000);
await dismiss(pageB);
const emptyB = await readDb(pageB, DB);
let killed = false;
let partialRows = null;
await step("K1", "restore killed mid-way (browser context closed after 'Restoring…'): not a finished restore", async () => {
  await pageB.locator('input[type="file"]').last().setInputFiles(backupPath);
  await waitText(pageB, /Backup from/i, 60000);
  await pageB.getByText("Into an empty profile").click();
  await waitText(pageB, /Preview/i, 60000);
  await pageB.getByRole("button", { name: "Restore now" }).click();
  await waitText(pageB, /Restoring…/i, 15000);
  let partial = null;
  for (let i = 0; i < 600 && partial === null; i++) {
    const n = await pageB.evaluate(async (name) => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const c = await new Promise((res) => { const q = db.transaction("tasks").objectStore("tasks").count(); q.onsuccess = () => res(q.result); });
      db.close();
      return c;
    }, DB).catch(() => -1);
    if (n > 0 && n < 20000) partial = n;
    if (n >= 20000) break;
    await sleep(40);
  }
  await b.ctx.close();
  killed = true;
  partialRows = partial;
  return [partial !== null, { killedWithCommittedRows: partial }];
});
const c = await launch(engine, root, "B", { guard: false });
const pageC = await c.ctx.newPage();
await pageC.goto(L("/personal/settings"));
await waitShell(pageC);
await step("K2", "reopened: interrupted/finished state is consistent — fully rolled back: identical to the pre-restore profile (a restore that finished before the kill is reported as a FAIL = inconclusive)", async () => {
  // The restore is only recoverable after its heartbeat is stale (30 s); the app closes a stale restore on open.
  await sleep(33000);
  await pageC.reload();
  await waitShell(pageC);
  await sleep(4000);
  const now = await readDb(pageC, DB);
  const journal = (now.backupJournal ?? []).map((j) => j.state);
  const rolledBack = now.tasks.length === emptyB.tasks.length && now.projects.length === emptyB.projects.length && now.outbox.length === emptyB.outbox.length;
  const full = now.tasks.length >= 20000 && now.projects.length === 1;
  const text = await bodyText(pageC);
  const banner = /interrupted/i.test(text);
  return [rolledBack && partialRows !== null, { killedWithCommittedRows: partialRows, inconclusiveIfFull: full, rolledBack, full, journal, tasks: now.tasks.length, projects: now.projects.length, bannerStillShown: banner }];
});
await c.ctx.close();
finish("suite13", engine);
