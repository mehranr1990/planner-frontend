// P14/P15 acceptance suite 1: offline-core. Prepare online (SW controlled, precache), kill the server, then drive REAL screens offline.
// usage: node scripts/p14p15-e2e/suite1.mjs <chromium|firefox|webkit>      (needs build B: see run-all.sh)
// Every check reads the raw IndexedDB (readDb) and compares ROW + exact OUTBOX tuples; nothing is driven through test hooks.
import {
  BASE, NET_ERR, U, launch, startServer, stopServer, serverUp, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, opsOf, open, waitShell, controlled,
  bodyText, enDigits, waitText, createViaUi, quickAdd, clickUndo, taskByTitle, tehranDay, hydration, realErrors, leaks, record, step, finish, sleep,
} from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("offline-core", engine);

// ---------------------------------------------------------------- online preparation
const pid = await startServer("B");
let { ctx, logs } = await launch(engine, root, "main", { guard: true });
const precache = await (await fetch(`${BASE}/local-precache.json`)).json();
let page = await ctx.newPage();
await page.goto(U("/tasks"));
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
await step("P0", "online first load: shell + SW controlled; no hydration error", async () => [hydration(logs).length === 0, { hydration: hydration(logs), precacheAssets: precache.assets.length }]);
await step("P1", "precache complete: every manifest asset is in the local cache", async () => {
  await page.waitForFunction(
    async (n) => {
      const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
      return keys.length > 0 && (await (await caches.open(keys[0])).keys()).length >= n;
    },
    precache.assets.length,
    { timeout: 90000 },
  );
  const info = await page.evaluate(async () => {
    const keys = (await caches.keys()).filter((k) => k.startsWith("local-") && k !== "local-meta");
    return { keys, entries: (await (await caches.open(keys[0])).keys()).length };
  });
  return [info.entries >= precache.assets.length, { ...info, expected: precache.assets.length }];
});

// Visit every screen once while online (warms nothing the offline run relies on: the SW precache must answer them; this only proves they exist).
const SCREENS = ["/tasks", "/tasks/create", "", "/my-day", "/calendar", "/inbox", "/brain-dump", "/shutdown", "/goals", "/habits", "/finance", "/journal", "/notes", "/focus", "/insights", "/review", "/settings", "/planning"];
const db0 = await readDb(page);
await step("DB0", "profile DB planexa-local-device at the full schema (Dexie v10 => IDB 100) with every P14/P15 table", async () => {
  const need = ["tasks", "outbox", "drafts", "captureInbox", "captureBrainDump", "captureGoals", "planBlocks", "financeTransactions", "financeBudgets", "habits", "notesJournal", "notesNotes", "focusSession", "focusPending", "timeEntry", "reviewWeekly"];
  const missing = need.filter((s) => !db0.stores.includes(s));
  return [db0.version === 100 && missing.length === 0, { version: db0.version, missing }];
});

// ---------------------------------------------------------------- Next unavailable + browser offline
stopServer();
await sleep(600);
await step("OFF0", "Next server stopped (connection refused)", async () => [!(await serverUp()), `pid ${pid} killed`]);
await ctx.setOffline(true);
logs.console.length = 0;

// cold launch + refresh + direct URLs
await step("C1", "cold refresh offline on /tasks (same document reloaded)", async () => {
  await page.reload();
  await waitShell(page);
  return [new URL(page.url()).pathname.startsWith("/local/personal/tasks"), page.url()];
});
for (const s of SCREENS) {
  const id = `URL${s || "/overview"}`;
  await step(id, `direct URL ${s || "(overview)"} offline renders its real screen (shell booted, not the refusal notice)`, async () => {
    await page.goto(U(s));
    await waitShell(page);
    await page.waitForFunction(() => (document.querySelector("#main-content")?.innerText ?? "").length > 40, null, { timeout: 15000 });
    const refused = await page.locator('[data-local-screen="not-available"]').count();
    const pathOk = new URL(page.url()).pathname.startsWith("/local/personal");
    return [refused === 0 && pathOk, { refused, path: new URL(page.url()).pathname }];
  });
}
await step("C3", "never-visited arbitrary id boots the shell offline (client not-found, no crash)", async () => {
  await page.goto(U(`/tasks/zzz-arbitrary-${Date.now()}`));
  await waitShell(page);
  await sleep(600);
  return [realErrors(logs).length === 0, realErrors(logs).slice(0, 3)];
});

// ---------------------------------------------------------------- TASKS
const TASK = "off-task-alpha";
let snap = await readDb(page);
let seq = maxSeq(snap);
let taskId = null;
await step("T1", "create a task (create screen): exact row rev 1 + exactly [task:create]", async () => {
  await createViaUi(page, TASK);
  const db = await pollDb(page, (d) => !!taskByTitle(d, TASK));
  const t = taskByTitle(db, TASK);
  taskId = t?.id;
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [!!t && t.rev === 1 && t.title === TASK && o.length === 1 && o[0][0] === "task" && o[0][1] === "create" && o[0][2] === t.id && o[0][4] === "pending", { row: t && { id: t.id, rev: t.rev, done: t.done }, outbox: o }];
});
await step("T2", "edit (description on the detail screen): rev 2, exactly [task:update@1]", async () => {
  await open(page, `/tasks/${taskId}`);
  const area = page.getByLabel("Description");
  await area.fill("edited offline");
  await area.press("Tab"); // blur saves
  const db = await pollDb(page, (d) => d.tasks.find((r) => r.id === taskId)?.description === "edited offline");
  const t = db.tasks.find((r) => r.id === taskId);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [t?.rev === 2 && t.description === "edited offline" && o.length === 1 && o[0][1] === "update" && o[0][3] === 1, { rev: t?.rev, outbox: o }];
});
await step("T3", "complete: status done, done=1, exactly [task:update@2]", async () => {
  await page.getByRole("button", { name: "Complete", exact: true }).click();
  const db = await pollDb(page, (d) => d.tasks.find((r) => r.id === taskId)?.done === 1);
  const t = db.tasks.find((r) => r.id === taskId);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [t?.done === 1 && t.status === "done" && t.rev === 3 && o.length === 1 && o[0][1] === "update" && o[0][3] === 2, { status: t?.status, rev: t?.rev, completedAt: t?.completedAt, outbox: o }];
});
await step("T4", "delete + Undo: delete@3 + tombstone, then Undo restores the row (task:create) and clears the tombstone", async () => {
  await open(page, `/tasks/${taskId}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  const gone = await pollDb(page, (d) => !d.tasks.some((r) => r.id === taskId));
  const afterDelete = { rows: gone.tasks.some((r) => r.id === taskId), tomb: gone.tombstones.filter((x) => x.id === taskId).map((x) => ({ rev: x.rev, entityType: x.entityType })), outbox: outboxSince(gone, seq) };
  await clickUndo(page);
  const back = await pollDb(page, (d) => d.tasks.some((r) => r.id === taskId));
  const o = outboxSince(back, seq);
  seq = maxSeq(back);
  const row = back.tasks.find((r) => r.id === taskId);
  return [
    afterDelete.rows === false && afterDelete.tomb.length === 1 && afterDelete.outbox.length === 1 && afterDelete.outbox[0][1] === "delete" && afterDelete.outbox[0][3] === 3 &&
      !!row && back.tombstones.every((x) => x.id !== taskId) && o.length === 2 && o[1][0] === "task" && o[1][1] === "create" && o[1][2] === taskId,
    { afterDelete, afterUndoOps: opsOf(o), restoredRev: row?.rev, restoredDone: row?.done },
  ];
});

// ---------------------------------------------------------------- INBOX (capture -> convert), BRAIN DUMP
await step("I1", "inbox capture: captureInbox row + exactly [inboxItem:create]", async () => {
  await open(page, "/inbox");
  await page.getByLabel("Capture to inbox").fill("inbox-offline-one");
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  const db = await pollDb(page, (d) => d.captureInbox.some((r) => JSON.stringify(r).includes("inbox-offline-one")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [db.captureInbox.length === 1 && o.length === 1 && o[0][0] === "inboxItem" && o[0][1] === "create", { rows: db.captureInbox.length, outbox: o }];
});
await step("I2", "convert to task (Process card -> Task): atomic convert = task row + inbox marker, exactly {task:create, inboxItem:update}; then the screen's own default-duration task:update@1", async () => {
  const tasksBefore = (await readDb(page)).tasks.length;
  // Process card (one item waiting): its Task destination; the keyboard shortcut "t" is the same action.
  const card = page.locator('[data-slot="inbox-process"]');
  const taskBtn = card.getByRole("button", { name: /Task$/ }).first();
  if (await taskBtn.count()) await taskBtn.click();
  else await page.keyboard.press("t");
  // The screen converts atomically (inbox.atomicConvert) and THEN patches durationMinutes in a second write (use-inbox-actions.ts, same as online).
  const db = await pollDb(page, (d) => d.tasks.length === tasksBefore + 1 && d.outbox.some((x) => x.entityType === "task" && x.op === "update" && (x.seq ?? 0) > seq), 10000);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  const inbox = db.captureInbox[0];
  const first2 = o.slice(0, 2).map((x) => `${x[0]}:${x[1]}`).sort();
  const t = db.tasks.find((x) => x.title === "inbox-offline-one");
  return [db.tasks.length === tasksBefore + 1 && o.length === 3 && first2.join() === "inboxItem:update,task:create" && o[2][0] === "task" && o[2][1] === "update" && o[2][3] === 1 && o[2][2] === t?.id && inbox?.state === "processed" && inbox?.taskId === t?.id && t?.rev === 2 && t?.durationMinutes != null, { first2, inboxRow: inbox, task: t && { id: t.id, rev: t.rev, durationMinutes: t.durationMinutes }, outbox: o }];
});
await step("B1", "brain dump: page row saved + [brainDumpPage:create]", async () => {
  await open(page, "/brain-dump");
  const box = page.getByPlaceholder(/on your mind/);
  await box.click();
  await box.fill("dump-offline-line");
  await waitText(page, /Saved/);
  const db = await pollDb(page, (d) => d.captureBrainDump.some((r) => JSON.stringify(r).includes("dump-offline-line")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [db.captureBrainDump.length >= 1 && o.length >= 1 && o.every((x) => x[0] === "brainDumpPage") && o[0][1] === "create", { rows: db.captureBrainDump.length, outbox: o }];
});

// ---------------------------------------------------------------- GOAL + link a task, HABIT, JOURNAL, NOTE
let goalId = null;
await step("G1", "goal create via the sheet: captureGoals row + [goal:create]", async () => {
  await open(page, "/goals");
  await page.getByRole("button", { name: /^New goal$|Create a goal/ }).first().click();
  await page.getByRole("textbox", { name: "Title" }).fill("goal-offline");
  await page.getByRole("button", { name: "Create goal" }).click();
  const db = await pollDb(page, (d) => d.captureGoals.some((r) => JSON.stringify(r).includes("goal-offline")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  goalId = db.captureGoals.find((r) => JSON.stringify(r).includes("goal-offline"))?.id;
  return [!!goalId && o.length === 1 && o[0][0] === "goal" && o[0][1] === "create", { goalId, outbox: o }];
});
await step("G2", "link a task to the goal: task row gets goalId, outbox has task:update", async () => {
  await open(page, "/tasks?tab=all");
  await quickAdd(page, "goal-linkable");
  await pollDb(page, (d) => !!taskByTitle(d, "goal-linkable"));
  seq = maxSeq(await readDb(page));
  await open(page, `/goals/${goalId}?tab=linked`);
  await page.getByRole("button", { name: "Link a task" }).click();
  await page.getByRole("menuitem", { name: /goal-linkable/ }).click();
  const db = await pollDb(page, (d) => taskByTitle(d, "goal-linkable")?.goalId === goalId);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [taskByTitle(db, "goal-linkable")?.goalId === goalId && o.some((x) => x[0] === "task" && x[1] === "update"), { goalTitle: taskByTitle(db, "goal-linkable")?.goalTitle, outbox: o }];
});
await step("H1", "habit create (sheet) + check today: habit rows and [habit:create, habit:update@1]", async () => {
  await open(page, "/habits");
  await page.getByRole("button", { name: "New habit" }).first().click();
  await page.getByRole("textbox", { name: "Name" }).fill("Stretch");
  await page.getByRole("button", { name: "Create habit" }).click();
  await pollDb(page, (d) => d.habits.length === 1);
  await page.getByRole("button", { name: /^Stretch: not done yet/ }).first().click();
  const db = await pollDb(page, (d) => d.habits[0]?.rev >= 2);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [db.habits.length === 1 && o.length === 2 && o[0][0] === "habit" && o[0][1] === "create" && o[1][1] === "update" && o[1][3] === 1, { rev: db.habits[0]?.rev, outbox: o }];
});
const JOURNAL = "zebracrossing offline reflection";
await step("J1", "journal entry save, then reopen after reload: notesJournal row + [journal:create]", async () => {
  await open(page, "/journal");
  const box = page.getByRole("textbox", { name: "Reflection" });
  await box.fill(JOURNAL);
  await waitText(page, /Saved ·/);
  const db = await pollDb(page, (d) => d.notesJournal.some((r) => JSON.stringify(r).includes("zebracrossing")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  await page.reload();
  await waitShell(page);
  await page.waitForFunction((t) => [...document.querySelectorAll("textarea,input")].some((e) => e.value === t), JOURNAL, { timeout: 10000 });
  return [db.notesJournal.length === 1 && o.length >= 1 && o.every((x) => x[0] === "journal") && o[0][1] === "create", { outbox: o, reopened: true }];
});
let noteId = null;
await step("N1", "note create (title + New note): notesNotes row + [note:create]", async () => {
  await open(page, "/notes");
  await page.getByLabel("Note title").fill("note-offline");
  await page.getByRole("button", { name: "New note" }).click();
  const db = await pollDb(page, (d) => d.notesNotes.some((r) => JSON.stringify(r).includes("note-offline")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  noteId = db.notesNotes[0]?.id;
  return [db.notesNotes.length === 1 && o.length === 1 && o[0][0] === "note" && o[0][1] === "create", { noteId, outbox: o }];
});

// ---------------------------------------------------------------- FINANCE (budget in the empty state, expense add/edit/delete/undo)
let txId = null;
await step("F1", "finance: set budget (empty state) -> budget definition + period rows + [finance-budget:create, finance-budget-period:create] (round 2 mirrors the month budget as a budget period, one transaction)", async () => {
  await open(page, "/finance");
  await page.getByRole("button", { name: "Set budget" }).click();
  await page.getByLabel(/Monthly budget/).fill("5000000");
  await page.getByRole("button", { name: "Save budget" }).click();
  const db = await pollDb(page, (d) => d.financeBudgetDefs.length === 1 && d.financeBudgetPeriods.length === 1);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  return [db.financeBudgetDefs.length === 1 && db.financeBudgetPeriods.length === 1 && JSON.stringify(db.financeBudgetPeriods[0]).includes("50000000") && o.length === 2 && o.map((x) => `${x[0]}:${x[1]}`).sort().join() === "finance-budget-period:create,finance-budget:create", { def: db.financeBudgetDefs[0], period: db.financeBudgetPeriods[0], outbox: o }];
});
await step("F2", "expense add 12000 Toman / Food: row amountRial 120000.00 + accountId of the new Personal IRR ledger account + [finance-account:create, finance-transaction:create]", async () => {
  await open(page, "/finance");
  await page.getByRole("button", { name: "Add expense" }).first().click();
  await page.getByLabel(/^Amount \(/).fill("12000"); // "Amount (Toman)"; the keypad group is "Amount keypad"
  await page.getByLabel("Category").getByText("Food", { exact: true }).click();
  await page.getByRole("button", { name: "Save expense" }).click();
  const db = await pollDb(page, (d) => d.financeTransactions.length === 1);
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  txId = db.financeTransactions[0]?.id;
  const r = db.financeTransactions[0];
  // The first add attaches the oldest live IRR ledger account (online accountId()), creating "Personal" in the same transaction.
  const acct = db.financeAccounts?.[0];
  return [r?.amountRial === "120000.00" && r.amountToman === 12000 && r.rev === 1 && db.financeAccounts?.length === 1 && acct?.name === "Personal" && acct.currency === "IRR" && r.accountId === acct.id && o.length === 2 && o[0][0] === "finance-account" && o[0][1] === "create" && o[1][0] === "finance-transaction" && o[1][1] === "create", { row: r, account: acct, outbox: o }];
});
await step("F3", "expense edit (25000) = reverse + correct: [finance-transaction:update@1 (original -> REVERSED), create (reversal), create (replacement, new id, rev 1, amountRial 250000.00)]", async () => {
  await page.getByRole("tab", { name: "Transactions" }).click();
  await page.getByRole("button", { name: /^Edit Food/ }).first().click();
  const amount = page.getByLabel(/^Amount \(/);
  await amount.fill("25000");
  await page.getByRole("button", { name: "Save changes" }).click();
  const db = await pollDb(page, (d) => d.financeTransactions[0]?.amountRial === "250000.00");
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  const r = db.financeTransactions[0];
  const hist = db.financeTxHistory ?? [];
  const orig = hist.find((x) => x.id === txId);
  txId = r?.id; // the replacement has a NEW id (as online /correct)
  return [db.financeTransactions.length === 1 && r?.rev === 1 && r.replacesId === orig?.id && orig?.state === "REVERSED" && orig.rev === 2 && hist.length === 2 && o.length === 3 && o[0][1] === "update" && o[0][3] === 1 && o[1][1] === "create" && o[2][1] === "create", { row: r, history: hist.map((x) => ({ id: x.id, effect: x.effect, state: x.state })), outbox: o }];
});
await step("F4", "expense delete + Undo: delete = [update@1 (REVERSED), create (reversal)], nothing erased, no tombstone; Undo = ONE create of a new posting (new id, restoredFromId)", async () => {
  await page.getByRole("button", { name: /^Delete Food/ }).first().click();
  const confirm = page.getByRole("alertdialog");
  if (await confirm.count()) await confirm.getByRole("button", { name: /Delete/ }).click();
  const gone = await pollDb(page, (d) => d.financeTransactions.length === 0);
  const del = outboxSince(gone, seq);
  const tomb = gone.tombstones.filter((x) => x.entityType === "finance-transaction").map((x) => ({ id: x.id, rev: x.rev }));
  // the toast stack still holds "Expense saved / updated" (their Undo would delete the expense again): use the "Deleted" toast's own Undo
  await page.locator("li[data-tone]").filter({ hasText: /Deleted/ }).getByRole("button", { name: /^Undo/ }).click({ timeout: 8000 });
  const back = await pollDb(page, (d) => d.financeTransactions.length === 1);
  const o = outboxSince(back, seq);
  seq = maxSeq(back);
  const restored = back.financeTransactions[0];
  return [del.length === 2 && del[0][1] === "update" && del[0][3] === 1 && del[1][1] === "create" && tomb.length === 0 && (gone.financeTxHistory ?? []).length >= 2 && o.length === 3 && o[2][1] === "create" && restored?.restoredFromId === txId && restored.id !== txId && restored.rev === 1, { deleteOps: del, tomb, afterUndo: opsOf(o), restored: restored && { id: restored.id, rev: restored.rev, amountRial: restored.amountRial } }];
});

// ---------------------------------------------------------------- WEEKLY REVIEW
await step("R1", "weekly review: reflect step saved + finished -> reviewWeekly row + [weeklyReview:*]", async () => {
  await open(page, "/review");
  await page.waitForFunction(() => /\/review\/.+/.test(location.pathname) || /Not enough week yet/.test(document.body.innerText), null, { timeout: 15000 });
  if (/Not enough week yet/.test(await bodyText(page))) await page.getByRole("link", { name: "Review last week" }).click(); // early in the week: review the previous one
  await page.waitForFunction(() => /\/review\/.+/.test(location.pathname), null, { timeout: 15000 });
  await page.goto(page.url().split("?")[0] + "?step=reflect");
  await waitShell(page);
  await page.getByLabel("What went well").fill("calm mornings offline");
  await page.getByRole("button", { name: /Finish review/ }).click();
  await page.getByRole("heading", { name: "Week reviewed" }).waitFor({ timeout: 15000 });
  const db = await pollDb(page, (d) => d.reviewWeekly.some((r) => r.completedAt != null || JSON.stringify(r).includes("completedAt")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  // Finish writes (review-screen.tsx header): the weekly review row, the #weekly Journal entry (create + update) and the CARRY-OVER routes (an unfinished task moves day).
  const carried = o.filter((x) => x[0] === "task").every((x) => x[1] === "update" && db.tasks.find((t) => t.id === x[2])?.status !== "done");
  const wr = o.filter((x) => x[0] === "weeklyReview");
  return [db.reviewWeekly.length === 1 && wr.length === 1 && wr[0][1] === "create" && o.every((x) => ["weeklyReview", "journal", "task"].includes(x[0])) && carried, { review: db.reviewWeekly[0], outbox: o }];
});

// ---------------------------------------------------------------- CALENDAR (events), SCHEDULE onto the timeline
await step("E1", "calendar event, all-day: block row + [block:create] (events are plan blocks)", async () => {
  await open(page, "/calendar?calendarEvent=new");
  await page.getByRole("dialog").getByLabel("Title").fill("event-allday");
  const sw = page.getByRole("switch", { name: "All-day Event" });
  if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  const db = await pollDb(page, (d) => d.planBlocks.some((r) => JSON.stringify(r).includes("event-allday")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  const r = db.planBlocks.find((x) => JSON.stringify(x).includes("event-allday"));
  return [!!r && o.length >= 1 && o.every((x) => x[0] === "block") && o[0][1] === "create", { row: r, outbox: o }];
});
await step("E2", "calendar event, timed 09:00-10:30: block row (calendarKind EVENT) + [block:create]", async () => {
  await open(page, "/calendar?calendarEvent=new");
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("Title").fill("event-timed");
  const sw = dlg.getByRole("switch", { name: "All-day Event" });
  if ((await sw.getAttribute("aria-checked")) === "true") await sw.click();
  await dlg.getByLabel("Start time").fill("09:00");
  await dlg.getByLabel("End time").fill("10:30");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  const db = await pollDb(page, (d) => d.planBlocks.some((r) => JSON.stringify(r).includes("event-timed")));
  const o = outboxSince(db, seq);
  seq = maxSeq(db);
  const r = db.planBlocks.find((x) => JSON.stringify(x).includes("event-timed"));
  return [!!r && JSON.stringify(r).includes("09:00") && o.length >= 1 && o[0][0] === "block" && o[0][1] === "create", { row: r, outbox: o }];
});
await step("S1", "schedule an unscheduled task onto the timeline (My Day, S auto-fit): block row + task row (time set) in one go, with Undo offered", async () => {
  // Depends on the time of day (a free gap inside working hours is needed): the page clock is pinned to 08:00 Tehran today.
  const p = await ctx.newPage();
  await p.clock.setFixedTime(new Date(`${tehranDay()}T08:00:00+03:30`));
  await p.goto(U("/tasks?tab=all"));
  await waitShell(p);
  await quickAdd(p, "sched-me today ~30m");
  const created = await pollDb(p, (d) => !!taskByTitle(d, "sched-me"));
  const t0 = taskByTitle(created, "sched-me");
  const before = maxSeq(created);
  const blocksBefore = created.planBlocks.length;
  await p.goto(U("/my-day"));
  await waitShell(p);
  await p.getByRole("list", { name: "Unscheduled tasks" }).getByText(/sched-me/).click();
  await p.keyboard.press("s");
  const noGap = await p.getByText(/No free gap left/).count();
  const db = await pollDb(p, (d) => d.planBlocks.length === blocksBefore + 1, 6000);
  const t1 = taskByTitle(db, "sched-me");
  const o = outboxSince(db, before);
  // the page clock is per BROWSER CONTEXT: hand the real time back so later steps (focus timer) run on a moving clock
  await p.clock.setSystemTime(Date.now());
  await p.clock.resume();
  await p.close();
  seq = maxSeq(db);
  return [noGap === 0 && db.planBlocks.length === blocksBefore + 1 && t1?.time != null && t0?.time == null && o.some((x) => x[0] === "block") && o.some((x) => x[0] === "task" && x[1] === "update"), { noGap, taskTimeBefore: t0?.time, taskTimeAfter: t1?.time, taskDate: t1?.date, outbox: o }];
});

// ---------------------------------------------------------------- FOCUS timer: start -> navigate -> reload -> elapsed from stored timestamps -> finish
await step("FO1", "focus timer: start, navigate away, reload: still running, elapsed matches the STORED timestamps; finish -> timeEntry + outbox", async () => {
  await open(page, "/focus");
  await page.getByRole("button", { name: "Just a timer" }).click();
  const start = page.getByRole("button", { name: "Start focus" });
  if (await start.isVisible().catch(() => false)) await start.click();
  let db = await pollDb(page, (d) => d.focusSession[0]?.session?.status === "running");
  const s0 = db.focusSession[0]?.session;
  await sleep(2500);
  await open(page, "/tasks"); // navigate away
  await page.goto(U("/focus")); // hard load
  await waitShell(page);
  await page.getByRole("timer").waitFor({ timeout: 15000 });
  db = await readDb(page);
  const s1 = db.focusSession[0]?.session;
  const now = await page.evaluate(() => Date.now());
  const shown = enDigits(await page.getByRole("timer").innerText()).match(/(\d+):(\d+)/);
  const shownSec = shown ? Number(shown[1]) * 60 + Number(shown[2]) : -1;
  const expectSec = Math.round((s1.durationMs - ((now - s1.runningSince) + s1.accumulatedMs)) / 1000);
  const running = s1.status === "running" && s1.startedAt === s0.startedAt && s1.runningSince === s0.runningSince;
  // The product records time per FINISHED CYCLE (timer.closePhase): "Finish session" before the cycle ends banks nothing, exactly
  // like the online screen. So the test lets the 25-minute cycle run out by moving the page clock forward (the stored timestamps are
  // untouched: the elapsed time is derived from them), then ends the session.
  await page.clock.install({ time: now });
  await page.clock.fastForward((s1.durationMs - ((now - s1.runningSince) + s1.accumulatedMs)) + 5000);
  const mid = await pollDb(page, (d) => d.timeEntry.length === 1, 10000);
  await page.getByRole("button", { name: "Finish session" }).click().catch(() => undefined); // break phase waits (autoStartNext off): may already be complete
  const fin = await pollDb(page, (d) => d.timeEntry.length === 1 && d.focusSession[0]?.session?.status === "complete", 10000);
  const o = outboxSince(fin, seq).filter((x) => x[0] === "timeEntry");
  const te = fin.timeEntry[0];
  seq = maxSeq(fin);
  return [
    running && Math.abs(shownSec - expectSec) <= 3 && mid.timeEntry.length === 1 && !!te && Math.abs(te.durationMs - s1.durationMs) <= 1000 && te.startMs === s1.runningSince && te.source === "focus" && te.taskId === null && o.length === 1 && o[0][1] === "create" && fin.outbox.find((x) => x.entityId === te.id)?.opId === te.opId,
    { running, shownSec, expectSec, startedAt: s1.startedAt, entry: te && { durationMs: te.durationMs, startMs: te.startMs, runningSince: s1.runningSince, days: te.days, opId: te.opId }, timeEntryOps: o },
  ];
});

// ---------------------------------------------------------------- INSIGHTS (honest empty state) and SEARCH
await step("IN1", "insights: coverage note from device records + an honest low-data state ('Not enough data yet' or 'Collecting · X of Y'), no invented patterns", async () => {
  await open(page, "/insights");
  await page.locator('[data-local-slot="insights-coverage"]').waitFor({ timeout: 15000 });
  const cov = enDigits(await page.locator('[data-local-slot="insights-coverage"]').innerText()); // digits follow the person's digit preference
  const text = enDigits(await bodyText(page));
  // With ZERO days of data the screen says "Not enough data yet"; with a few days it says "Collecting · have of need" (insights.json states.noData / states.partial|collecting).
  const m = cov.match(/(\d+) of the period's (\d+) days have data/);
  const state = /Not enough data yet/.test(text) ? "noData" : /Collecting · \d+ of \d+/.test(text) ? "collecting" : "other";
  const patterns = /Which habits go with better days|Average mood|Best focus hours/i.test(text); // a pattern card must not appear on a handful of days
  return [!!m && state !== "other" && (Number(m[1]) === 0 ? state === "noData" : true) && !patterns, { coverage: cov, state, patterns, snippet: text.match(/Collecting · [^\n]*/)?.[0] }];
});
await step("SR1", "search via the command palette (Ctrl+K) finds personal content offline", async () => {
  // The local frame has no ShellProvider/CommandPalette mount (src/local/boot/local-frame.tsx): this is expected to FAIL if the palette is not reachable.
  await open(page, "/tasks");
  await page.keyboard.press("Control+K");
  const box = page.getByRole("combobox", { name: "Search pages" });
  await box.waitFor({ timeout: 3000 });
  await box.fill("goal-offline");
  await page.getByRole("option", { name: /goal-offline/ }).first().waitFor({ timeout: 8000 });
  return [true, "palette reachable and found the goal"];
});
await step("SR2", "journal search finds the saved entry offline", async () => {
  await open(page, "/journal");
  const box = page.getByLabel(/Search entries|Search words/).first();
  await box.fill("zebracrossing");
  await page.getByText(/zebracrossing/).first().waitFor({ timeout: 8000 });
  return [true, "found"];
});

// ---------------------------------------------------------------- whole-run network / error assertions
await step("NET1", "ZERO requests to /api, /auth, get-session or any non-origin host during the whole run (online prep + offline)", async () => {
  const l = leaks(logs);
  return [l.apiish.length === 0 && l.offOrigin.length === 0 && l.blocked.length === 0, { ...l, requests: logs.urls.length }];
});
await step("NET2", "no page errors, no hydration errors, no precache miss in the offline phase", async () => {
  const miss = logs.console.filter((l) => /NOT precached/.test(l));
  return [realErrors(logs).length === 0 && hydration(logs).length === 0 && miss.length === 0, { errors: realErrors(logs).slice(0, 5), hydration: hydration(logs), miss }];
});

// ---------------------------------------------------------------- browser restart, server still down
const finalDb = await readDb(page);
await ctx.close();
({ ctx, logs } = await launch(engine, root, "main", { guard: true }));
await ctx.setOffline(true);
page = await ctx.newPage();
await step("RS1", "after a full browser restart with the server still down: cold launch to a local record; every store identical", async () => {
  await page.goto(U("/tasks?tab=all"));
  await waitShell(page);
  await waitText(page, /goal-linkable|sched-me/);
  const after = await readDb(page);
  const diff = finalDb.stores.filter((s) => JSON.stringify(finalDb[s]) !== JSON.stringify(after[s]));
  const l = leaks(logs);
  return [diff.length === 0 && l.apiish.length === 0 && l.offOrigin.length === 0, { differingStores: diff, tasks: after.tasks.length, outbox: after.outbox.length, leaks: l }];
});
await ctx.close();
finish("suite1", engine);
