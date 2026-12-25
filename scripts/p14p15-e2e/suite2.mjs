// P14/P15 acceptance suite 2: multi-tab + profiles. Same-record edits in two tabs, live cross-tab refresh, durable per-tab drafts,
// device/account profile isolation, Focus isolation per profile DB, legacy bare Focus keys (unassigned, Adopt / Discard, never auto-attributed).
// usage: node scripts/p14p15-e2e/suite2.mjs <chromium|firefox|webkit>      (needs build B)
// Account profiles are wired WITHOUT test hooks by writing the registry's activeProfile row (lib.mjs setActiveAccount): see its comment.
import {
  BASE, U, TZ, launch, startServer, freshProfileRoot, readDb, readDbIfExists, pollDb, maxSeq, outboxSince, opsOf, open, waitShell, controlled,
  bodyText, waitText, createViaUi, taskByTitle, tehranDay, setActiveAccount, dbNameOf, dbNames, hydration, realErrors, record, step, finish, sleep,
} from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("multi-tab", engine);
await startServer("B");
let { ctx, logs } = await launch(engine, root, "main");
const first = await ctx.newPage();
await first.goto(U("/tasks"));
await waitShell(first);
await first.reload();
await waitShell(first);
await controlled(first);
await first.close();

const newTab = async (p) => {
  const t = await ctx.newPage();
  await open(t, p);
  return t;
};
const priorityOf = (t) => String(t?.priority ?? "").toLowerCase();

// ---------------------------------------------------------------- same record edited in two tabs (tasks: repository replans on the fresh row)
let tid = null;
let seq = 0;
await step("MT0", "seed: one task through the create screen (rev 1, [task:create])", async () => {
  const p = await ctx.newPage();
  await createViaUi(p, "conflict-task");
  const db = await readDb(p);
  tid = taskByTitle(db, "conflict-task")?.id;
  seq = maxSeq(db);
  await p.close();
  return [!!tid && taskByTitle(db, "conflict-task").rev === 1 && db.outbox.length === 1, { tid, outbox: db.outbox.length }];
});
await step("MT1", "two tabs edit DIFFERENT fields of one task (A: description, B: priority): both survive (merge), rev chain 1->2->3, baseRevs exactly [1,2]", async () => {
  const a = await newTab(`/tasks/${tid}`);
  const b = await newTab(`/tasks/${tid}`); // loaded at rev 1, stays stale
  await a.getByLabel("Description").fill("desc-A");
  await a.getByLabel("Description").press("Tab");
  await pollDb(a, (d) => d.tasks.find((r) => r.id === tid)?.rev === 2);
  await b.getByRole("button", { name: /^Priority/ }).click();
  await b.getByRole("menuitem", { name: /high/i }).click();
  const db = await pollDb(b, (d) => d.tasks.find((r) => r.id === tid)?.rev === 3);
  const t = db.tasks.find((r) => r.id === tid);
  const o = outboxSince(db, seq);
  await a.close();
  await b.close();
  return [t.rev === 3 && t.description === "desc-A" && priorityOf(t) === "high" && o.length === 2 && o[0][3] === 1 && o[1][3] === 2, { rev: t.rev, description: t.description, priority: t.priority, outbox: o }];
});
await step("MT2", "two tabs edit the SAME field (description): both writes recorded in order, baseRevs unique and consecutive; final row = later writer (tasks are last-writer-wins by design; Notes show a conflict, next check)", async () => {
  const probe = await newTab("/tasks");
  const before = maxSeq(await readDb(probe));
  await probe.close();
  const a = await newTab(`/tasks/${tid}`);
  const b = await newTab(`/tasks/${tid}`);
  await a.getByLabel("Description").fill("same-A");
  await a.getByLabel("Description").press("Tab");
  await pollDb(a, (d) => d.tasks.find((r) => r.id === tid)?.description === "same-A");
  await b.getByLabel("Description").fill("same-B");
  await b.getByLabel("Description").press("Tab");
  const db = await pollDb(b, (d) => d.tasks.find((r) => r.id === tid)?.description === "same-B");
  const o = db.outbox.filter((x) => (x.seq ?? 0) > before && x.entityId === tid).sort((x, y) => x.seq - y.seq);
  const t = db.tasks.find((r) => r.id === tid);
  const bases = o.map((x) => x.baseRev);
  await a.close();
  await b.close();
  return [o.length === 2 && new Set(bases).size === 2 && bases[1] === bases[0] + 1 && JSON.stringify(o[0].payload).includes("same-A") && t.rev === bases[1] + 1, { bases, finalRev: t.rev, finalDescription: t.description, firstPayloadHasA: JSON.stringify(o[0].payload).includes("same-A") }];
});

// ---------------------------------------------------------------- Notes: If-Match conflict UI, no silent overwrite
let noteId = null;
await step("MT3", "Notes: stale second save shows 'This record changed elsewhere'; DB keeps A's text; explicit 'Read current version; keep my draft' then Save succeeds; baseRevs strictly chained; revision history has A", async () => {
  const p = await newTab("/notes");
  await p.getByLabel("Note title").fill("conflict-note");
  await p.getByRole("button", { name: "New note" }).click();
  let db = await pollDb(p, (d) => d.notesNotes.length === 1);
  noteId = db.notesNotes[0].id;
  const before = maxSeq(db);
  await p.close();
  const a = await newTab(`/notes/${noteId}`);
  const b = await newTab(`/notes/${noteId}`); // stale: loaded at revision 1
  await a.getByRole("textbox", { name: "Markdown content" }).fill("A-text");
  await a.locator("p[role=status]", { hasText: "Saved" }).waitFor({ timeout: 10000 });
  await pollDb(a, (d) => JSON.stringify(d.notesNotes[0]).includes("A-text"));
  await b.getByRole("textbox", { name: "Markdown content" }).fill("B-text");
  await b.getByText("This record changed elsewhere").waitFor({ timeout: 12000 });
  db = await readDb(b);
  const keptA = JSON.stringify(db.notesNotes[0]).includes("A-text") && !JSON.stringify(db.notesNotes[0]).includes("B-text");
  const draftKept = (await b.getByRole("textbox", { name: "Markdown content" }).inputValue()) === "B-text";
  await b.getByRole("button", { name: "Read current version; keep my draft" }).click();
  // the note editor's Save is type=button; the second "Save" on the page is the disabled submit of the "New folder" form
  await b.getByRole("button", { name: "Save", exact: true }).and(b.locator("button[type=button]")).click();
  db = await pollDb(b, (d) => JSON.stringify(d.notesNotes[0]).includes("B-text"), 10000);
  const o = outboxSince(db, before).filter((x) => x[0] === "note");
  const revs = db.notesRevisions.map((r) => JSON.stringify(r));
  await a.close();
  await b.close();
  return [keptA && draftKept && o.length >= 2 && o.every((x, i) => i === 0 || x[3] > o[i - 1][3]) && revs.some((r) => r.includes("A-text")), { keptA, draftKept, noteOps: opsOf(o), revisionRows: db.notesRevisions.length, revisionHasA: revs.some((r) => r.includes("A-text")) }];
});

// ---------------------------------------------------------------- cross-tab live refresh
await step("MT4", "cross-tab live refresh: a task created in tab B appears in tab A (no reload) within 2 s", async () => {
  const a = await newTab("/tasks?tab=all");
  const b = await ctx.newPage();
  await createViaUi(b, "live-b-task");
  const t0 = Date.now();
  await waitText(a, /live-b-task/, 2000);
  const ms = Date.now() - t0;
  await a.close();
  await b.close();
  return [ms <= 2000, { msAfterBCommitted: ms }];
});

// ---------------------------------------------------------------- durable drafts per tab
await step("MT5", "durable drafts: two tabs type different create-form drafts -> two rows keyed route:task-create:*, each tab restores ITS OWN after reload", async () => {
  const a = await newTab("/tasks/create");
  const b = await newTab("/tasks/create");
  await a.getByLabel("Title").first().fill("DRAFT-A");
  await b.getByLabel("Title").first().fill("DRAFT-B");
  const db = await pollDb(a, (d) => d.drafts.filter((x) => /^route:task-create:/.test(x.key)).length === 2);
  const rows = db.drafts.map((d) => ({ key: d.key, title: d.value?.title })).sort((x, y) => String(x.title).localeCompare(String(y.title)));
  await a.reload();
  await b.reload();
  await a.getByLabel("Title").first().waitFor();
  await b.getByLabel("Title").first().waitFor();
  await sleep(600);
  const va = await a.getByLabel("Title").first().inputValue();
  const vb = await b.getByLabel("Title").first().inputValue();
  await a.close();
  await b.close();
  return [rows.length >= 2 && rows[0].key !== rows[1].key && va === "DRAFT-A" && vb === "DRAFT-B", { rows, va, vb }];
});

// ---------------------------------------------------------------- device / account profile isolation (A -> B -> A)
const page = await ctx.newPage();
await open(page, "/tasks?tab=all");
const profileTasks = async (userId, path = "/tasks?tab=all") => {
  const id = await setActiveAccount(page, userId);
  await page.goto(U(path));
  await waitShell(page);
  return id;
};
let idA = null;
let idB = null;
await step("PR1", "device profile -> account A -> account B -> account A: each profile is its own IndexedDB; tasks and outboxes never cross; A's data is back after the round trip", async () => {
  const dev = await readDb(page);
  const devTitles = dev.tasks.map((t) => t.title).sort();
  idA = await profileTasks("user-a");
  await createViaUi(page, "A-task-1");
  idB = await profileTasks("user-b");
  const bText = await bodyText(page);
  await createViaUi(page, "B-task-1");
  await profileTasks("user-a");
  await waitText(page, /A-task-1/);
  const aText = await bodyText(page);
  const names = await dbNames(page);
  const dbA = await readDbIfExists(page, dbNameOf(idA));
  const dbB = await readDbIfExists(page, dbNameOf(idB));
  const devAfter = await readDbIfExists(page, "planexa-local-device");
  const titles = (d) => d?.tasks.map((t) => t.title).sort();
  return [
    !bText.includes("A-task-1") && aText.includes("A-task-1") && !aText.includes("B-task-1") &&
      JSON.stringify(titles(dbA)) === JSON.stringify(["A-task-1"]) && JSON.stringify(titles(dbB)) === JSON.stringify(["B-task-1"]) &&
      JSON.stringify(titles(devAfter)) === JSON.stringify(devTitles) && dbA.outbox.length === 1 && dbB.outbox.length === 1 && dbA.outbox[0].entityId !== dbB.outbox[0].entityId,
    { idA, idB, databases: names.filter((n) => /planexa-local-/.test(n)), deviceTasks: devTitles.length, aOutbox: dbA?.outbox.length, bOutbox: dbB?.outbox.length },
  ];
});

// ---------------------------------------------------------------- Focus per profile + legacy bare keys
const entry = (opId, attempts = 1) => ({ opId, day: tehranDay(), endAt: Date.now() - 3600000, ms: 1500000, timezone: TZ, cycle: 1, attempts, durable: true });
const seedLegacy = (list) => page.evaluate((l) => localStorage.setItem("mp-focus-pending-entries", JSON.stringify(l)), list);
const legacyKeys = () => page.evaluate(() => ({ pending: localStorage.getItem("mp-focus-pending-entries"), marker: localStorage.getItem("mp-focus-legacy-state") }));
const focusRows = async (id) => {
  const d = await readDbIfExists(page, dbNameOf(id));
  return d && { pending: d.focusPending.map((x) => x.opId), entries: d.timeEntry.map((x) => x.opId), session: d.focusSession.length, day: d.focusDay.length };
};
const goFocus = async (userId) => {
  const id = await setActiveAccount(page, userId);
  await page.goto(U("/focus"));
  await waitShell(page);
  await sleep(1200);
  return id;
};
const PANEL = /Earlier Focus data found on this device/;
const idDevice = "device";
await step("FC1", "legacy bare Focus keys in the DEVICE profile: shown as unassigned (Adopt/Discard offered); NOT auto-attributed (device DB has no focus rows)", async () => {
  await goFocus(null);
  await seedLegacy([entry("legacy-op-A1")]);
  await page.reload();
  await waitShell(page);
  await page.getByText(PANEL).waitFor({ timeout: 10000 });
  const rows = await focusRows(idDevice);
  const adopt = await page.getByRole("button", { name: "Adopt into this profile" }).count();
  const discard = await page.getByRole("button", { name: "Discard" }).count();
  return [adopt === 1 && discard >= 1 && rows.pending.length === 0 && rows.entries.length === 0 && (await legacyKeys()).pending !== null, { adopt, discard, rows }];
});
await step("FC2", "same bare keys seen from account A: still unassigned, A's DB empty (never attributed to whichever profile opens)", async () => {
  await goFocus("user-a");
  await page.getByText(PANEL).waitFor({ timeout: 10000 });
  const rows = await focusRows(idA);
  return [rows.pending.length === 0 && rows.entries.length === 0 && rows.session === 0, rows];
});
await step("FC3", "Adopt in A (explicit click): A's DB gets the cycle (focusPending/timeEntry); panel gone; failed-entry banner shown in A; device DB and B DB untouched", async () => {
  await page.getByRole("button", { name: "Adopt into this profile" }).click();
  await page.getByText(PANEL).waitFor({ state: "detached", timeout: 10000 });
  const a = await focusRows(idA);
  const banner = await page.getByText("Focus time not saved yet").count();
  const dev = await focusRows(idDevice);
  const b = await focusRows(idB);
  const inA = [...a.pending, ...a.entries].filter((x) => x === "legacy-op-A1");
  return [inA.length === 1 && banner >= 1 && dev.pending.length === 0 && dev.entries.length === 0 && b.pending.length === 0 && b.entries.length === 0, { a, banner, dev, b }];
});
let sessionA = null;
await step("FC4", "A starts a timer (focusSession row in A's DB only)", async () => {
  await page.getByRole("button", { name: "Just a timer" }).click();
  const start = page.getByRole("button", { name: "Start focus" });
  if (await start.isVisible().catch(() => false)) await start.click();
  const d = await pollDb(page, (x) => x.focusSession[0]?.session?.status === "running", 8000, dbNameOf(idA));
  sessionA = d.focusSession[0]?.session;
  const b = await focusRows(idB);
  return [sessionA?.status === "running" && b.session === 0, { status: sessionA?.status, startedAt: sessionA?.startedAt, bSession: b.session }];
});
await step("FC5", "account B never sees A's entries, pending queue or running session: B DB has no focus rows, no banner, no running chip, no legacy panel (marker says adopted)", async () => {
  await goFocus("user-b");
  const text = await bodyText(page);
  const b = await focusRows(idB);
  return [b.pending.length === 0 && b.entries.length === 0 && b.session === 0 && b.day === 0 && !/Focus time not saved yet/.test(text) && !PANEL.test(text) && !/Back to focus/.test(text), { b, banner: /Focus time not saved yet/.test(text), panel: PANEL.test(text) }];
});
await step("FC6", "new bare data in B: unassigned again; Discard asks for confirmation, then removes only the bare keys; A's rows are untouched", async () => {
  await seedLegacy([entry("legacy-op-B2")]);
  await page.reload();
  await waitShell(page);
  await page.getByText(PANEL).waitFor({ timeout: 10000 });
  const bBefore = await focusRows(idB);
  await page.getByRole("button", { name: "Discard" }).first().click();
  const dlg = page.getByRole("alertdialog");
  await dlg.waitFor({ timeout: 5000 });
  const stillThere = (await legacyKeys()).pending !== null; // asking must not delete anything yet
  await dlg.getByRole("button", { name: "Discard" }).click();
  await page.getByText(PANEL).waitFor({ state: "detached", timeout: 10000 });
  const keys = await legacyKeys();
  const a = await focusRows(idA);
  const b = await focusRows(idB);
  return [bBefore.pending.length === 0 && stillThere && keys.pending === null && JSON.parse(keys.marker).status === "discarded" && b.pending.length === 0 && b.entries.length === 0 && a.pending.includes("legacy-op-A1") && a.session === 1, { keys, a, b }];
});
await step("FC7", "back in A: the same running session (same startedAt) and the adopted cycle are still there", async () => {
  await goFocus("user-a");
  const d = await readDb(page, dbNameOf(idA));
  const s = d.focusSession[0]?.session;
  return [s?.status === "running" && s.startedAt === sessionA.startedAt && d.focusPending.some((x) => x.opId === "legacy-op-A1") && (await page.getByRole("timer").count()) === 1, { startedAt: s?.startedAt, pending: d.focusPending.map((x) => x.opId) }];
});
await step("ERR", "no page errors, no hydration errors during the run", async () => [realErrors(logs).length === 0 && hydration(logs).length === 0, { errors: realErrors(logs).slice(0, 5), hydration: hydration(logs) }]);
await ctx.close();
finish("suite2", engine);
