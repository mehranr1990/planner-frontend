// P14/P15 round 3, suite 8: the round-3 changes on the production build (B), offline after an online preparation (like suite 7), raw IndexedDB assertions.
//   (a) recurring tasks = independent occurrence tasks: two tabs of one profile, concurrent materialisation, complete, cancel series, delete/undo master
//   (b) finance reverse/correct chain: edit / delete / Undo / double Undo, Ledger history panel, Add-expense attaches (or creates) the 'Personal' IRR ledger account
//   (c) legacy upgrade: round-2 shaped rows (series with exceptions, plain finance rows, a tombstone) seeded with raw IndexedDB into a profile DB that
//       lacks the two new stores, then opened with build B
//   (d) i18n pass: en/fa x 390x844/desktop x light/dark for the Repeat control, RecurrencePanel, bell + Notifications page, Settings notices, archive-note confirm
// usage: node scripts/p14p15-e2e/suite8.mjs <chromium|firefox|webkit>      env P14_SECTIONS=a,b,d,c runs a subset (default all, in that order)
// Expected strings are READ from src/messages (and the local settings notes module), never typed here.
import fs from "node:fs";
import path from "node:path";
import {
  BASE, ROOT, EVIDENCE, U, launch, startServer, stopServer, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, open, waitShell, controlled, hydration, realErrors, leaks,
  step, finish, sleep, bodyText, enDigits, tehranDay, opsOf, setActiveAccount, dbNameOf, record,
} from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const picked = (process.env.P14_SECTIONS || "a,b,d,c").split(",");
const root = freshProfileRoot("suite8", engine);

// ---------------------------------------------------------------- catalogue (read from the message files)
const json = (loc, file) => JSON.parse(fs.readFileSync(path.join(ROOT, "src/messages", loc, `${file}.json`), "utf8"));
const CAT = {};
for (const loc of ["en", "fa"]) CAT[loc] = { personal: json(loc, "personal"), tasks: json(loc, "tasks"), shell: json(loc, "shell"), services: json(loc, "services"), settings: json(loc, "settings"), center: json(loc, "notificationCenter") };
const get = (o, p) => p.split(".").reduce((x, k) => (x == null ? undefined : x[k]), o);
const cat = (loc, file, p) => {
  const v = get(CAT[loc][file], p);
  if (typeof v !== "string") throw new Error(`catalogue ${loc}/${file}: ${p} is not a string`);
  return v;
};
const RT = CAT.en.personal.runtime;
const TK = CAT.en.tasks;
const { settingsMessages: SM } = await import(new URL("../../src/local/repos/settings/messages.ts", import.meta.url).href);

const addDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (list) => [...list].sort();
const sig = (o) => sorted(o.map((x) => `${x[0]}:${x[1]}${x[3] != null ? "@" + x[3] : ""}`));
const rawPut = (page, dbName, store, row) =>
  page.evaluate(
    async ([n, s, r]) => {
      const db = await new Promise((res, rej) => {
        const q = indexedDB.open(n);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction(s, "readwrite");
        tx.objectStore(s).put(r);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    },
    [dbName, store, row],
  );
const outboxRows = (db, seq) => db.outbox.filter((o) => (o.seq ?? 0) > seq).sort((a, b) => a.seq - b.seq);

// ---------------------------------------------------------------- online preparation (as suite 7), then offline
await startServer("B");
const { ctx, logs } = await launch(engine, root, "main", { guard: true });
if (process.env.P14_DEBUG) ctx.on("page", (pg) => pg.on("pageerror", (e) => console.log("PAGEERR", pg.url(), e.stack ?? String(e))));
const page = await ctx.newPage();
await page.goto(U("/tasks"));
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
for (const s of ["", "/finance", "/notes", "/settings", "/notifications", "/tasks/create", "/inbox"]) {
  await page.goto(U(s));
  await waitShell(page);
}
stopServer();
await sleep(600);
await ctx.setOffline(true);
logs.console.length = 0;
logs.errors.length = 0; // the online warm-up loop navigates away from pages mid-fetch (WebKit reports the truncated RSC/JSON body as "SyntaxError: Unexpected EOF" at /inbox); the offline suite below is what Z1 judges
logs.requests.length = 0;
logs.urls.length = 0;
await page.goto(U("/tasks"));
await waitShell(page);

const env = {
  seq: maxSeq(await readDb(page)),
  async mark() {
    this.seq = maxSeq(await readDb(page));
  },
  async delta(pred = () => true, timeout = 10000) {
    const db = await pollDb(page, pred, timeout);
    const o = outboxSince(db, this.seq);
    const rows = outboxRows(db, this.seq);
    this.seq = maxSeq(db);
    return { db, o, rows };
  },
};
const settle = async (...pages) => {
  await Promise.all(pages.map((p) => p.reload()));
  await Promise.all(pages.map((p) => waitShell(p)));
  await sleep(2500);
};
const state = {};

// ================================================================ (a) recurring tasks
async function sectionA() {
  const T = tehranDay();
  const D7 = addDay(T, 7);
  const title = `s8-rec-${Date.now() % 1e6}`;
  await open(page, "/tasks");
  const tab2 = await ctx.newPage();
  await open(tab2, "/tasks");

  const report = (db, seriesId) => {
    const maps = db.taskRecurrenceOccurrences.filter((m) => m.seriesId === seriesId);
    const occ = db.tasks.filter((t) => t.recurrenceSeriesId === seriesId && t.recurrenceOccurrenceId);
    return {
      maps: maps.length,
      uniqueKeys: new Set(maps.map((m) => `${m.seriesId}@${m.localDate}`)).size,
      mapDates: sorted(maps.map((m) => m.localDate)),
      occTasks: occ.length,
      uniqueTaskIds: new Set(occ.map((t) => t.id)).size,
      uniqueTaskDates: new Set(occ.map((t) => t.date)).size,
      allKeysMatchId: maps.every((m) => m.id === `${m.seriesId}@${m.localDate}`),
    };
  };
  const createSeries = async (name) => {
    await open(page, "/tasks/create");
    await page.getByLabel(TK.create.fields.title).first().fill(name);
    const sw = page.getByRole("switch", { name: TK.create.fields.repeat, exact: true });
    if (!(await sw.isVisible())) await page.getByRole("button", { name: TK.create.more.toggle, exact: false }).first().click(); // the panel stays open after the first use
    await sw.waitFor({ timeout: 10000 });
    if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
    await env.mark();
    await page.getByRole("button", { name: "Create task" }).click();
    await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
    return env.delta((d) => d.tasks.filter((t) => t.title === name && t.recurrenceOccurrenceId).length >= 2);
  };

  let A = null;
  await step("A1", "tab 1 creates a weekly repeating task: ONE hidden master + ONE series + occurrence tasks for today and today+7 (stable v5 ids), mapping rows keyed seriesId@date; exact outbox", async () => {
    const { db, o } = await createSeries(title);
    const master = db.tasks.find((t) => t.title === title && !t.recurrenceOccurrenceId);
    const series = db.taskRecurrences.find((s) => s.taskId === master?.id);
    const maps = db.taskRecurrenceOccurrences.filter((m) => m.seriesId === series?.id).sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
    A = { masterId: master?.id, seriesId: series?.id, maps, seriesRow: JSON.stringify(series), master: JSON.stringify(master) };
    const want = [["task", "create", master.id, null, "pending"], ["taskRecurrence", "create", series.id, null, "pending"], ["task", "update", master.id, 1, "pending"], ...maps.flatMap((m) => [["task", "create", m.taskId, null, "pending"], ["taskRecurrenceOccurrence", "create", m.id, null, "pending"]])];
    const r = report(db, series.id);
    return [
      !!master && master.recurring === true && master.recurrenceSeriesId === series.id && !master.recurrenceOccurrenceId && eq(r.mapDates, [T, D7]) && r.occTasks === 2 && r.uniqueKeys === 2 &&
        maps.every((m) => m.state === "PENDING" && /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(m.taskId) && db.tasks.some((t) => t.id === m.taskId && t.date === m.localDate && t.status === "open")) && eq(o, want),
      { report: r, outbox: o },
    ];
  });

  const snapshot = async () => {
    const db = await readDb(page);
    return { db, rep: report(db, A.seriesId), titleRows: db.tasks.filter((t) => t.title === title).length, seq: maxSeq(db) };
  };
  const stable = (s, base, label) => ({
    ok: s.rep.maps === 2 && s.rep.uniqueKeys === 2 && s.rep.occTasks === 2 && s.rep.uniqueTaskIds === 2 && s.rep.uniqueTaskDates === 2 && s.rep.allKeysMatchId && s.titleRows === 3 && s.seq === base.seq,
    detail: { label, rep: s.rep, titleRows: s.titleRows, newOps: s.seq - base.seq },
  });
  let base = null;
  await step("A2", "both tabs reloaded AT THE SAME TIME three times (materialiser mounted once per open in each): still exactly one occurrence task per date and one mapping row per key; NO new outbox op", async () => {
    base = await snapshot();
    const results = [];
    for (let i = 0; i < 3; i++) {
      await settle(page, tab2);
      results.push(stable(await snapshot(), base, `round ${i + 1}`));
    }
    return [results.every((r) => r.ok), results.map((r) => r.detail)];
  });
  await step("A3", "scannedThrough cache wiped on the series row (forces both tabs to re-scan the whole window) + concurrent reload x2: still one task per date, one mapping per key, no new op; the series row is back to the same definition (rev unchanged)", async () => {
    const db = await readDb(page);
    const row = JSON.parse(JSON.stringify(db.taskRecurrences.find((s) => s.id === A.seriesId)));
    delete row.scannedThrough;
    await rawPut(page, "planexa-local-device", "taskRecurrences", row);
    const results = [];
    for (let i = 0; i < 2; i++) {
      await settle(page, tab2);
      results.push(stable(await snapshot(), base, `rescan ${i + 1}`));
    }
    const after = (await readDb(page)).taskRecurrences.find((s) => s.id === A.seriesId);
    return [results.every((r) => r.ok) && after.rev === row.rev && eq(after.rule, row.rule) && after.scannedThrough === D7, { results: results.map((r) => r.detail), scannedThrough: after.scannedThrough, rev: after.rev }];
  });
  await step("A4", "reopen: tab 2 closed, a NEW tab opens the master's detail while tab 1 reloads: still no duplicate and no new op", async () => {
    await tab2.close();
    const tab3 = await ctx.newPage();
    await Promise.all([tab3.goto(U(`/tasks/${A.masterId}`)), page.reload()]);
    await Promise.all([waitShell(tab3), waitShell(page)]);
    await sleep(2500);
    const s = await snapshot();
    const r = stable(s, base, "reopen");
    state.tab2 = tab3;
    return [r.ok, r.detail];
  });
  const tabB = () => state.tab2;
  await step("A5", "the Tasks list shows the occurrence once (the hidden master is not listed): exactly one row titled like the series", async () => {
    await open(page, "/tasks");
    await page.getByText(title, { exact: false }).first().waitFor({ timeout: 10000 });
    const n = await page.getByText(title, { exact: false }).count();
    return [n === 1, { rows: n }];
  });
  await step("A6", "complete the occurrence from the Tasks screen: the OCCURRENCE TASK is done (rev 1->2), its mapping row DONE (rev 2); the other occurrence, the series row and the master are untouched; EXACTLY [task:update@1, taskRecurrenceOccurrence:update@1]; then reload both tabs: nothing re-created", async () => {
    await env.mark();
    const m0 = A.maps[0];
    await page.getByLabel(`Complete ${title}`, { exact: true }).first().click();
    const { db, o } = await env.delta((d) => d.taskRecurrenceOccurrences.find((m) => m.id === m0.id)?.state === "DONE");
    const occ = db.tasks.find((t) => t.id === m0.taskId);
    const map = db.taskRecurrenceOccurrences.find((m) => m.id === m0.id);
    const other = db.taskRecurrenceOccurrences.find((m) => m.id === A.maps[1].id);
    const pre = await snapshot();
    await settle(page, tabB());
    const post = await snapshot();
    return [
      occ.status === "done" && occ.rev === 2 && map.rev === 2 && map.reason === null && map.taskId === m0.taskId && other.state === "PENDING" && other.rev === 1 &&
        JSON.stringify(db.taskRecurrences.find((s) => s.id === A.seriesId)) === A.seriesRow && JSON.stringify(db.tasks.find((t) => t.id === A.masterId)) === A.master &&
        eq(o, [["task", "update", m0.taskId, 1, "pending"], ["taskRecurrenceOccurrence", "update", m0.id, 1, "pending"]]) && eq(post.rep, pre.rep) && post.seq === pre.seq && post.titleRows === 3,
      { occStatus: occ.status, map, outbox: o, afterReload: post.rep, newOps: post.seq - pre.seq },
    ];
  });
  await step("A7", "series view (master detail > Recurring Tasks) agrees: today = 'Done' with Complete/Skip/Cancel disabled, today+7 = 'Pending' with them enabled; the series task link goes to the master", async () => {
    await open(page, `/tasks/${A.masterId}`);
    await page.getByRole("button", { name: RT.recurringTasks, exact: true }).click();
    await page.getByRole("link", { name: RT.seriesTask, exact: true }).waitFor({ timeout: 10000 });
    const panel = page.locator("div").filter({ has: page.getByRole("button", { name: RT.recurringTasks, exact: true }) }).last();
    const occ = panel.locator("button[aria-pressed]");
    await occ.first().waitFor({ timeout: 10000 });
    const n = await occ.count();
    await occ.nth(0).click();
    await panel.getByText(RT.occurrenceStates.DONE, { exact: false }).first().waitFor({ timeout: 8000 });
    const doneDisabled = await Promise.all(["complete", "skip", "cancel"].map((k) => panel.getByRole("button", { name: RT[k], exact: true }).isDisabled()));
    await occ.nth(1).click();
    await panel.getByText(RT.occurrenceStates.PENDING, { exact: false }).first().waitFor({ timeout: 8000 });
    const pendDisabled = await Promise.all(["complete", "skip", "cancel"].map((k) => panel.getByRole("button", { name: RT[k], exact: true }).isDisabled()));
    return [n === 2 && doneDisabled.every(Boolean) && pendDisabled.every((x) => !x), { n, doneDisabled, pendDisabled }];
  });
  await step("A8", "cancel the series (window.confirm accepted): series retired 'canceled' rev 2; the pending occurrence task (today+7) is DELETED + tombstoned and its mapping CANCELED/SERIES_CANCELED keeps the taskId; the DONE occurrence task stays done; the master stays (hidden) unchanged; EXACTLY {task:delete@1, taskRecurrence:update@1, taskRecurrenceOccurrence:update@1}", async () => {
    const dlgs = [];
    const onDlg = (d) => { dlgs.push(d.message()); d.accept().catch(() => {}); };
    page.on("dialog", onDlg);
    await env.mark();
    await page.getByRole("button", { name: RT.cancelSeries, exact: true }).click();
    const { db, o } = await env.delta((d) => !!d.taskRecurrences.find((s) => s.id === A.seriesId)?.retiredAt);
    page.off("dialog", onDlg);
    const s = db.taskRecurrences.find((x) => x.id === A.seriesId);
    const m1 = db.taskRecurrenceOccurrences.find((m) => m.id === A.maps[1].id);
    const m0 = db.taskRecurrenceOccurrences.find((m) => m.id === A.maps[0].id);
    const gone = !db.tasks.some((t) => t.id === A.maps[1].taskId);
    const tomb = db.tombstones.some((x) => x.id === A.maps[1].taskId);
    const pre = await snapshot();
    await settle(page, tabB());
    const post = await snapshot();
    const rep = report(post.db, A.seriesId);
    await open(page, "/tasks");
    await page.waitForTimeout(800);
    const listed = await page.getByText(title, { exact: false }).count();
    return [
      !!s.retiredAt && s.retiredReason === "canceled" && s.rev === 2 && m1.state === "CANCELED" && m1.reason === "SERIES_CANCELED" && m1.taskId === A.maps[1].taskId && gone && tomb &&
        m0.state === "DONE" && db.tasks.find((t) => t.id === A.maps[0].taskId)?.status === "done" && JSON.stringify(db.tasks.find((t) => t.id === A.masterId)) === A.master &&
        eq(sig(o), ["task:delete@1", "taskRecurrence:update@1", "taskRecurrenceOccurrence:update@1"]) && rep.maps === 2 && rep.occTasks === 1 && post.seq === pre.seq && listed === 0 && dlgs.length === 1 && dlgs[0] === RT.cancelSeriesHelp,
      { series: s && { rev: s.rev, retiredAt: s.retiredAt, retiredReason: s.retiredReason }, m1, gone, tomb, outbox: o, confirm: dlgs, afterReload: rep, newOps: post.seq - pre.seq, listedAfter: listed },
    ];
  });

  // ------------------------------------------------ a second series: delete the MASTER (series retired), Undo (revived)
  const titleB = `s8-recB-${Date.now() % 1e6}`;
  let B = null;
  await step("A9", "second series: delete the hidden master from its detail page (More actions > Delete > confirm): master row deleted + tombstone, series retired 'task-deleted' (rev 2); the occurrence tasks and mapping rows are NOT touched; EXACTLY {task:delete@2, taskRecurrence:update@1}", async () => {
    const { db: d0 } = await createSeries(titleB);
    const master = d0.tasks.find((t) => t.title === titleB && !t.recurrenceOccurrenceId);
    const series = d0.taskRecurrences.find((s) => s.taskId === master.id);
    B = { masterId: master.id, seriesId: series.id, master: JSON.stringify(master), before: report(d0, series.id), maps: d0.taskRecurrenceOccurrences.filter((m) => m.seriesId === series.id).map((m) => JSON.stringify(m)).sort() };
    await open(page, `/tasks/${B.masterId}`);
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await env.mark();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    const { db, o } = await env.delta((d) => !d.tasks.some((t) => t.id === B.masterId));
    const s = db.taskRecurrences.find((x) => x.id === B.seriesId);
    const rep = report(db, B.seriesId);
    return [
      s.retiredReason === "task-deleted" && !!s.retiredAt && s.rev === 2 && db.tombstones.some((x) => x.id === B.masterId) && eq(sig(o), ["task:delete@2", "taskRecurrence:update@1"]) &&
        eq(db.taskRecurrenceOccurrences.filter((m) => m.seriesId === B.seriesId).map((m) => JSON.stringify(m)).sort(), B.maps) && rep.occTasks === 2,
      { series: s && { rev: s.rev, retiredReason: s.retiredReason }, outbox: o, rep },
    ];
  });
  await step("A10", "Undo of the master delete: master row restored (task:create), series revived (retiredAt null, rev 3, update@2); then both tabs reload: no extra occurrence task, no extra mapping row", async () => {
    await env.mark();
    await page.getByRole("button", { name: /^Undo/ }).first().click({ timeout: 8000 });
    const { db, o } = await env.delta((d) => d.tasks.some((t) => t.id === B.masterId));
    const s = db.taskRecurrences.find((x) => x.id === B.seriesId);
    const before = report(db, B.seriesId);
    await settle(page, tabB());
    const after = report(await readDb(page), B.seriesId);
    const masterBack = db.tasks.find((t) => t.id === B.masterId);
    return [!s.retiredAt && s.retiredReason === null && s.rev === 3 && !!masterBack && !db.tombstones.some((x) => x.id === B.masterId) && eq(sig(o), ["task:create", "taskRecurrence:update@2"]) && eq(before, after) && after.occTasks === 2, { series: s && { rev: s.rev, retiredAt: s.retiredAt }, outbox: o, before, after }];
  });
  await tabB().close();
}

// ================================================================ (b) finance chain
async function sectionB() {
  const toBig = (s) => BigInt(String(s).replace(".", ""));
  const eff = (db) => db.financeTransactions;
  const sumRial = (rows) => rows.filter((r) => r.kind === "expense").reduce((n, r) => n + toBig(r.amountRial), 0n);
  const balanceUi = async () => {
    await page.getByRole("tab", { name: "Overview" }).click();
    await sleep(400);
    const t = enDigits(await bodyText(page)).replace(/[٬,‎]/g, "");
    const m = /BALANCE · IRR ACCOUNTS\s*([−-])?(\d+)/i.exec(t);
    await page.getByRole("tab", { name: "Transactions" }).click();
    return m ? (m[1] ? -1 : 1) * Number(m[2]) : null;
  };
  const wantBalanceToman = (db) => -Number(sumRial(eff(db)) / 1000n) / 1; // rial scale 2 -> /100 = rial, /10 = toman
  const addExpense = async (amount) => {
    await page.getByRole("button", { name: "Add expense" }).first().click();
    await page.getByLabel(/^Amount \(/).fill(String(amount));
    await page.getByLabel("Category").getByText("Food", { exact: true }).click();
    await env.mark();
    await page.getByRole("button", { name: "Save expense" }).click();
  };
  // Chains from the RAW rows only: components of the graph (originalId / replacesId / reversalId / replacementId); effective rows are POSTED.
  const chainsOf = (db) => {
    const all = [...db.financeTransactions.map((r) => ({ ...r, state: r.state ?? "POSTED" })), ...db.financeTxHistory];
    const parent = new Map(all.map((r) => [r.id, r.id]));
    const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
    for (const r of all) for (const k of ["originalId", "replacesId", "reversalId", "replacementId"]) if (r[k] && parent.has(r[k])) parent.set(find(r.id), find(r[k]));
    const comps = new Map();
    for (const r of all) comps.set(find(r.id), [...(comps.get(find(r.id)) ?? []), r]);
    return [...comps.values()];
  };
  /** Expected multiset of [entries, reversed] over every list row (each row's own chain), from raw rows. */
  const expectedRows = (db) => sorted(chainsOf(db).flatMap((c) => c.map(() => JSON.stringify([c.length, c.filter((r) => r.state === "REVERSED").length]))));
  const uiRows = async () => {
    await open(page, "/finance");
    const toggle = page.getByRole("button", { name: "Accounts, budgets and ledger" });
    await toggle.waitFor({ timeout: 15000 });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await page.getByRole("heading", { name: RT.ledgerHistory, exact: true }).waitFor({ timeout: 10000 });
    const list = page.locator("section", { has: page.getByRole("heading", { name: RT.ledgerHistory, exact: true }) }).last();
    const items = list.locator("ul > li > button");
    await items.first().waitFor({ timeout: 10000 });
    const n = await items.count();
    const seen = [];
    for (let i = 0; i < n; i++) {
      await items.nth(i).click();
      await list.getByRole("heading", { name: RT.history, exact: true }).waitFor({ timeout: 8000 });
      await sleep(450);
      const details = list.locator("details");
      const dn = await details.count();
      let r = 0;
      for (let k = 0; k < dn; k++) if ((await details.nth(k).locator("summary").innerText()).includes(RT.reversedTransaction)) r++;
      seen.push(JSON.stringify([dn, r]));
    }
    return { n, seen: sorted(seen) };
  };
  await open(page, "/finance");
  const db0 = await readDb(page);
  await step("B0", "fresh profile: no finance ledger account, no transactions, no history", async () => [db0.financeAccounts.length === 0 && eff(db0).length === 0 && db0.financeTxHistory.length === 0, { accounts: db0.financeAccounts.length }]);

  let pId = null;
  await step("B1", "FIRST Add-expense (12000 Toman) creates the 'Personal' IRR ledger account AND the transaction in ONE write: EXACTLY [finance-account:create, finance-transaction:create] on adjacent outbox seqs; the row carries accountId", async () => {
    await addExpense(12000);
    const { db, rows } = await env.delta((d) => eff(d).length === 1);
    const acct = db.financeAccounts[0];
    const tx = eff(db)[0];
    pId = acct?.id;
    return [
      db.financeAccounts.length === 1 && acct.name === "Personal" && acct.currency === "IRR" && acct.scale === 2 && acct.archived === false && acct.rev === 1 && tx.accountId === acct.id && tx.amountRial === "120000.00" &&
        rows.length === 2 && rows[0].entityType === "finance-account" && rows[0].op === "create" && rows[0].entityId === acct.id && rows[1].entityType === "finance-transaction" && rows[1].op === "create" && rows[1].entityId === tx.id && rows[1].seq === rows[0].seq + 1 &&
        true,
      { account: acct, tx: { id: tx.id, accountId: tx.accountId }, ops: rows.map((r) => [r.entityType, r.op, r.seq]), payloadKeys: Object.keys(rows[1]?.payload ?? {}) },
    ];
  });
  await step("B2", "SECOND Add-expense (3000 Toman) creates NO second account: EXACTLY [finance-transaction:create], accountId = the same Personal account", async () => {
    await sleep(1200);
    await addExpense(3000);
    const { db, o } = await env.delta((d) => eff(d).length === 2);
    return [db.financeAccounts.length === 1 && eff(db).every((r) => r.accountId === pId) && eq(sig(o), ["finance-transaction:create"]), { accounts: db.financeAccounts.length, outbox: o }];
  });
  await step("B2b", "Finance month balance in the UI equals the effective rows (sum of the raw rows)", async () => {
    await page.getByText(/Balance · IRR accounts/i).first().waitFor({ timeout: 8000 });
    const db = await readDb(page);
    const ui = await balanceUi();
    return [ui === wantBalanceToman(db) && ui === -15000, { ui, want: wantBalanceToman(db) }];
  });

  let before = null;
  let chain = null;
  await step("B3", "EDIT (amount -> 25000): original -> history REVERSED rev 2 with reversalId + replacementId; a REVERSAL row (same type/amount, originalId); the replacement is the ONLY effective row of the chain (new id, replacesId, rootId, rev 1, same account); EXACTLY [update@1, create, create]; UI month balance == effective rows", async () => {
    before = await readDb(page);
    await page.getByRole("tab", { name: "Transactions" }).click();
    await page.getByRole("button", { name: /^Edit Food/ }).first().click();
    await page.getByLabel(/^Amount \(/).fill("25000");
    await env.mark();
    await page.getByRole("button", { name: "Save changes" }).click();
    const { db, o, rows } = await env.delta((d) => eff(d).some((r) => r.amountRial === "250000.00"));
    const e0 = new Set(eff(before).map((r) => r.id));
    const removed = eff(before).filter((r) => !eff(db).some((x) => x.id === r.id));
    const added = eff(db).filter((r) => !e0.has(r.id));
    const orig = db.financeTxHistory.find((h) => h.id === removed[0]?.id);
    const rev = db.financeTxHistory.find((h) => h.id === orig?.reversalId);
    const repl = added[0];
    chain = { origId: orig?.id, replId: repl?.id, reversalId: rev?.id, origAmount: removed[0]?.amountRial };
    await sleep(500);
    const ui = await balanceUi();
    const origBefore = removed[0];
    const net = (toBig(orig.amountRial) * -1n) + toBig(rev.amountRial) - toBig(repl.amountRial); // expense postings: -orig, +reversal, -replacement
    return [
      removed.length === 1 && added.length === 1 && eff(db).length === 2 && orig.effect === "POSTED" && orig.state === "REVERSED" && orig.rev === origBefore.rev + 1 && orig.reversalId === rev.id && orig.replacementId === repl.id && orig.rootId === orig.id &&
        rev.effect === "REVERSAL" && rev.state === "POSTED" && rev.originalId === orig.id && rev.amountRial === orig.amountRial && rev.kind === orig.kind && rev.rootId === orig.id && !rev.note &&
        repl.replacesId === orig.id && repl.rootId === orig.id && repl.rev === 1 && repl.id !== orig.id && repl.accountId === orig.accountId && repl.amountToman === 25000 && repl.amountRial === "250000.00" &&
        db.financeTxHistory.length === 2 && eq(sig(o), ["finance-transaction:create", "finance-transaction:create", "finance-transaction:update@1"]) && rows[0].op === "update" && rows[0].entityId === orig.id && rows[0].payload?.action === "correct" &&
        rows[1].entityId === rev.id && rows[1].payload?.effect === "REVERSAL" && rows[2].entityId === repl.id && rows[2].payload?.replacesId === orig.id &&
        ui === wantBalanceToman(db) && net === -toBig(repl.amountRial) && db.tombstones.filter((x) => x.entityType === "finance-transaction").length === 0,
      { orig: orig && { id: orig.id, rev: orig.rev, state: orig.state }, reversal: rev && { id: rev.id, effect: rev.effect, originalId: rev.originalId }, replacement: repl && { id: repl.id, replacesId: repl.replacesId, rev: repl.rev }, ops: opsOf(o), ui, want: wantBalanceToman(db) },
    ];
  });

  await step("B3b", "Ledger history panel right after the edit: every list row opens a History whose entry count and Reversed count equal the chain recomputed from the raw rows (the edited chain = 3 entries: 1 Reversed + reversal + replacement)", async () => {
    const db = await readDb(page);
    const ui = await uiRows();
    const want = expectedRows(db);
    return [eq(ui.seen, want) && ui.seen.includes(JSON.stringify([3, 1])) && ui.n === db.financeTransactions.length + db.financeTxHistory.length, { ui, want }];
  });
  let del = null;
  await step("B4", "DELETE: the effective row leaves financeTransactions, history gains REVERSED original + REVERSAL, NO tombstone, nothing erased; EXACTLY [update@1 (reverse), create]; UI balance == effective rows", async () => {
    before = await readDb(page);
    await open(page, "/finance");
    await page.getByRole("tab", { name: "Transactions" }).click();
    await page.getByRole("button", { name: /^Delete Food/ }).first().click();
    const confirm = page.getByRole("alertdialog");
    if (await confirm.count()) await confirm.getByRole("button", { name: /Delete/ }).click();
    const { db, o, rows } = await env.delta((d) => eff(d).length === 1);
    const removed = eff(before).find((r) => !eff(db).some((x) => x.id === r.id));
    const orig = db.financeTxHistory.find((h) => h.id === removed.id);
    const rev = db.financeTxHistory.find((h) => h.id === orig?.reversalId);
    del = { origId: removed.id, amount: removed.amountRial };
    await sleep(500);
    const ui = await balanceUi();
    return [
      eff(db).length === 1 && db.financeTxHistory.length === before.financeTxHistory.length + 2 && orig.state === "REVERSED" && orig.rev === removed.rev + 1 && !orig.replacementId && rev.effect === "REVERSAL" && rev.originalId === orig.id &&
        db.tombstones.filter((x) => x.entityType === "finance-transaction").length === 0 && eq(sig(o), ["finance-transaction:create", "finance-transaction:update@" + removed.rev]) && rows[0].payload?.action === "reverse" && ui === wantBalanceToman(db),
      { removed: removed.id, ops: opsOf(o), history: db.financeTxHistory.length, ui, want: wantBalanceToman(db) },
    ];
  });
  await step("B5", "UNDO of the delete = ONE new posting (new id, restoredFromId = the reversed original, same amount/account/day); history untouched; EXACTLY [finance-transaction:create]; effective rows and UI balance are back", async () => {
    before = await readDb(page);
    await env.mark();
    await page.locator("li[data-tone]").filter({ hasText: /Deleted/ }).getByRole("button", { name: /^Undo/ }).click({ timeout: 8000 });
    const { db, o, rows } = await env.delta((d) => eff(d).length === 2);
    const restored = eff(db).find((r) => r.restoredFromId === del.origId);
    await sleep(500);
    const ui = await balanceUi();
    const orig = db.financeTxHistory.find((h) => h.id === del.origId);
    return [
      !!restored && restored.id !== del.origId && restored.amountRial === del.amount && restored.accountId === pId && restored.rev === 1 && eff(db).length === 2 && db.financeTxHistory.length === before.financeTxHistory.length && !!orig &&
        eq(sig(o), ["finance-transaction:create"]) && rows[0].payload?.restoredFromId === del.origId && ui === wantBalanceToman(db),
      { restored: restored && { id: restored.id, restoredFromId: restored.restoredFromId }, ops: opsOf(o), ui },
    ];
  });
  await step("B6", "DOUBLE Undo (two synchronous clicks on the same toast button): the restore posts ONCE (one create, one row with restoredFromId), the amount is never applied twice", async () => {
    await page.getByRole("button", { name: /^Delete Food/ }).first().click();
    const confirm = page.getByRole("alertdialog");
    if (await confirm.count()) await confirm.getByRole("button", { name: /Delete/ }).click();
    before = (await env.delta((d) => eff(d).length === 1)).db;
    const gone = eff(before);
    const removed = (await readDb(page)).financeTxHistory.filter((h) => h.effect === "POSTED" && h.state === "REVERSED" && !h.replacementId && !eff(before).some((r) => r.id === h.id));
    await env.mark();
    await page.locator("li[data-tone]").filter({ hasText: /Deleted/ }).getByRole("button", { name: /^Undo/ }).evaluate((b) => {
      b.click();
      b.click();
    });
    await sleep(1500);
    const { db, o } = await env.delta((d) => eff(d).length >= 2);
    const restoredFromIds = eff(db).map((r) => r.restoredFromId).filter(Boolean);
    const dupes = restoredFromIds.length - new Set(restoredFromIds).size;
    return [eff(db).length === 2 && dupes === 0 && o.filter((x) => x[0] === "finance-transaction" && x[1] === "create").length === 1 && o.length === 1, { effective: eff(db).length, restoredFromIds, ops: opsOf(o), goneBefore: gone.length, historyReversed: removed.length }];
  });
  await step("B7", "Ledger history panel at the end (edit, delete, Undo, double Undo done): the History of every row equals the chain recomputed from the raw rows; chains of 1 (untouched / restored posting), 2 (deleted) and 3+ (edited) entries all match; which row B4 deletes depends on list order, so only the recomputed multiset is asserted", async () => {
    const db = await readDb(page);
    const ui = await uiRows();
    const want = expectedRows(db);
    return [eq(ui.seen, want) && want.some((w) => JSON.parse(w)[0] >= 3) && want.some((w) => JSON.parse(w)[0] === 1) && ui.n === db.financeTransactions.length + db.financeTxHistory.length, { ui, want }];
  });
}

// ================================================================ (c) legacy upgrade
async function sectionC() {
  const T = tehranDay();
  const user = `s8-legacy-${Date.now() % 1e6}`;
  const SER = "00000000-5e71-4a11-8000-0000000000a1";
  const MAS = "00000000-5e71-4a11-8000-0000000000a2";
  const SER2 = "00000000-5e71-4a11-8000-0000000000b1";
  const MAS2 = "00000000-5e71-4a11-8000-0000000000b2";
  const FT1 = "00000000-5e71-4a11-8000-00000000f001";
  const FT2 = "00000000-5e71-4a11-8000-00000000f002";
  const FT3 = "00000000-5e71-4a11-8000-00000000f003";
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const s0 = addDay(T, -5);
  const task = (id, title, series, over = {}) => ({ id, title, scope: "personal", priority: null, energy: null, durationMinutes: 30, date: s0, time: null, status: "open", recurring: true, recurrenceSeriesId: series, createdAt: iso(now - 9e8), order: 1, rev: 2, updatedAt: now - 8e8, done: 0, ...over });
  const rule = (start, kind) => ({ version: 1, startDate: start, endDate: null, localTime: "00:00", timezone: "Asia/Tehran", rule: { kind, interval: 1 }, exclusionDates: [] });
  const ex = (state, reason, rev = 2) => ({ state, reason, rev, updatedAt: now - 7e8 });
  const series1 = { id: SER, taskId: MAS, rule: rule(s0, "DAILY"), exceptions: { [s0]: ex("DONE", null), [addDay(T, -4)]: ex("SKIPPED", "USER_SKIP"), [addDay(T, -3)]: ex("CANCELED", "USER_CANCEL") }, rev: 4, updatedAt: now - 7e8, createdAt: now - 9e8, retiredAt: null, retiredReason: null };
  const s10 = addDay(T, -10);
  const series2 = { id: SER2, taskId: MAS2, rule: rule(s10, "WEEKLY"), exceptions: { [s10]: ex("DONE", null) }, rev: 3, updatedAt: now - 6e8, createdAt: now - 9e8, retiredAt: iso(now - 6e8), retiredReason: "canceled" };
  const masters = [task(MAS, "s8-legacy-series", SER), task(MAS2, "s8-legacy-retired", SER2, { date: s10 })];
  const fin = (id, over) => ({ id, kind: "expense", amountToman: 5000, amountRial: "50000.00", category: "food", title: "Legacy lunch", day: T, time: null, rev: 1, updatedAt: now - 5e8, ...over });
  const finRows = [fin(FT1, {}), fin(FT2, { kind: "income", category: null, amountToman: 20000, amountRial: "200000.00", title: "Legacy salary", rev: 3 })];
  const finTomb = { id: FT3, entityType: "finance-transaction", deletedAt: now - 4e8, updatedAt: now - 4e8, rev: 2 };
  const outboxRow = { opId: "legacy-op-0001", entityType: "task", op: "create", entityId: MAS, payload: { id: MAS }, status: "pending", createdAt: now - 9e8, attempts: 0 };

  await step("C0", "a profile DB created at the PREVIOUS schema (same IDB version, no taskRecurrenceOccurrences / financeTxHistory stores) is seeded with round-2 shaped rows through raw IndexedDB", async () => {
    // Close every other tab so no connection blocks the new database.
    const dst = dbNameOf(await setActiveAccount(page, user));
    const info = await page.evaluate(
      async ([src, dstName, skip, seed]) => {
        const open = (n) => new Promise((res, rej) => { const q = indexedDB.open(n); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        const s = await open(src);
        const version = s.version;
        const plan = [...s.objectStoreNames].filter((n) => !skip.includes(n)).map((n) => {
          const st = s.transaction(n).objectStore(n);
          return { name: n, keyPath: st.keyPath, autoIncrement: st.autoIncrement, indexes: [...st.indexNames].map((i) => { const ix = st.index(i); return { name: i, keyPath: ix.keyPath, unique: ix.unique, multiEntry: ix.multiEntry }; }) };
        });
        s.close();
        const had = (await indexedDB.databases()).some((d) => d.name === dstName);
        if (had) return { error: "destination exists" };
        const d = await new Promise((res, rej) => {
          const q = indexedDB.open(dstName, version);
          q.onupgradeneeded = () => {
            for (const p of plan) {
              const st = q.result.createObjectStore(p.name, { keyPath: p.keyPath, autoIncrement: p.autoIncrement });
              for (const ix of p.indexes) st.createIndex(ix.name, ix.keyPath, { unique: ix.unique, multiEntry: ix.multiEntry });
            }
          };
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        });
        await new Promise((res, rej) => {
          const tx = d.transaction(Object.keys(seed), "readwrite");
          for (const [store, rows] of Object.entries(seed)) for (const r of rows) tx.objectStore(store).put(r);
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
        const names = [...d.objectStoreNames];
        d.close();
        return { version, stores: names.length, hasOcc: names.includes("taskRecurrenceOccurrences"), hasHist: names.includes("financeTxHistory") };
      },
      ["planexa-local-device", dst, ["taskRecurrenceOccurrences", "financeTxHistory"], { tasks: masters, taskRecurrences: [series1, series2], financeTransactions: finRows, tombstones: [finTomb], outbox: [outboxRow] }],
    );
    state.legacyDb = dst;
    return [!info.error && !info.hasOcc && !info.hasHist && info.stores > 30, info];
  });

  let seeded = null;
  await step("C1", "open with build B: Dexie extends the schema, NOTHING seeded is deleted or rewritten (masters, finance rows, tombstone, legacy outbox row, series exceptions byte-identical), exceptions KEPT, series marked legacyConvertedAt", async () => {
    await page.goto(U("/tasks"));
    await waitShell(page);
    await sleep(3000);
    await page.goto(U("/tasks"));
    await waitShell(page);
    const db = await pollDb(page, (d) => (d.taskRecurrenceOccurrences ?? []).length >= 14 && (d.taskRecurrences ?? []).every((s) => s.legacyConvertedAt), 15000, state.legacyDb);
    seeded = db;
    const strip = (s) => { const { scannedThrough: _a, legacyConvertedAt: _b, ...rest } = s; return rest; };
    const s1 = db.taskRecurrences.find((s) => s.id === SER);
    const s2 = db.taskRecurrences.find((s) => s.id === SER2);
    const mastersSame = masters.every((m) => JSON.stringify(db.tasks.find((t) => t.id === m.id)) === JSON.stringify(m));
    const finSame = finRows.every((r) => JSON.stringify(db.financeTransactions.find((x) => x.id === r.id)) === JSON.stringify(r)) && db.financeTransactions.length === 2;
    const tombSame = JSON.stringify(db.tombstones.find((t) => t.id === FT3)) === JSON.stringify(finTomb);
    const obx = JSON.stringify(db.outbox.find((o) => o.opId === "legacy-op-0001") && (({ seq, ...r }) => r)(db.outbox.find((o) => o.opId === "legacy-op-0001"))) === JSON.stringify(outboxRow);
    return [
      db.stores.includes("taskRecurrenceOccurrences") && db.stores.includes("financeTxHistory") && eq(strip(s1), series1) && eq(strip(s2), series2) && !!s1.legacyConvertedAt && !!s2.legacyConvertedAt && mastersSame && finSame && tombSame && obx && db.financeTxHistory.length === 0,
      { version: db.version, s1Keys: Object.keys(s1), mastersSame, finSame, tombSame, obx },
    ];
  });
  const tail = (db) => ({ maps: db.taskRecurrenceOccurrences.length, tasks: db.tasks.length, outbox: db.outbox.length, hist: db.financeTxHistory.length });
  await step("C2", "converted decisions: DONE -> mapping DONE + a done occurrence task, SKIPPED/CANCELED -> mapping with the same state/reason and no task; today..today+7 pending occurrences materialised (stable ids); the retired series only converted; exactly 26 new ops (12 task:create, 14 occurrence:create), no delete, no series update", async () => {
    const db = seeded;
    const m = (series, date) => db.taskRecurrenceOccurrences.find((x) => x.id === `${series}@${date}`);
    const d = (n) => addDay(T, n);
    const done = m(SER, d(-5));
    const sk = m(SER, d(-4));
    const ca = m(SER, d(-3));
    const doneTask = db.tasks.find((t) => t.id === done?.taskId);
    const pend = [-2, -1, 0, 1, 2, 3, 4, 5, 6, 7].map((n) => m(SER, d(n)));
    const retired = m(SER2, s10);
    const newOps = db.outbox.filter((o) => o.opId !== "legacy-op-0001");
    const counts = {};
    for (const o of newOps) counts[`${o.entityType}:${o.op}`] = (counts[`${o.entityType}:${o.op}`] ?? 0) + 1;
    const unique = new Set(db.taskRecurrenceOccurrences.map((x) => x.id)).size === db.taskRecurrenceOccurrences.length;
    return [
      done?.state === "DONE" && doneTask?.status === "done" && doneTask.recurrenceOccurrenceId === done.id && sk?.state === "SKIPPED" && sk.reason === "USER_SKIP" && sk.taskId === null && ca?.state === "CANCELED" && ca.reason === "USER_CANCEL" && ca.taskId === null &&
        pend.every((x) => x?.state === "PENDING" && db.tasks.some((t) => t.id === x.taskId && t.status === "open")) && retired?.state === "DONE" && db.taskRecurrenceOccurrences.filter((x) => x.seriesId === SER2).length === 1 && unique &&
        db.taskRecurrenceOccurrences.length === 14 && eq(counts, { "task:create": 12, "taskRecurrenceOccurrence:create": 14 }),
      { counts, maps: db.taskRecurrenceOccurrences.length, tasks: db.tasks.length },
    ];
  });
  await step("C3", "conversion is idempotent: reload twice -> same mapping/task/outbox counts, the converted rows byte-identical", async () => {
    const before = seeded;
    const snap = (db) => JSON.stringify([db.taskRecurrenceOccurrences, db.tasks, db.taskRecurrences].map((l) => [...l].sort((a, b) => (a.id < b.id ? -1 : 1))));
    for (let i = 0; i < 2; i++) {
      await page.reload();
      await waitShell(page);
      await sleep(2500);
    }
    const after = await readDb(page, state.legacyDb);
    return [snap(after) === snap(before) && eq(tail(after), tail(before)), { before: tail(before), after: tail(after) }];
  });
  await step("C4", "Tasks list (Today tab = due or overdue) shows exactly the open occurrence tasks dated <= today (T-2, T-1, T) and neither hidden master; the done/skipped/cancelled decisions are in the mapping (RecurrencePanel lists 13 occurrence days for the series)", async () => {
    await open(page, "/tasks");
    await page.getByText("s8-legacy-series", { exact: false }).first().waitFor({ timeout: 10000 });
    const rows = await page.getByText("s8-legacy-series", { exact: false }).count();
    const retiredRows = await page.getByText("s8-legacy-retired", { exact: false }).count();
    await open(page, `/tasks/${MAS}`);
    await page.getByRole("button", { name: RT.recurringTasks, exact: true }).click();
    await page.getByRole("link", { name: RT.seriesTask, exact: true }).waitFor({ timeout: 10000 });
    const panel = page.locator("div").filter({ has: page.getByRole("button", { name: RT.recurringTasks, exact: true }) }).last();
    await panel.locator("button[aria-pressed]").first().waitFor({ timeout: 10000 });
    const n = await panel.locator("button[aria-pressed]").count();
    const raw = await readDb(page, state.legacyDb);
    const due = raw.tasks.filter((t) => t.recurrenceSeriesId === SER && t.recurrenceOccurrenceId && t.status === "open" && t.date <= T).length;
    return [due === 3 && rows === due && retiredRows === 0 && n === 13, { listedRows: rows, dueFromRaw: due, retiredRows, panelOccurrences: n }];
  });
  await step("C5", "legacy finance rows are chain roots: EDIT the legacy expense (5000 -> 9000) = [update@1, create reversal, create replacement], root = the legacy id, the replacement stays account-less like its legacy original; the legacy income and the legacy tombstone are untouched; NO finance-account created", async () => {
    await open(page, "/finance");
    await page.getByRole("tab", { name: "Transactions" }).click();
    await page.getByRole("button", { name: /^Edit Legacy lunch/ }).first().click();
    await page.getByLabel(/^Amount \(/).fill("9000");
    const seq = maxSeq(await readDb(page, state.legacyDb));
    await page.getByRole("button", { name: "Save changes" }).click();
    const db = await pollDb(page, (d) => d.financeTransactions.some((r) => r.amountRial === "90000.00"), 10000, state.legacyDb);
    const o = outboxSince(db, seq);
    const orig = db.financeTxHistory.find((h) => h.id === FT1);
    const repl = db.financeTransactions.find((r) => r.amountRial === "90000.00");
    const inc = db.financeTransactions.find((r) => r.id === FT2);
    return [
      !!orig && orig.state === "REVERSED" && orig.rev === 2 && orig.rootId === FT1 && repl.replacesId === FT1 && repl.rootId === FT1 && repl.accountId === undefined && JSON.stringify(inc) === JSON.stringify(finRows[1]) &&
        db.tombstones.some((t) => t.id === FT3 && JSON.stringify(t) === JSON.stringify(finTomb)) && db.financeAccounts.length === 0 && eq(sig(o), ["finance-transaction:create", "finance-transaction:create", "finance-transaction:update@1"]) && db.financeTxHistory.length === 2,
      { orig: orig && { rev: orig.rev, state: orig.state }, replacement: repl && { id: repl.id, accountId: repl.accountId ?? null }, ops: opsOf(o), accounts: db.financeAccounts.length },
    ];
  });
  await step("C6", "legacy DELETE of the (unedited) legacy income = reversal chain, not a tombstone: [update@3, create]; the pre-existing tombstone is still there and the row never reappears in totals", async () => {
    await open(page, "/finance");
    await page.getByRole("tab", { name: "Transactions" }).click();
    const seq = maxSeq(await readDb(page, state.legacyDb));
    await page.getByRole("button", { name: /^Delete Legacy salary/ }).first().click();
    const confirm = page.getByRole("alertdialog");
    if (await confirm.count()) await confirm.getByRole("button", { name: /Delete/ }).click();
    const db = await pollDb(page, (d) => !d.financeTransactions.some((r) => r.id === FT2), 10000, state.legacyDb);
    const o = outboxSince(db, seq);
    const orig = db.financeTxHistory.find((h) => h.id === FT2);
    return [!!orig && orig.state === "REVERSED" && orig.rev === 4 && db.tombstones.filter((t) => t.entityType === "finance-transaction").length === 1 && db.tombstones[0].id === FT3 && !db.financeTransactions.some((r) => r.id === FT3) && eq(sig(o), ["finance-transaction:create", "finance-transaction:update@3"]), { origRev: orig?.rev, ops: opsOf(o) }];
  });
}

// ================================================================ (d) i18n pass
async function sectionD() {
  const shots = path.join(EVIDENCE, "screens");
  fs.mkdirSync(shots, { recursive: true });
  // setup (en, desktop): one repeating task (its hidden master has the RecurrencePanel) and one note to point the archive confirm at
  await page.evaluate(() => { localStorage.setItem("planexa.local.prefs", JSON.stringify({ locale: "en", direction: "ltr" })); localStorage.setItem("planexa.local.theme", "light"); });
  await page.setViewportSize({ width: 1100, height: 800 });
  const recTitle = `s8-i18n-${Date.now() % 1e6}`;
  await open(page, "/tasks/create");
  await page.getByLabel(TK.create.fields.title).first().fill(recTitle);
  {
    const sw = page.getByRole("switch", { name: TK.create.fields.repeat, exact: true });
    if (!(await sw.isVisible())) await page.getByRole("button", { name: TK.create.more.toggle, exact: false }).first().click();
    await sw.click();
  }
  await page.getByRole("button", { name: "Create task" }).click();
  await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
  const db = await pollDb(page, (d) => d.tasks.some((t) => t.title === recTitle && t.recurrenceOccurrenceId));
  const masterId = db.tasks.find((t) => t.title === recTitle && !t.recurrenceOccurrenceId).id;
  const noteTitle = `s8-note-${Date.now() % 1e6}`;
  await open(page, "/notes");
  await page.getByLabel(RT.noteTitle, { exact: true }).fill(noteTitle);
  await page.getByRole("button", { name: RT.newNote }).click();
  const db2 = await pollDb(page, (d) => d.notesNotes.some((r) => r.note.title === noteTitle));
  const noteId = db2.notesNotes.find((r) => r.note.title === noteTitle).id;

  const combos = [];
  for (const loc of ["en", "fa"]) for (const vp of ["phone", "desktop"]) for (const theme of ["light", "dark"]) combos.push({ loc, vp, theme });
  const latinDigits = (text) => text.replace(/\bP\d+\b/g, "").replace(/\d+\.\d+\.\d+-\w+ · [0-9a-f]+/g, "");
  const BAD = /\bNaN\b|undefined|\[object|\{\w+\}/;
  for (const c of combos) {
    const tag = `${c.loc}-${c.vp}-${c.theme}`;
    if (process.env.P14_COMBO && !process.env.P14_COMBO.split(",").includes(tag)) continue;
    const L = c.loc;
    await page.evaluate(([loc, theme]) => {
      localStorage.setItem("planexa.local.prefs", JSON.stringify({ locale: loc, direction: loc === "fa" ? "rtl" : "ltr" }));
      localStorage.setItem("planexa.local.theme", theme);
    }, [L, c.theme]);
    await page.setViewportSize(c.vp === "phone" ? { width: 390, height: 844 } : { width: 1100, height: 800 });
    const shot = (name) => page.screenshot({ path: path.join(shots, `s8-${name}-${tag}.png`) });
    const frame = async () => page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir, theme: document.documentElement.getAttribute("data-theme"), sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: window.innerWidth }));
    const frameOk = (f) => f.lang === L && f.dir === (L === "fa" ? "rtl" : "ltr") && f.theme === c.theme && f.sw <= f.iw + 1 && f.bw <= f.iw + 1;
    const mainText = async () => enDigits0(await page.locator("#main-content").innerText());
    const enDigits0 = (t) => t; // keep the page's own digits: the Persian-digit assertion looks at them

    await step(`D1-${tag}`, "Repeat control on Create task (More options) + detail RecurrencePanel: lang/dir/theme, no horizontal overflow, catalogue strings, no Latin digits in fa", async () => {
      await open(page, "/tasks/create");
      const repeat = page.getByRole("switch", { name: cat(L, "tasks", "create.fields.repeat"), exact: true });
      const toggle = page.getByRole("button", { name: cat(L, "tasks", "create.more.toggle"), exact: false }).first();
      await toggle.waitFor({ timeout: 10000 });
      await sleep(300);
      if (!(await repeat.isVisible())) await toggle.click();
      await repeat.waitFor({ timeout: 10000 });
      const f1 = await frame();
      await shot("create");
      const t1 = await mainText();
      await open(page, `/tasks/${masterId}`);
      const btn = page.getByRole("button", { name: cat(L, "personal", "runtime.recurringTasks"), exact: true });
      await btn.waitFor({ timeout: 15000 });
      await btn.click();
      await page.getByRole("link", { name: cat(L, "personal", "runtime.seriesTask"), exact: true }).waitFor({ timeout: 10000 });
      const panel = page.locator("div").filter({ has: btn }).last();
      await panel.locator("button[aria-pressed]").first().click();
      await panel.getByText(cat(L, "personal", "runtime.thisOccurrence"), { exact: false }).first().waitFor({ timeout: 8000 });
      const f2 = await frame();
      await shot("panel");
      const t2 = await panel.innerText();
      const btnNames = await Promise.all(["complete", "skip", "cancel"].map((k) => panel.getByRole("button", { name: cat(L, "personal", `runtime.${k}`), exact: true }).count()));
      const digits = L === "fa" ? /[0-9]/.test(latinDigits(t1 + t2)) : false;
      return [frameOk(f1) && frameOk(f2) && btnNames.every((n) => n === 1) && !digits && !BAD.test(t1 + t2), { f1, f2, btnNames, latinDigitsInFa: digits, sample: digits ? (latinDigits(t1 + t2).match(/.{0,18}[0-9]+.{0,10}/g) ?? []).slice(0, 4) : [] }];
    });
    await step(`D2-${tag}`, "notification bell + popover + Notifications page: catalogue strings, an honest empty state, '0 unread' text (no NaN), no overflow, popover inside the viewport", async () => {
      await open(page, "/tasks");
      const bell = page.locator("[data-local-notifications] button");
      await bell.waitFor({ timeout: 10000 });
      const label = await bell.getAttribute("aria-label");
      await bell.click();
      const pop = page.locator('[role="dialog"]').last();
      await pop.getByText(cat(L, "shell", "notifications.emptyTitle"), { exact: true }).waitFor({ timeout: 8000 });
      const popText = await pop.innerText();
      const box = await pop.boundingBox();
      const f1 = await frame();
      await shot("bell");
      const want = ["notifications.title", "notifications.emptyTitle", "notifications.emptyDescription", "notifications.seeAll"].map((k) => cat(L, "shell", k)).concat(cat(L, "services", "inbox.settings"));
      const missing = want.filter((w) => !popText.includes(w));
      await page.keyboard.press("Escape");
      await open(page, "/notifications");
      await page.getByRole("heading", { name: cat(L, "center", "title"), exact: true }).waitFor({ timeout: 10000 });
      await sleep(600);
      const t = await mainText();
      const f2 = await frame();
      await shot("notifications");
      const unreadZero = L === "en" ? "Nothing unread" : "خوانده‌نشده‌ای نیست";
      const wantPage = [cat(L, "center", "title"), cat(L, "center", "empty"), cat(L, "center", "emptyBody"), unreadZero];
      const missingPage = wantPage.filter((w) => !t.includes(w));
      return [
        label === cat(L, "shell", "notifications.label") && missing.length === 0 && !!box && box.x >= -1 && box.x + box.width <= f1.iw + 1 && missingPage.length === 0 && frameOk(f1) && frameOk(f2) && !BAD.test(popText + t) && (L !== "fa" || !/[0-9]/.test(latinDigits(popText + t))),
        { label, missing, missingPage, box, f1, f2 },
      ];
    });
    await step(`D3-${tag}`, "Settings notification / push / retention / communications notices equal the catalogue (local notes module for the local ones); no 'No browser is subscribed' empty list while push is unavailable; no overflow", async () => {
      await open(page, "/settings#settings-notifications");
      await page.getByText(SM.channelsNote[L], { exact: true }).waitFor({ timeout: 15000 });
      const hint = page.getByText(cat(L, "services", "preferences.devicesHint"), { exact: true });
      await sleep(800);
      if (!(await hint.isVisible().catch(() => false))) {
        // phone: the Settings screen is an index; open the Notifications group
        await page.getByText(cat(L, "settings", "groups.notifications.title"), { exact: true }).first().click();
      }
      await hint.waitFor({ timeout: 10000 });
      const t = await mainText();
      const f = await frame();
      await shot("settings");
      const want = [SM.channelsNote[L], SM.retentionTitle[L], SM.retentionNote[L], SM.communicationsTitle[L], SM.communicationsNote[L], SM.accountNote[L], SM.testTitle[L], SM.testHelp[L], cat(L, "services", "preferences.devices"), cat(L, "services", "preferences.devicesHint"), cat(L, "services", "preferences.browser.state.serverOff")];
      const missing = want.filter((w) => !t.includes(w));
      if (process.env.P14_DEBUG && missing.length) console.log("DBGD3", JSON.stringify(t.slice(Math.max(0, t.indexOf(SM.channelsNote[L]) - 900), t.indexOf(SM.channelsNote[L]) + 100)));
      const emptyList = t.includes(cat(L, "services", "preferences.noDevices"));
      const digits = L === "fa" ? /[0-9]/.test(latinDigits(t.replace(/۱۲۳\s*\n?\s*123/, ""))) : false;
      return [missing.length === 0 && !emptyList && frameOk(f) && !BAD.test(t) && !digits, { missing, emptyList, f, latinDigitsInFa: digits }];
    });
    await step(`D4-${tag}`, "archive-note confirm text = catalogue Personal.runtime.archiveNoteHelp (dialog dismissed: nothing written)", async () => {
      await open(page, `/notes/${noteId}`);
      const archive = page.getByRole("button", { name: cat(L, "personal", "runtime.archive"), exact: true });
      await archive.waitFor({ timeout: 15000 });
      let msg = null;
      page.once("dialog", (d) => { msg = d.message(); d.dismiss().catch(() => {}); });
      const seq0 = maxSeq(await readDb(page));
      await archive.click();
      await sleep(600);
      const o = outboxSince(await readDb(page), seq0);
      const f = await frame();
      await shot("note");
      const want = cat(L, "personal", "runtime.archiveNoteHelp");
      const literal = L === "en" ? "Archive this note? It leaves the active notes list." : "این یادداشت بایگانی شود؟ از فهرست یادداشت‌های فعال خارج می‌شود.";
      return [msg === want && want === literal && o.length === 0 && frameOk(f), { msg, want, writes: o.length, f }];
    });
  }
  await page.evaluate(() => { localStorage.setItem("planexa.local.prefs", JSON.stringify({ locale: "en", direction: "ltr" })); localStorage.setItem("planexa.local.theme", "light"); });
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.reload();
  await waitShell(page);
}

const sections = { a: sectionA, b: sectionB, c: sectionC, d: sectionD };
for (const name of picked) {
  try {
    await sections[name]();
  } catch (e) {
    record(`${name}-ABORT`, `section ${name} aborted`, false, String(e).split("\n")[0]);
  }
}

await step("Z1", "no hydration error, no uncaught page error, nothing sent off origin or to an API during the whole suite", async () => {
  const l = leaks(logs);
  return [hydration(logs).length === 0 && realErrors(logs).length === 0 && l.apiish.length === 0 && l.offOrigin.length === 0 && l.blocked.length === 0, { hydration: hydration(logs).slice(0, 2), errors: realErrors(logs).slice(0, 3), leaks: l }];
});
finish("suite8", engine);
