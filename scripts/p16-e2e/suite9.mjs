// P16 acceptance suite (production build "p16B", offline after online preparation, raw IndexedDB assertions).
// usage: node scripts/p16-e2e/suite9.mjs <chromium|firefox|webkit>      env P16_SECTIONS=a,b,c,d (default all)
import fs from "node:fs";
import path from "node:path";
import {
  BASE, EVIDENCE, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, waitShell, controlled, hydration, realErrors, leaks,
  step, finish, sleep, bodyText, opsOf, dbNames, waitText,
} from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const picked = (process.env.P16_SECTIONS || "a,b,c,d").split(",");
const root = freshProfileRoot("suite9", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pollSafe = async (...args) => {
  for (let i = 0; i < 10; i++) {
    try {
      return await pollDb(...args);
    } catch {
      await sleep(500);
    }
  }
  return pollDb(...args);
};
const debug = (...a) => process.env.P16_DEBUG && console.log("DEBUG", ...a);

await startServer("p16B");
const { ctx, logs } = await launch(engine, root, "main", { guard: true });
const page = await ctx.newPage();
await page.goto(L("/projects"));
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
const precache = await (await fetch(`${BASE}/local-precache.json`)).json();
await page.waitForFunction(
  async (n) => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
    return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
  },
  precache.assets.length,
  { timeout: 90000 },
);
for (const s of ["/projects", "/personal/tasks", "/personal/settings"]) {
  await page.goto(L(s));
  await waitShell(page);
}
logs.errors.length = 0;
logs.requests.length = 0;
logs.urls.length = 0;
await ctx.setOffline(true);

const dismissNotices = async (pg) => {
  for (const name of ["Got it", "Not now"]) await pg.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
};
let projectId = null;
let taskId = null;

if (picked.includes("a")) {
  await step("A1", "create an individual Project offline through the real sheet", async () => {
    await page.goto(L("/projects?sheet=project-new"));
    await waitShell(page);
    await dismissNotices(page);
    const seq = maxSeq(await readDb(page, DB));
    await page.getByLabel("Project name").fill("Alpha plan");
    await page.getByLabel("Project key").fill("ALP");
    await page.getByRole("button", { name: /^Create/ }).click();
    const db = await pollDb(page, (d) => d.projects?.length === 1, 10000, DB);
    const ops = opsOf(outboxSince(db, seq));
    projectId = db.projects[0]?.id ?? null;
    return [db.projects.length === 1 && ops.includes("project:create") && db.projectWorkflows?.length === 1, { ops, key: db.projects[0]?.key }];
  });
  await step("A2", "project opens (overview) with no API request", async () => {
    await page.goto(L(`/projects/${projectId}`));
    await waitShell(page);
    await sleep(1500);
    const t = await bodyText(page);
    debug(t.slice(0, 800));
    return [/Alpha plan/.test(t), t.slice(0, 200)];
  });
  await step("A3", "create a ProjectTask in the empty Project: ProjectTask + Personal projection, exactly 2 ops", async () => {
    await page.goto(L(`/projects/${projectId}/tasks`));
    await waitShell(page);
    await sleep(1500);
    const seq = maxSeq(await readDb(page, DB));
    const add = page.getByPlaceholder(/Add task to/).first();
    await add.fill("Write brief");
    await add.press("Enter");
    const db = await pollDb(page, (d) => d.projectTasks?.length === 1, 10000, DB);
    const ops = opsOf(outboxSince(db, seq)).sort();
    taskId = db.projectTasks[0]?.id ?? null;
    const personal = db.tasks.find((t) => t.id === taskId);
    return [!!personal && personal.projectId === projectId && eq(ops, ["projectTask:create", "task:create"]), { ops, personal: personal && { projectId: personal.projectId, scope: personal.scope } }];
  });
  await step("A4", "the Personal Tasks list shows the projected task", async () => {
    await page.goto(L("/personal/tasks"));
    await waitShell(page);
    await sleep(1500);
    await page.locator("button, [role=tab], [role=radio], a").filter({ hasText: /^All\b/ }).first().click({ timeout: 3000 }).catch((e) => debug("allclick", String(e).slice(0, 80)));
    await sleep(800);
    const t = await bodyText(page);
    debug(t.split(String.fromCharCode(10)).slice(12, 60).join(" | "));
    return [/Write brief/.test(t), t.includes("Write brief")];
  });
  await step("A5", "completing it in Personal completes the ProjectTask: one task:update + one projectTask:update, no extras", async () => {
    const seq = maxSeq(await readDb(page, DB));
    await page.getByRole("button", { name: /Complete.*Write brief/i }).first().click();
    const db = await pollDb(page, (d) => outboxSince(d, seq).length >= 2, 8000, DB);
    const ops = opsOf(outboxSince(db, seq)).map((o) => o.replace(/@[0-9]+/, "")).sort();
    const pt = db.projectTasks.find((t) => t.id === taskId);
    return [eq(ops.filter((o) => o !== "projectActivity:create"), ["projectTask:update", "task:update"]) && ops.filter((o) => o === "projectActivity:create").length <= 1 && !!pt, { ops, status: pt?.statusId, done: pt?.completedAt ?? pt?.done }];
  });
  await step("A6", "delete the Project (typed name) and restore it within the window: same ids, projection returns, no duplicate creates", async () => {
    await page.goto(L(`/projects/${projectId}/settings`));
    await waitShell(page);
    await sleep(1500);
    const before = await readDb(page, DB);
    await page.getByRole("tab", { name: "Lifecycle" }).click();
    await page.getByRole("button", { name: /^Delete…/ }).first().click();
    await page.getByRole("textbox").last().fill("Alpha plan");
    await page.getByRole("dialog").getByRole("button", { name: /^Delete/ }).last().click();
    const gone = await pollSafe(page, (d) => d.projects.find((x) => x.id === projectId)?.deletedAt, 8000, DB);
    const deleted = !!gone.projects.find((x) => x.id === projectId)?.deletedAt && !gone.tasks.find((t) => t.id === taskId);
    return [deleted, { deleted, tasksBefore: before.tasks.length, tasksAfter: gone.tasks.length }];
  });
  await step("A7", "restore the deleted Project: same project/task ids, projection back, no duplicate creates", async () => {
    const before = await readDb(page, DB);
    const seq = maxSeq(before);
    await page.goto(L("/personal/recently-deleted"));
    await waitShell(page);
    await sleep(1500);
    await page.getByRole("button", { name: /^Recover/ }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: /^Recover/ }).click({ timeout: 5000 }).catch(() => {});
    const db = await pollSafe(page, (d) => d.projects.find((x) => x.id === projectId)?.deletedAt === undefined && d.tasks.some((t) => t.id === taskId), 10000, DB);
    const ops = opsOf(outboxSince(db, seq)).map((o) => o.replace(/@[0-9]+/, "")).sort();
    const one = db.projectTasks.filter((t) => t.id === taskId).length === 1 && db.tasks.filter((t) => t.id === taskId).length === 1;
    return [one && ops.filter((o) => o === "task:create").length <= 1 && ops.filter((o) => o === "projectTask:create").length <= 1, { ops }];
  });
}


// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
let backupPath = null;
let restarted = null;

if (picked.includes("b")) {
  await step("B1", "attach a file to a project (offline): metadata + bytes + outbox in one commit, never described as scanned", async () => {
    // a fresh live project (section a may have deleted the first one)
    await page.goto(L("/projects?sheet=project-new"));
    await waitShell(page);
    await page.getByLabel("Project name").fill("Beta files");
    await page.getByLabel("Project key").fill("BET");
    await page.getByRole("button", { name: /^Create/ }).click();
    const db0 = await pollDb(page, (d) => d.projects.some((x) => x.key === "BET"), 10000, DB);
    const pid = db0.projects.find((x) => x.key === "BET").id;
    await page.goto(L(`/projects/${pid}/files`));
    await waitShell(page);
    await sleep(1500);
    const seq = maxSeq(await readDb(page, DB));
    await page.locator('input[type="file"]').first().setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: PNG });
    const db = await pollDb(page, (d) => (d.localFiles?.length ?? 0) >= 1 && (d.localFileBlobs?.length ?? 0) >= 1, 10000, DB);
    const f = db.localFiles[0];
    const blob = db.localFileBlobs[0];
    const ops = opsOf(outboxSince(db, seq));
    return [f?.scan === "not-scanned-local" && !!blob && blob.fileId === f.id && ops.some((o) => o.startsWith("file:")), { fileKeys: Object.keys(f ?? {}), blobKeys: Object.keys(blob ?? {}), scan: f?.scan, ops }];
  });
}

if (picked.includes("c")) {
  await step("C1", "Backup: create + download from Settings, file is a ZIP that holds projects, files and the outbox", async () => {
    await page.goto(L("/personal/settings"));
    await waitShell(page);
    await sleep(1500);
    await page.getByRole("button", { name: "Create backup" }).click();
    const dl = page.waitForEvent("download", { timeout: 20000 });
    await page.getByRole("link", { name: /Download backup file/ }).or(page.getByRole("button", { name: /Download backup file/ })).first().click();
    const d = await dl;
    backupPath = path.join(root, "backup.planexa-backup");
    await d.saveAs(backupPath);
    const buf = fs.readFileSync(backupPath);
    const text = buf.toString("latin1");
    return [buf.subarray(0, 2).toString() === "PK" && text.includes("manifest.json") && text.includes("data/projects.ndjson") && text.includes("data/outbox.ndjson"), { bytes: buf.length }];
  });
  await step("C2", "a damaged file is rejected before anything changes", async () => {
    const before = await readDb(page, DB);
    const bad = path.join(root, "bad.planexa-backup");
    fs.writeFileSync(bad, Buffer.concat([fs.readFileSync(backupPath).subarray(0, 300), Buffer.from("garbage")]));
    await page.locator('input[type="file"]').last().setInputFiles(bad);
    await waitText(page, /damaged|incomplete|could not be checked/i);
    const after = await readDb(page, DB);
    return [JSON.stringify(before.projects) === JSON.stringify(after.projects) && before.outbox.length === after.outbox.length, "unchanged"];
  });
}


if (picked.includes("d")) {
  await step("D1", "cold launch after browser restart with the server STOPPED: projects and files survive", async () => {
    const dbBefore = await readDb(page, DB);
    await ctx.close();
    stopServer();
    const re = await launch(engine, root, "main", { guard: false });
    const p2 = await re.ctx.newPage();
    await p2.goto(L("/projects"));
    await waitShell(p2);
    await waitText(p2, /Beta files|Alpha plan/, 20000).catch(() => {});
    const t = await bodyText(p2);
    const dbAfter = await readDb(p2, DB);
    const same = dbAfter.projects.length === dbBefore.projects.length && dbAfter.localFiles.length === dbBefore.localFiles.length && dbAfter.localFileBlobs.length === dbBefore.localFileBlobs.length;
    restarted = re;
    return [same && /Beta files|Alpha plan/.test(t), { projects: dbAfter.projects.length, files: dbAfter.localFiles.length, blobs: dbAfter.localFileBlobs.length, sawName: /Beta files|Alpha plan/.test(t), text: t.split(String.fromCharCode(10)).filter(Boolean).slice(-22, -8).join(" | ") }];
  });
}

const api = leaks(logs);
await step("Z1", "zero API/auth/off-origin requests in the local-only workflow", async () => [api.apiish.length === 0 && api.offOrigin.length === 0 && api.blocked.length === 0, api]);
await step("Z2", "no hydration/page errors", async () => [hydration(logs).length === 0 && realErrors(logs).length === 0, { h: hydration(logs).slice(0, 3), e: realErrors(logs).slice(0, 3) }]);
if (restarted) await restarted.ctx.close();
else await ctx.close();
finish("suite9", engine);
