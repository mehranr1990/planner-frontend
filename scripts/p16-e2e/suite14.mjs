// P16 suite 14: Project form drafts (fill -> reload -> restored; cleared on save), Documents, and offline voice (fake media device).
// usage: node scripts/p16-e2e/suite14.mjs <chromium|firefox|webkit>   (voice needs a fake microphone: Chromium + Firefox flags; WebKit says so)
import { BASE, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, waitShell, controlled, step, finish, sleep, bodyText, waitText, record, maxSeq, outboxSince, opsOf } from "../p14p15-e2e/lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("suite14", engine);
const DB = "planexa-local-device";
const L = (p = "") => `${BASE}/local${p}`;
const dismiss = async (pg) => {
  for (const name of ["Got it", "Not now"]) await pg.getByRole("button", { name }).click({ timeout: 800 }).catch(() => {});
};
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
let h = await launch(engine, root, "main", { guard: false });
let page = await h.ctx.newPage();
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
await h.ctx.setOffline(true);

await step("F1", "New-project sheet draft: typed name survives a reload, and creating clears it", async () => {
  await page.goto(L("/projects?sheet=project-new"));
  await waitShell(page);
  await dismiss(page);
  await page.getByLabel("Project name").fill("Draft survives");
  await sleep(900);
  const d1 = await readDb(page, DB);
  const stored = d1.drafts.some((d) => JSON.stringify(d.value).includes("Draft survives"));
  await page.reload();
  await waitShell(page);
  await sleep(1500);
  const restored = (await page.getByLabel("Project name").inputValue().catch(() => "")) === "Draft survives";
  await page.getByLabel("Project key").fill("DRF");
  await page.getByRole("button", { name: /^Create/ }).click();
  const d2 = await pollSafe(page, (d) => d.projects?.length === 1 && !d.drafts.some((x) => JSON.stringify(x.value).includes("Draft survives")), 10000, DB);
  return [stored && restored && d2.projects.length === 1 && !d2.drafts.some((x) => JSON.stringify(x.value).includes("Draft survives")), { stored, restored, draftsLeft: d2.drafts.length }];
});
let projectId = null;
await step("F2", "task add row draft survives a reload; Enter creates the task and clears the draft", async () => {
  projectId = (await readDb(page, DB)).projects[0].id;
  await page.goto(L(`/projects/${projectId}/tasks`));
  await waitShell(page);
  await sleep(1500);
  const add = page.getByPlaceholder(/Add task to/).first();
  await add.fill("Half typed task");
  await sleep(900);
  await page.reload();
  await waitShell(page);
  await sleep(1800);
  const back = await page.getByPlaceholder(/Add task to/).first().inputValue();
  await page.getByPlaceholder(/Add task to/).first().press("Enter");
  const d = await pollSafe(page, (x) => x.projectTasks?.length === 1 && !x.drafts.some((r) => JSON.stringify(r.value).includes("Half typed task")), 10000, DB);
  return [back === "Half typed task" && d.projectTasks.length === 1, { back }];
});
await step("F3", "Settings > General edit survives a reload", async () => {
  await page.goto(L(`/projects/${projectId}/settings`));
  await waitShell(page);
  await sleep(1500);
  const name = page.getByLabel("Name").first();
  await name.fill("Draft survives (edited)");
  await sleep(900);
  await page.reload();
  await waitShell(page);
  await sleep(1800);
  const v = await page.getByLabel("Name").first().inputValue();
  return [v === "Draft survives (edited)", v];
});

await step("DOC1", "Documents: create a page offline, save a second version, outbox carries no body text", async () => {
  await page.goto(L(`/projects/${projectId}/documents`));
  await waitShell(page);
  await sleep(1500);
  const seq = maxSeq(await readDb(page, DB));
  await page.getByRole("button", { name: "New document" }).first().click();
  await sleep(600);
  await page.getByLabel("Title").first().fill("Spec page");
  await page.getByPlaceholder("Write here…").first().fill("SECRET-BODY-TEXT first version");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await pollSafe(page, (x) => (x.projectDocuments?.length ?? 0) === 1, 10000, DB);
  await sleep(800);
  await page.getByText("Spec page", { exact: true }).first().click().catch(() => {});
  await sleep(800);
  await page.getByRole("textbox").last().fill("SECRET-BODY-TEXT second version");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  const d = await pollSafe(page, (x) => (x.projectDocuments?.length ?? 0) === 1, 10000, DB);
  const ops = opsOf(outboxSince(d, seq));
  const leak = JSON.stringify(d.outbox).includes("SECRET-BODY-TEXT");
  return [d.projectDocuments.length === 1 && d.projectDocumentVersions.length >= 2 && !leak && ops.some((o) => o.startsWith("projectDocument:")), { ops, leak }];
});

// ---------------------------------------------------------------- offline voice with a FAKE microphone
if (engine === "webkit") {
  record("V1", "offline voice recording with a fake media device", true, "NOT RUN on webkit: no fake-device switch in the desktop WebKit harness (unit proof only)");
} else {
  await h.ctx.close();
  stopServer();
  await sleep(500);
  await startServer("p16B");
  const extra = engine === "chromium" ? { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"], permissions: ["microphone"] } : { firefoxUserPrefs: { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true } };
  h = await launch(engine, root, "main", { guard: false, extra });
  page = await h.ctx.newPage();
  await page.goto(L("/personal/inbox"));
  await waitShell(page);
  await dismiss(page);
  await page.getByRole("link", { name: "Record a voice note" }).click();
  await sleep(1200);
  await step("V1", "record 2 s with a fake microphone offline, save to Inbox: file + bytes + voice row + inbox item, ops exactly file/voice-capture/inboxItem", async () => {
    await h.ctx.setOffline(true);
    const seq = maxSeq(await readDb(page, DB));
    await page.getByRole("button", { name: "Start recording" }).click();
    await sleep(2500);
    await page.getByRole("button", { name: "Stop and save" }).click();
    await waitText(page, /Recording saved on this device/i, 20000);
    await page.getByRole("button", { name: "Save to Inbox" }).click();
    await waitText(page, /Saved to Inbox/i, 15000);
    const d = await pollSafe(page, (x) => (x.localVoiceCaptures?.length ?? 0) === 1 && x.captureInbox?.some((i) => i.voiceFileId), 10000, DB);
    const ops = opsOf(outboxSince(d, seq)).map((o) => o.replace(/@[0-9]+/, "")).sort();
    const wavOk = d.localFiles.some((f) => f.mime === "audio/wav" && f.sizeBytes > 44 && f.scan === "not-scanned-local");
    return [wavOk && JSON.stringify(ops) === JSON.stringify(["file:create", "inboxItem:create", "voice-capture:create"]), { ops, files: d.localFiles.map((f) => [f.mime, f.sizeBytes]) }];
  });
  await step("V2", "after browser restart with the server STOPPED the recording plays from the inbox; removing it purges file, bytes and voice row in one transaction", async () => {
    await h.ctx.close();
    stopServer();
    await sleep(800);
    h = await launch(engine, root, "main", { guard: false, extra });
    page = await h.ctx.newPage();
    await page.goto(L("/personal/inbox"));
    await waitShell(page);
    await sleep(2500);
    await page.getByRole("button", { name: "Play recording" }).first().click();
    await page.waitForSelector("audio[src^='blob:']", { timeout: 15000 });
    const seq = maxSeq(await readDb(page, DB));
    page.once("dialog", (dlg) => dlg.accept());
    await page.getByRole("button", { name: "Remove recording" }).first().click();
    const d = await pollSafe(page, (x) => (x.localVoiceCaptures?.length ?? 1) === 0 && (x.localFileBlobs?.length ?? 1) === 0, 10000, DB);
    const ops = opsOf(outboxSince(d, seq)).map((o) => o.replace(/@[0-9]+/, "")).sort();
    return [d.localVoiceCaptures.length === 0 && d.localFileBlobs.length === 0 && ops.includes("file:delete") && ops.includes("voice-capture:delete") && ops.includes("inboxItem:update"), { ops }];
  });
}
await h.ctx.close().catch(() => {});
finish("suite14", engine);
