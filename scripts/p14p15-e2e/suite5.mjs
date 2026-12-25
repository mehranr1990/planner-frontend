// P14/P15 acceptance suite 5: arithmetic. Finance amounts (IRR scale 2, Toman/Rial, 13-digit cap, MAX_SAFE boundary, Jalali month boundary)
// and Focus spans (zero/short, rounding, midnight crossing, 24 h boundary, long-span refusal), all through the real UI; stored rows asserted exactly.
// Expected values are computed here, independently of the app (BigInt for money, Intl for days/months).
// usage: node scripts/p14p15-e2e/suite5.mjs <chromium|firefox|webkit>      (needs build B)
// Limits of reachability (honest): the Finance sheet only accepts integer digits, so HALF_UP rounding of dropped digits is not reachable from the UI
// (covered by money.test.ts); Focus spans longer than a phase cannot come from the timer, so they enter via the legacy Adopt path (bare localStorage fixture).
import { U, TZ, launch, startServer, freshProfileRoot, readDb, pollDb, maxSeq, outboxSince, open, waitShell, bodyText, hydration, realErrors, record, step, finish, sleep } from "./lib.mjs";

const engine = process.argv[2] || "chromium";
const root = freshProfileRoot("arithmetic", engine);
await startServer("B");
const { ctx, logs } = await launch(engine, root, "main");

const iso = (s) => new Date(s);
const at = (s) => iso(s).getTime();
const dayIn = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
// First day (Gregorian ISO) of the Jalali month containing `day`, from Intl's persian calendar.
function jalaliStart(day) {
  const fmt = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { timeZone: "UTC", day: "numeric" });
  let ms = Date.parse(`${day}T12:00:00Z`);
  while (Number(fmt.format(new Date(ms))) !== 1) ms -= 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}
const fromUnits2 = (units) => {
  const s = units.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
};

// ================================================================ FINANCE
const finPage = async (isoNow) => {
  const p = await ctx.newPage();
  await p.clock.setFixedTime(iso(isoNow));
  await p.goto(U("/finance"));
  await waitShell(p);
  return p;
};
/** Types `digits` into the expense sheet (display currency) and saves as Food. Resolves { rows, error } once the row appears or the error is shown. */
async function addExpense(p, digits, category = "Food") {
  const beforeRows = (await readDb(p)).financeTransactions;
  const before = beforeRows.length;
  const knownIds = new Set(beforeRows.map((x) => x.id)); // IndexedDB getAll() is ordered by the random UUID key, not by insertion: the new row is found by id
  await p.getByRole("button", { name: "Add expense" }).first().click();
  await p.getByLabel(/^Amount \(/).fill(digits);
  await p.getByLabel("Category").getByText(category, { exact: true }).click();
  await p.getByRole("button", { name: "Save expense" }).click();
  const end = Date.now() + 6000;
  let db = null;
  while (Date.now() < end) {
    db = await readDb(p);
    if (db.financeTransactions.length > before) break;
    if (await p.getByText(/Couldn.t save the expense/).count()) break;
    await sleep(150);
  }
  const error = (await p.getByText(/Couldn.t save the expense/).count()) > 0;
  if (error) await p.keyboard.press("Escape");
  await sleep(300);
  return { db, error, added: db.financeTransactions.length - before, last: db.financeTransactions.find((x) => !knownIds.has(x.id)) };
}
const SHAHRIVAR = "2026-09-22T12:00:00+03:30"; // Shahrivar 31, 1405 (last day of the month)
let p = await finPage(SHAHRIVAR);
await step("FM0", "Jalali month starts computed from Intl: 2026-09-22 -> 2026-08-23 (Shahrivar 1), 2026-09-23 -> 2026-09-23 (Mehr 1)", async () => [jalaliStart("2026-09-22") === "2026-08-23" && jalaliStart("2026-09-23") === "2026-09-23", { a: jalaliStart("2026-09-22"), b: jalaliStart("2026-09-23") }]);
await step("FB1", "budget set on the last day of Shahrivar: ONE monthly budget definition + its period starting Shahrivar 1 (2026-08-23, ending Mehr 1), limit exact (the budget model mirrors online: financeBudgetDefs + financeBudgetPeriods)", async () => {
  await p.getByRole("button", { name: "Set budget" }).click();
  await p.getByLabel(/Monthly budget/).fill("1000000");
  await p.getByRole("button", { name: "Save budget" }).click();
  const db = await pollDb(p, (d) => d.financeBudgetPeriods.length === 1);
  const b = db.financeBudgetPeriods[0];
  const def = db.financeBudgetDefs[0];
  return [db.financeBudgetDefs.length === 1 && b.budgetId === def.id && b.startDate === jalaliStart("2026-09-22") && b.endDate === jalaliStart("2026-09-23") && b.limit === "10000000.00" && b.rev === 1 && def.period === "MONTHLY" && def.calendar === "JALALI", { period: b, def }];
});
// Toman cases: expected amountRial = digits * 10 (Rial per Toman) at scale 2
const TOMAN_OK = ["1", "12345", "999999", "9007199254740"];
for (const digits of TOMAN_OK) {
  await step(`FT-${digits}`, `Toman ${digits}: stored amountRial = ${fromUnits2(BigInt(digits) * 1000n)} (exact), amountToman ${digits}, day 2026-09-22, outbox create`, async () => {
    await open(p, "/finance");
    const pre = await readDb(p);
    const seq = maxSeq(pre);
    const r = await addExpense(p, digits);
    const o = r.db ? outboxSince(r.db, seq) : [];
    const row = r.last;
    // Add-expense attaches the oldest live IRR ledger account, creating "Personal" in the same transaction when there is none (online parity):
    // the very first add emits [finance-account:create, finance-transaction:create], every later one only [finance-transaction:create].
    const wantOps = (pre.financeAccounts.length === 0 ? ["finance-account:create"] : []).concat("finance-transaction:create");
    const acct = r.db?.financeAccounts.find((a) => a.id === row?.accountId);
    return [r.added === 1 && !r.error && row.amountRial === fromUnits2(BigInt(digits) * 1000n) && row.amountToman === Number(digits) && row.day === "2026-09-22" && row.rev === 1 && o.map((x) => x[0] + ":" + x[1]).join() === wantOps.join() && !!acct && acct.currency === "IRR" && r.db.financeAccounts.length === 1, { row: row && { amountRial: row.amountRial, amountToman: row.amountToman, day: row.day, accountId: row.accountId }, accounts: r.db?.financeAccounts.length, outbox: o }];
  });
}
// 13 digits: 9007199254741 Toman -> 9007199254741000 units > MAX_SAFE_INTEGER (9007199254740991): refused with an honest error, nothing written
for (const digits of ["9007199254741", "9999999999999"]) {
  await step(`FT-${digits}`, `Toman ${digits} exceeds the safe-integer unit limit: refused with an error, NO row and NO outbox row`, async () => {
    await open(p, "/finance");
    const before = await readDb(p);
    const r = await addExpense(p, digits);
    const after = await readDb(p);
    return [r.error && r.added === 0 && after.financeTransactions.length === before.financeTransactions.length && after.outbox.length === before.outbox.length, { error: r.error, rows: after.financeTransactions.length, outbox: after.outbox.length }];
  });
}
await step("FT-14d", "a 14th digit is not accepted by the amount field (MAX_DIGITS 13): the field keeps 13 digits", async () => {
  await open(p, "/finance");
  await p.getByRole("button", { name: "Add expense" }).first().click();
  const f = p.getByLabel(/^Amount \(/);
  await f.fill("12345678901234");
  const v = (await f.inputValue()).replace(/\D/g, "");
  await p.keyboard.press("Escape");
  return [v.length <= 13, { kept: v }];
});
await step("FT-zero", "zero amount is refused in the sheet (no row)", async () => {
  await open(p, "/finance");
  const before = (await readDb(p)).financeTransactions.length;
  await p.getByRole("button", { name: "Add expense" }).first().click();
  await p.getByLabel(/^Amount \(/).fill("0");
  await p.getByLabel("Category").getByText("Food", { exact: true }).click();
  await p.getByRole("button", { name: "Save expense" }).click();
  await p.getByText("Enter an amount.").waitFor({ timeout: 5000 });
  await p.keyboard.press("Escape");
  return [(await readDb(p)).financeTransactions.length === before, "needAmount shown, nothing stored"];
});
// Rial mode: typed digits are Rial; Toman = Rial / 10 (a decimal Toman); stored amountRial must equal the typed Rial exactly
await step("FR0", "switch the display currency to Rial (preference, not data)", async () => {
  await open(p, "/finance");
  await p.getByLabel("Currency").getByText("Rial", { exact: true }).click();
  await sleep(400);
  return [(await p.locator('[data-screen="finance"]').getAttribute("data-currency")) === "rial", "data-currency=rial"];
});
for (const digits of ["1", "5", "15", "123", "9999999999999"]) {
  await step(`FR-${digits}`, `Rial ${digits}: stored amountRial = ${digits}.00 exactly, amountToman = ${Number(digits) / 10}`, async () => {
    await open(p, "/finance");
    const r = await addExpense(p, digits, "Transport");
    const row = r.last;
    return [r.added === 1 && !r.error && row.amountRial === `${digits}.00` && row.amountToman === Number(digits) / 10, { row: row && { amountRial: row.amountRial, amountToman: row.amountToman }, error: r.error }];
  });
}
await p.close();

// Month boundary: the same wall-clock minute either side of Jalali midnight (Tehran), budget + expense land in different Jalali months
const edge = async (isoNow, expectDay, tag) => {
  const q = await finPage(isoNow);
  const r = await addExpense(q, "777", "Health");
  const row = r.last;
  await q.close();
  return [r.added === 1 && row.day === expectDay, { tag, wanted: expectDay, day: row.day, amountRial: row.amountRial }];
};
await step("FM1", "23:59:30 on 2026-09-22 (Tehran): expense day 2026-09-22 (still Shahrivar)", () => edge("2026-09-22T23:59:30+03:30", "2026-09-22", "before"));
await step("FM2", "00:00:30 on 2026-09-23 (Tehran): expense day 2026-09-23 (Mehr 1)", () => edge("2026-09-23T00:00:30+03:30", "2026-09-23", "after"));
await step("FM3", "budget in Aban (a month with no expenses): its own period starting Aban 1 (2026-10-23, from Intl) under the SAME definition (display currency is Rial since FR0, so 2000000 typed = 2000000.00 Rial); Shahrivar's period unchanged", async () => {
  const q = await finPage("2026-11-05T12:00:00+03:30"); // Aban: no expenses there (Mehr has the FM2 expense, so its empty state is gone)
  await q.getByRole("button", { name: "Set budget" }).click();
  await q.getByLabel(/Monthly budget/).fill("2000000");
  await q.getByRole("button", { name: "Save budget" }).click();
  const db = await pollDb(q, (d) => d.financeBudgetPeriods.length === 2);
  await q.close();
  const starts = db.financeBudgetPeriods.map((b) => b.startDate).sort();
  const sh = db.financeBudgetPeriods.find((b) => b.startDate === "2026-08-23");
  const ab = db.financeBudgetPeriods.find((b) => b.startDate === "2026-10-23");
  return [starts.join() === ["2026-08-23", jalaliStart("2026-11-05")].join() && jalaliStart("2026-11-05") === "2026-10-23" && db.financeBudgetDefs.length === 1 && sh.budgetId === ab.budgetId && sh.rev === 1 && sh.limit === "10000000.00" && ab.limit === "2000000.00" && ab.endDate === "2026-11-22", { starts, shahrivar: sh, aban: ab }];
});

// ================================================================ FOCUS
const stamp = (s) => new Date(s).getTime();
// (a) through the real timer, clock frozen with page.clock
const focusPage = async (isoNow) => {
  const q = await ctx.newPage();
  await q.clock.setFixedTime(iso(isoNow));
  await q.goto(U("/focus"));
  await waitShell(q);
  await sleep(800);
  return q;
};
const startTimer = async (q) => {
  // a finished earlier session (FZ1) is shown as "Session complete": "Another round" starts a fresh one
  const again = q.getByRole("button", { name: "Another round" });
  if (await again.isVisible().catch(() => false)) await again.click();
  const timerOnly = q.getByRole("button", { name: "Just a timer" });
  if (await timerOnly.isVisible().catch(() => false)) await timerOnly.click();
  const start = q.getByRole("button", { name: "Start focus" });
  if (await start.isVisible().catch(() => false)) await start.click();
  await pollDb(q, (d) => d.focusSession[0]?.session?.status === "running");
};
await step("FZ1", "zero-length span through the timer (clock frozen, start then Finish session): no timeEntry, no outbox row, no error", async () => {
  const q = await focusPage("2026-12-25T10:00:00+03:30");
  const before = await readDb(q);
  await startTimer(q);
  await q.getByRole("button", { name: "Finish session" }).click();
  await sleep(2500);
  const after = await readDb(q);
  const o = outboxSince(after, maxSeq(before)).filter((x) => x[0] === "timeEntry");
  await q.close();
  return [after.timeEntry.length === before.timeEntry.length && o.length === 0 && after.focusPending.length === 0, { timeEntries: after.timeEntry.length, timeEntryOps: o, pending: after.focusPending.length }];
});
let midnightRowId = null;
// The product records time per FINISHED cycle only ("Finish session" before the cycle ends banks time on screen but writes no timeEntry, same as online),
// so the midnight crossing is a full 25-minute cycle: 23:50 -> 00:15, observed after the clock has moved past the end (00:16).
await step("FZ2", "midnight crossing through the timer: a 25 min cycle started 23:50 on 2026-12-25 ends 00:15 on 2026-12-26 (Tehran): one entry of exactly 25 min, days [25th, 26th], startAt/endAt exact", async () => {
  const q = await focusPage("2026-12-25T23:50:00+03:30");
  const before = await readDb(q);
  await startTimer(q);
  await q.clock.setFixedTime(iso("2026-12-26T00:16:00+03:30"));
  await sleep(1500);
  const after = await pollDb(q, (d) => d.timeEntry.length === before.timeEntry.length + 1, 10000);
  const row = after.timeEntry[after.timeEntry.length - 1];
  const o = outboxSince(after, maxSeq(before)).filter((x) => x[0] === "timeEntry");
  midnightRowId = row?.id;
  await q.close();
  const endMs = stamp("2026-12-26T00:15:00+03:30");
  const span = 25 * 60000;
  return [
    after.timeEntry.length === before.timeEntry.length + 1 && row.durationMs === span && row.endMs === endMs && row.startMs === endMs - span && row.endAt === new Date(endMs).toISOString() &&
      row.startAt === new Date(endMs - span).toISOString() && JSON.stringify(row.days) === JSON.stringify(["2026-12-25", "2026-12-26"]) && row.day === "2026-12-26" && row.source === "focus" && row.timezone === TZ && o.length === 1 && o[0][1] === "create",
    { row: row && { durationMs: row.durationMs, days: row.days, day: row.day, startAt: row.startAt, endAt: row.endAt, timezone: row.timezone, opId: row.opId }, outbox: o },
  ];
});

// (b) legacy Adopt path: spans the timer cannot produce
const day = "2026-12-26";
const mk = (opId, ms, endIso) => ({ opId, day, endAt: stamp(endIso), ms, timezone: TZ, cycle: 1, attempts: 0, durable: true });
const FIXTURE = [
  mk("span-999ms-0001", 999, "2026-12-26T09:00:00+03:30"),
  mk("span-0ms-000001", 0, "2026-12-26T09:05:00+03:30"),
  mk("span-9995-0001", 999.5, "2026-12-26T09:10:00+03:30"),
  mk("span-1000ms-001", 1000, "2026-12-26T09:15:00+03:30"),
  mk("span-midnight-1", 25 * 60000, "2026-12-27T00:10:00+03:30"),
  mk("span-24h-exact1", 86400000, "2026-12-26T12:00:00+03:30"),
  mk("span-24h-plus-1", 86400001, "2026-12-26T13:00:00+03:30"),
];
const expectRow = (e) => {
  const ms = Math.round(e.ms);
  const start = Math.round(e.endAt) - ms;
  return { opId: e.opId, durationMs: ms, startMs: start, endMs: e.endAt, days: [...new Set([dayIn(start), dayIn(e.endAt)])], day: e.day };
};
const RECORDED = ["span-9995-0001", "span-1000ms-001", "span-midnight-1", "span-24h-exact1"];
const SKIPPED = ["span-999ms-0001", "span-0ms-000001"];
const REFUSED = ["span-24h-plus-1"];
await step("FS1", "legacy Adopt then reload (flush on mount): exactly the valid spans become timeEntry rows with exact startMs/endMs/days/durationMs; <1 s skipped (999 ms, 0 ms); 999.5 ms rounds to 1000; 24 h accepted; midnight span has two days", async () => {
  const q = await ctx.newPage();
  await open(q, "/focus");
  const before = await readDb(q);
  await q.evaluate((l) => localStorage.setItem("mp-focus-pending-entries", JSON.stringify(l)), FIXTURE);
  await q.reload();
  await waitShell(q);
  await q.getByText("Earlier Focus data found on this device").waitFor({ timeout: 10000 });
  const unassigned = (await readDb(q)).timeEntry.length === before.timeEntry.length; // nothing attributed before the explicit click
  await q.getByRole("button", { name: "Adopt into this profile" }).click();
  await q.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click(); // adoption is confirm-gated (round 2: every legacy-Focus action asks first)
  await q.getByText("Earlier Focus data found on this device").waitFor({ state: "detached", timeout: 10000 });
  await q.reload();
  await waitShell(q);
  const db = await pollDb(q, (d) => RECORDED.every((id) => d.timeEntry.some((r) => r.opId === id)), 12000);
  const rowOf = (id) => db.timeEntry.find((r) => r.opId === id);
  const mismatches = [];
  for (const e of FIXTURE.filter((x) => RECORDED.includes(x.opId))) {
    const want = expectRow(e);
    const row = rowOf(e.opId);
    if (!row) { mismatches.push(`${e.opId}: no row`); continue; }
    for (const k of ["durationMs", "startMs", "endMs", "day"]) if (row[k] !== want[k]) mismatches.push(`${e.opId}.${k}=${row[k]} want ${want[k]}`);
    if (JSON.stringify(row.days) !== JSON.stringify(want.days)) mismatches.push(`${e.opId}.days=${JSON.stringify(row.days)} want ${JSON.stringify(want.days)}`);
    if (row.startAt !== new Date(want.startMs).toISOString() || row.endAt !== new Date(want.endMs).toISOString()) mismatches.push(`${e.opId}.iso`);
    if (row.source !== "focus" || row.taskId !== null || row.timezone !== TZ || row.rev !== 1) mismatches.push(`${e.opId}.meta`);
  }
  const skippedRows = SKIPPED.filter((id) => rowOf(id));
  const adoptedOps = db.outbox.filter((o) => o.entityType === "timeEntry" && RECORDED.includes(o.opId));
  await q.close();
  return [
    unassigned && mismatches.length === 0 && skippedRows.length === 0 && adoptedOps.length === RECORDED.length && adoptedOps.every((o) => o.op === "create" && db.timeEntry.some((r) => r.id === o.entityId && r.opId === o.opId)),
    { mismatches, skippedRows, outbox: adoptedOps.length, rows: db.timeEntry.filter((r) => /^span-/.test(r.opId)).map((r) => [r.opId, r.durationMs, r.days.join("|")]), pendingLeft: db.focusPending.map((x) => [x.opId, x.attempts]) },
  ];
});
await step("FS2", "a span longer than 24 h (86 400 001 ms) is refused: no timeEntry, no outbox row, the cycle stays queued as FAILED (attempts>0) with the 'Focus time not saved yet' banner", async () => {
  const q = await ctx.newPage();
  await open(q, "/focus");
  await sleep(1500);
  const db = await readDb(q);
  const queued = db.focusPending.find((x) => x.opId === REFUSED[0]);
  const rows = db.timeEntry.filter((r) => REFUSED.includes(r.opId));
  const ops = db.outbox.filter((o) => o.opId === REFUSED[0] || o.entityId === REFUSED[0]);
  const banner = await q.getByText("Focus time not saved yet").count();
  await q.close();
  return [rows.length === 0 && ops.length === 0 && !!queued && queued.attempts > 0 && banner >= 1, { queued: queued && { attempts: queued.attempts, ms: queued.ms }, rows: rows.length, banner }];
});
await step("FS3", "the skipped sub-second cycles are not left half-done: neither queued as failed nor stored (record only what actually happened)", async () => {
  const q = await ctx.newPage();
  await open(q, "/focus");
  const db = await readDb(q);
  const left = db.focusPending.filter((x) => SKIPPED.includes(x.opId)).map((x) => [x.opId, x.attempts]);
  await q.close();
  return [db.timeEntry.every((r) => !SKIPPED.includes(r.opId)) && left.every((x) => x[1] === 0), { stillQueued: left, note: "queued-but-not-failed is allowed; failed (attempts>0) would be a defect" }];
});
await step("ERR", "no page errors / hydration errors", async () => [realErrors(logs).length === 0 && hydration(logs).length === 0, { errors: realErrors(logs).slice(0, 5), hydration: hydration(logs) }]);
await ctx.close();
finish("suite5", engine);
