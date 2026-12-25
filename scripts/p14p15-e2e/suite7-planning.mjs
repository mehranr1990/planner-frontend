// suite7 section: PLANNING (PL*): weekly review history on Planning == the Review screen's data, a task-linked Time Block from the Calendar record editor
// (+ block follow on rename / reschedule), capacity numbers on Planning + My Day recomputed from the raw rows, the task RecurrencePanel + label choices
// (a Repeat task creates a series), and the Shutdown rollover dialog (exact-revision task write + the plan rows). Offline, raw IndexedDB assertions.
// Expected strings are READ from the message files (src/messages/en/*.json) so a copy edit never makes this section lie. Digits: the UI prints
// Persian digits by default: every number read from the page goes through enDigits(). Dates are never matched as text (Jalali): list rows are mapped by index.
import fs from "node:fs";
import path from "node:path";
import { ROOT, TZ, open, readDb, pollDb, enDigits, tehranDay, step, sleep, waitShell, bodyText, quickAdd, createViaUi, opsOf } from "./lib.mjs";

const msg = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, "src/messages/en", `${file}.json`), "utf8"));
const RT = msg("personal").runtime;
const RV = msg("review");
const MD = msg("myDay");
const TK = msg("tasks");
const SH = msg("shutdown");
const norm = (t) => String(t).replace(/\s+/g, " ").trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------- independent date / capacity arithmetic (Tehran has no DST: +03:30)
const addDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekdayOf = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
const dayStartMs = (day) => Date.parse(`${day}T00:00:00+03:30`);
const clockOf = (ms) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(ms));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
};
const hm = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const unionMin = (spans) => {
  const out = [];
  for (const s of [...spans].sort((a, b) => a[0] - b[0])) {
    if (s[1] <= s[0]) continue;
    const last = out.at(-1);
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else out.push([...s]);
  }
  return out;
};
const total = (spans) => unionMin(spans).reduce((n, s) => n + (s[1] - s[0]) / 60000, 0);
/** Capacity of one day from the RAW rows only (no app code): null figures when there are no working hours. */
function expectedCapacity(db, day) {
  const wh = (db.planWorkingHours ?? []).find((r) => r.key === "workingHours")?.workingHours ?? null;
  const busyRaw = db.planBlocks
    .filter((b) => b.kind !== "break" && b.calendar?.status !== "CANCELED" && !b.allDay)
    .map((b) => {
      if (b.calendar?.recurrence) throw new Error("a recurring event exists: the section would have to expand it");
      return [Date.parse(b.start), Date.parse(b.end)];
    });
  const lo = dayStartMs(day);
  const hi = dayStartMs(addDay(day, 1));
  const busy = busyRaw.map(([s, e]) => [Math.max(s, lo), Math.min(e, hi)]).filter(([s, e]) => e > s);
  if (!wh) return { available: null, reserved: null, remaining: null };
  const intervals = wh.exceptions.find((x) => x.date === day)?.intervals ?? wh.intervalsByWeekday[weekdayOf(day)];
  const avail = intervals.map((i) => [dayStartMs(day) + hm(i.start) * 60000, dayStartMs(day) + hm(i.end) * 60000]);
  const inside = [];
  for (const a of unionMin(avail)) for (const b of unionMin(busy)) {
    const s = Math.max(a[0], b[0]);
    const e = Math.min(a[1], b[1]);
    if (e > s) inside.push([s, e]);
  }
  const available = total(avail);
  const reserved = total(inside);
  return { available, reserved, remaining: Math.max(0, available - reserved) };
}
/** "Xh YYm" / "Xh" / "Ym" / "Unknown" (after enDigits) -> minutes | null. */
function parseDur(text) {
  const t = norm(enDigits(text));
  if (t === RT.unknown) return null;
  const m = /^(?:(\d+)h)?(?: ?(\d+)m)?$/.exec(t);
  if (!m || t === "") throw new Error(`not a duration: "${t}"`);
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
}

const weekStartOf = (day) => addDay(day, -((weekdayOf(day) - 6 + 7) % 7)); // Iranian week (IRAN_WEEK.weekStartsOn = 6), the local account default
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default async function run(env) {
  const { page } = env;
  const onDialog = (d) => void d.accept(); // window.confirm gates (rollover commit, review remove ...) are accepted: every one is asserted by its write
  page.on("dialog", onDialog);
  const today = tehranDay();
  const tomorrow = addDay(today, 1);
  const S = {}; // shared state between steps

  const outboxOf = (db, seq) => db.outbox.filter((o) => (o.seq ?? 0) > seq).sort((a, b) => a.seq - b.seq);

  // ================================================================ (1) weekly review: Review screen -> Planning history
  await step("PL1", "Review screen: 'Save & exit' on the Reflect step writes ONE reviewWeekly row (rev 1, step reflect, the three answers) and EXACTLY [weeklyReview:create]", async () => {
    const before = await readDb(page);
    await open(page, "/review");
    await page.waitForFunction(() => /\/review\/.+/.test(location.pathname) || /Not enough week yet/.test(document.body.innerText), null, { timeout: 15000 });
    if (/Not enough week yet/.test(await bodyText(page))) await page.getByRole("link", { name: RV.tooEarly.lastWeek }).click();
    await page.waitForFunction(() => /\/review\/.+/.test(location.pathname), null, { timeout: 15000 });
    await page.goto(page.url().split("?")[0] + "?step=reflect");
    await waitShell(page);
    S.rv = { well: `pl-well-${Date.now() % 1e6}`, slip: "pl slipped line", change: "pl change line" };
    await page.getByLabel(RV.reflect.wentWell.label, { exact: true }).fill(S.rv.well);
    await page.getByLabel(RV.reflect.slipped.label, { exact: true }).fill(S.rv.slip);
    await page.getByLabel(RV.reflect.change.label, { exact: true }).fill(S.rv.change);
    await env.mark();
    await page.getByRole("button", { name: RV.saveExit, exact: true }).click();
    const { db, o } = await env.delta((d) => d.reviewWeekly.length > before.reviewWeekly.length);
    const rows = db.reviewWeekly.filter((r) => !before.reviewWeekly.some((x) => x.id === r.id));
    const row = rows[0];
    S.week = row?.id;
    const ok = rows.length === 1 && row.rev === 1 && row.review.step === "reflect" && row.review.wentWell === S.rv.well && row.review.slipped === S.rv.slip && row.review.change === S.rv.change && row.review.completedAt === null && eq(o, [["weeklyReview", "create", row.id, null, "pending"]]);
    return [ok, { row, outbox: o }];
  });

  await step("PL2", "Planning > Weekly Review history lists exactly the stored weeks (newest first); opening the list and the review WRITES NOTHING (no outbox op, rows byte-identical) and its reflection holds the saved answers", async () => {
    await open(page, "/review"); // leave the Review screen first: a clean navigation to Planning
    await open(page, "/planning");
    const card = page.locator("section, div").filter({ has: page.getByRole("heading", { name: RT.weeklyReviewHistory, exact: true }) }).last();
    await card.getByRole("heading", { name: RT.weeklyReviewHistory, exact: true }).waitFor({ timeout: 15000 });
    await sleep(1500);
    S.pl2 = norm((await card.innerText()).slice(0, 300));
    const rowsBefore = JSON.stringify((await readDb(page)).reviewWeekly);
    await env.mark();
    const items = card.locator("ul > li > button");
    await items.first().waitFor({ timeout: 10000 }).catch((e) => {
      throw new Error(`history card text: "${S.pl2}" :: ${String(e).slice(0, 60)}`);
    });
    const stored = (await readDb(page)).reviewWeekly;
    const count = await items.count();
    await items.nth(0).click(); // newest first: our week is the only/newest one unless an earlier section stored more
    const area = page.getByRole("textbox", { name: new RegExp(`^${esc(RT.reviewReflection)}`) });
    await area.waitFor({ timeout: 10000 });
    await page.waitForFunction(() => document.querySelector("textarea")?.value?.length > 0, null, { timeout: 8000 });
    const text = await area.inputValue();
    const newest = [...stored].sort((a, b) => (a.id < b.id ? 1 : -1))[0];
    await sleep(500);
    const { db, o } = await env.delta(() => true, 300);
    const writesNothing = o.length === 0 && JSON.stringify(db.reviewWeekly) === rowsBefore;
    const holds = newest.id === S.week ? text.includes(S.rv.well) && text.includes(S.rv.slip) && text.includes(S.rv.change) : true;
    return [count === stored.length && writesNothing && holds && newest.id === S.week, { listed: count, stored: stored.length, newest: newest.id, week: S.week, outbox: o, textHead: text.slice(0, 160) }];
  });

  await step("PL3", "editing the reflection ON Planning and saving writes the SAME row (rev 2, [weeklyReview:update@1]); the Review screen then shows that text (one data set)", async () => {
    const area = page.getByRole("textbox", { name: new RegExp(`^${esc(RT.reviewReflection)}`) });
    const edited = (await area.inputValue()).replace(S.rv.well, `${S.rv.well}-edited`);
    await area.fill(edited);
    await env.mark();
    const detail = page.locator("section").filter({ has: page.getByRole("textbox", { name: new RegExp(`^${esc(RT.reviewReflection)}`) }) }).last();
    await detail.getByRole("button", { name: RT.save, exact: true }).click();
    const { db, o } = await env.delta((d) => d.reviewWeekly.find((r) => r.id === S.week)?.rev === 2);
    const row = db.reviewWeekly.find((r) => r.id === S.week);
    await open(page, `/review/${S.week}?step=reflect`);
    const shown = await page.getByLabel(RV.reflect.wentWell.label, { exact: true }).inputValue();
    return [row?.rev === 2 && row.review.wentWell === `${S.rv.well}-edited` && row.review.slipped === S.rv.slip && row.review.step === "reflect" && eq(o, [["weeklyReview", "update", S.week, 1, "pending"]]) && shown === `${S.rv.well}-edited`, { row: row?.review, outbox: o, shown }];
  });

  // ================================================================ (3a) capacity BEFORE any hours exist (unknown, never invented)
  const planningCaps = async () => {
    await open(page, "/planning");
    const h = page.getByRole("heading", { name: RT.scheduleCapacity, exact: true });
    await h.waitFor({ timeout: 15000 });
    const lis = h.locator("xpath=following-sibling::ul[1]/li");
    await lis.first().waitFor({ timeout: 10000 });
    const texts = [];
    for (let i = 0; i < (await lis.count()); i++) texts.push(norm(enDigits(await lis.nth(i).innerText())));
    return texts.map((t) => {
      const m = new RegExp(`${esc(RT.availableCapacity)} (.+?) · ${esc(RT.reservedCapacity)} (.+?) · ${esc(RT.remainingCapacity)} (.+)$`).exec(t);
      if (!m) throw new Error(`capacity row unparsed: ${t}`);
      return { available: parseDur(m[1]), reserved: parseDur(m[2]), remaining: parseDur(m[3]) };
    });
  };
  const checkPlanning = async (label) => {
    const db = await readDb(page);
    const rows = await planningCaps();
    const ws = weekStartOf(today);
    const want = Array.from({ length: 7 }, (_, i) => expectedCapacity(db, addDay(ws, i)));
    const bad = rows.map((r, i) => (eq(r, { available: want[i].available, reserved: want[i].reserved, remaining: want[i].remaining }) ? null : { day: addDay(ws, i), ui: r, want: want[i] })).filter(Boolean);
    return [rows.length === 7 && bad.length === 0, { weekStart: ws, bad, ui: rows.map((r) => [r.available, r.reserved, r.remaining]) }];
  };
  const myDayPill = async () => {
    await open(page, "/my-day");
    const group = page.getByRole("group", { name: MD.capacity.caption, exact: true });
    const unknown = page.getByText(MD.capacity.unknown, { exact: false });
    await Promise.race([group.waitFor({ timeout: 15000 }), unknown.first().waitFor({ timeout: 15000 })]);
    if ((await group.count()) === 0) return { known: false };
    const t = norm(enDigits(await group.innerText()));
    const m = new RegExp(`(.+?) of (.+?) planned`).exec(t.replace(MD.capacity.caption, "").trim());
    const f = /(\d+h(?: \d+m)?|\d+m) free/.exec(t);
    return { known: true, planned: m ? parseDur(m[1]) : NaN, total: m ? parseDur(m[2]) : NaN, free: f ? parseDur(f[1]) : null, over: /Overloaded/.test(t), text: t };
  };
  const checkMyDay = async () => {
    const db = await readDb(page);
    const want = expectedCapacity(db, today);
    const ui = await myDayPill();
    if (want.available === null) return [ui.known === false, { ui, want }];
    const ok = ui.known && ui.planned === want.reserved && ui.total === want.available && (ui.over ? want.reserved > want.available : ui.free === want.remaining);
    return [ok, { ui, want }];
  };

  await step("PL4", "capacity with NO working hours: Planning shows 'Unknown' for every figure and My Day shows 'Capacity unknown', exactly as the raw rows say (no invented hours)", async () => {
    const db = await readDb(page);
    S.hadHours = !!(db.planWorkingHours ?? []).find((r) => r.key === "workingHours")?.workingHours;
    const [okP, dP] = await checkPlanning("planning");
    const [okM, dM] = await checkMyDay();
    return [okP && okM, { hadHoursBefore: S.hadHours, planning: dP, myDay: dM }];
  });

  await step("PL5", "Planning > Working intervals: Save with a 08:00-16:30 interval today (09:00-17:00 on the other days) writes planWorkingHours (rev+1) and EXACTLY [workingHours:create|update]", async () => {
    await open(page, "/planning");
    const toggle = page.getByRole("button", { name: RT.workingIntervals, exact: true });
    await toggle.click();
    const sec = page.locator("section").filter({ has: toggle }).last();
    const fs7 = sec.locator("fieldset");
    await fs7.first().waitFor({ timeout: 10000 });
    for (let i = 0; i < 7; i++) {
      if ((await fs7.nth(i).getByLabel(RT.startTime, { exact: true }).count()) === 0) await fs7.nth(i).getByRole("button", { name: RT.addInterval, exact: true }).click();
    }
    const w = weekdayOf(today);
    await fs7.nth(w).getByLabel(RT.startTime, { exact: true }).first().fill("08:00");
    await fs7.nth(w).getByLabel(RT.endTime, { exact: true }).first().fill("16:30");
    const before = (await readDb(page)).planWorkingHours.find((r) => r.key === "workingHours");
    await env.mark();
    await sec.getByRole("button", { name: RT.save, exact: true }).click();
    const { db, o } = await env.delta((d) => (d.planWorkingHours.find((r) => r.key === "workingHours")?.rev ?? 0) > (before?.rev ?? 1));
    const row = db.planWorkingHours.find((r) => r.key === "workingHours");
    const wh = row?.workingHours;
    const day = (i) => (wh?.intervalsByWeekday[i] ?? []).map((x) => `${x.start}-${x.end}`).join(",");
    const want = before ? ["workingHours", "update", "workingHours", before.rev, "pending"] : ["workingHours", "create", "workingHours", null, "pending"];
    const okDays = Array.from({ length: 7 }, (_, i) => day(i) === (i === w ? "08:00-16:30" : "09:00-17:00")).every(Boolean);
    return [row?.rev === (before?.rev ?? 1) + 1 && okDays && eq(o, [want]), { rev: row?.rev, days: Array.from({ length: 7 }, (_, i) => day(i)), outbox: o }];
  });
  await step("PL6", "capacity WITH hours and no blocks: Planning (7 days) and My Day equal the figures recomputed from the raw working-hours row (available 8h30m today, reserved 0, remaining 8h30m)", async () => {
    const [okP, dP] = await checkPlanning("planning");
    const [okM, dM] = await checkMyDay();
    const db = await readDb(page);
    const today510 = expectedCapacity(db, today).available === 510;
    return [okP && okM && today510, { planning: dP, myDay: dM, today510 }];
  });

  // ================================================================ (2) time block linked to a task, from the Calendar record editor
  const TASK = `pl-tb-task-${Date.now() % 1e6}`;
  const BLOCK_TITLE = "pl-tb-block";
  await step("PL7", "Calendar > Event and Time Block records > New Time Block (10:00-11:30 today) linked to a task: ONE block row (kind task, TIME_BLOCK, selectedTaskRevision == task rev), the task row byte-identical, EXACTLY [block:create]", async () => {
    await createViaUi(page, TASK);
    const db0 = await readDb(page);
    const task = db0.tasks.find((t) => t.title === TASK);
    S.taskId = task.id;
    S.taskBefore = JSON.stringify(task);
    await open(page, "/calendar");
    await page.getByRole("button", { name: RT.calendarRecords, exact: true }).click();
    await page.getByRole("button", { name: RT.newTimeBlock, exact: true }).click();
    const form = page.locator("section").filter({ hasText: RT.timeBlockLinkHelp }).last();
    await form.getByLabel(RT.title, { exact: true }).fill(BLOCK_TITLE);
    await form.getByLabel(RT.startTime, { exact: true }).fill("10:00");
    await form.getByLabel(RT.endTime, { exact: true }).fill("11:30");
    await form.getByRole("combobox", { name: new RegExp(esc(RT.linkedPersonalTask)) }).click();
    await page.getByRole("option", { name: TASK, exact: true }).click();
    await env.mark();
    await form.getByRole("button", { name: RT.save, exact: true }).click();
    const { db, o } = await env.delta((d) => d.planBlocks.some((b) => b.taskId === S.taskId));
    const block = db.planBlocks.find((b) => b.taskId === S.taskId);
    S.blockId = block?.id;
    const t1 = db.tasks.find((t) => t.id === S.taskId);
    const sch = block?.calendarSchedule;
    const ok =
      !!block && block.kind === "task" && block.calendarKind === "TIME_BLOCK" && block.title === BLOCK_TITLE && block.rev === 1 && block.calendar?.selectedTaskRevision === task.rev && block.calendar?.status === "ACTIVE" &&
      sch?.kind === "TIMED" && sch.localStart === `${today}T10:00` && sch.localEnd === `${today}T11:30` && Date.parse(block.start) === Date.parse(`${today}T10:00:00+03:30`) && Date.parse(block.end) === Date.parse(`${today}T11:30:00+03:30`) &&
      JSON.stringify(t1) === S.taskBefore && eq(o, [["block", "create", block.id, null, "pending"]]);
    return [ok, { block: block && { id: block.id, kind: block.kind, calendarKind: block.calendarKind, rev: block.rev, start: block.start, end: block.end, selectedTaskRevision: block.calendar?.selectedTaskRevision, sch }, taskUntouched: JSON.stringify(t1) === S.taskBefore, outbox: o }];
  });

  await step("PL8", "capacity after the block: Planning + My Day show reserved 1h 30m today (block inside the 08:00-16:30 hours), recomputed from the raw block + hours rows", async () => {
    const [okP, dP] = await checkPlanning("planning");
    const [okM, dM] = await checkMyDay();
    const db = await readDb(page);
    const want = expectedCapacity(db, today);
    return [okP && okM && want.reserved === 90 && want.remaining === 420, { planning: dP, myDay: dM, want }];
  });

  await step("PL9", "block follow, RENAME: renaming the linked task on the Tasks list (inline edit) writes the task (rev 2) and its block (title follows, same start/end, rev 2): EXACTLY [task:update@1, block:update@1]", async () => {
    await open(page, "/tasks?tab=all");
    const row = page.locator(`li[data-task-row="${S.taskId}"]`);
    await row.waitFor({ timeout: 15000 });
    await row.locator("button[id^='task-title'], button").filter({ hasText: TASK }).first().click();
    const input = page.getByLabel(TK.edit.title, { exact: true });
    S.renamed = `${TASK}-renamed`;
    await input.fill(S.renamed);
    const b0 = (await readDb(page)).planBlocks.find((b) => b.id === S.blockId);
    await env.mark();
    await input.press("Enter");
    const { db, o } = await env.delta((d) => d.tasks.find((t) => t.id === S.taskId)?.title === S.renamed && d.planBlocks.find((b) => b.id === S.blockId)?.title === S.renamed);
    const t = db.tasks.find((x) => x.id === S.taskId);
    const b = db.planBlocks.find((x) => x.id === S.blockId);
    S.blockAfterRename = b;
    return [t?.rev === 2 && b?.rev === 2 && b.title === S.renamed && b.start === b0.start && b.end === b0.end && eq(b.calendarSchedule, b0.calendarSchedule) && eq(o, [["task", "update", S.taskId, 1, "pending"], ["block", "update", S.blockId, 1, "pending"]]), { task: { rev: t?.rev, title: t?.title }, block: { rev: b?.rev, title: b?.title, start: b?.start, end: b?.end }, outbox: o }];
  });

  await step("PL10", "block follow, MOVE: Reschedule > Tomorrow moves the block to tomorrow and sets the task's date/time/length from it: EXACTLY [block:update@2, task:update@2]; block length unchanged (90 min)", async () => {
    await open(page, "/tasks?tab=all");
    const row = page.locator(`li[data-task-row="${S.taskId}"]`);
    await row.waitFor({ timeout: 15000 });
    await row.locator("button").filter({ hasText: S.renamed }).first().click();
    await page.getByRole("button", { name: TK.edit.date, exact: true }).click().catch(async () => {
      await page.locator(`li[data-task-row="${S.taskId}"] button[title="${TK.edit.date}"]`).click();
    });
    await env.mark();
    await page.getByRole("menuitem", { name: /^Tomorrow/ }).first().click();
    const { db, o } = await env.delta((d) => d.tasks.find((t) => t.id === S.taskId)?.date === tomorrow);
    const t = db.tasks.find((x) => x.id === S.taskId);
    const b = db.planBlocks.find((x) => x.id === S.blockId);
    const startClock = b ? clockOf(Date.parse(b.start)) : null;
    const len = b ? (Date.parse(b.end) - Date.parse(b.start)) / 60000 : null;
    S.moved = { time: t?.time };
    const ok =
      !!b && !!t && b.rev === 3 && t.rev === 3 && t.date === tomorrow && t.time === startClock && tehranDay(Date.parse(b.start)) === tomorrow && len === 90 && t.durationMinutes === 90 && b.calendarSchedule?.localStart === `${tomorrow}T${startClock}` &&
      eq(o, [["block", "update", S.blockId, 2, "pending"], ["task", "update", S.taskId, 2, "pending"]]);
    return [ok, { task: { rev: t?.rev, date: t?.date, time: t?.time, duration: t?.durationMinutes }, block: { rev: b?.rev, start: b?.start, end: b?.end, schedule: b?.calendarSchedule }, len, outbox: o }];
  });

  await step("PL11", "capacity follows the move: today's reserved time is back to 0 and tomorrow's (Planning list index +1) reserved = 1h 30m, all recomputed from the raw rows", async () => {
    const [okP, dP] = await checkPlanning("planning");
    const [okM, dM] = await checkMyDay();
    const db = await readDb(page);
    const a = expectedCapacity(db, today);
    const b = expectedCapacity(db, tomorrow);
    return [okP && okM && a.reserved === 0 && b.reserved === 90, { planning: dP, myDay: dM, today: a, tomorrow: b }];
  });

  // ================================================================ (4) labels (Tasks panel -> Create screen) and a recurring series (detail page RecurrencePanel)
  const LABEL = `pl-label-${Date.now() % 1e6}`;
  await step("PL12", "Tasks > Manage labels > New label: ONE taskLabel row (rev 1, active) and EXACTLY [taskLabel:create]", async () => {
    await open(page, "/tasks");
    await page.getByRole("button", { name: RT.manageLabels, exact: true }).click();
    const panel = page.locator("div").filter({ has: page.getByRole("button", { name: RT.manageLabels, exact: true }) }).last();
    const before = await readDb(page);
    await panel.getByLabel(RT.labelName, { exact: true }).fill(LABEL);
    await env.mark();
    await panel.getByRole("button", { name: RT.save, exact: true }).click();
    const { db, o } = await env.delta((d) => (d.taskLabels ?? []).some((l) => l.name === LABEL));
    const row = db.taskLabels.find((l) => l.name === LABEL);
    S.labelId = row?.id;
    return [!!row && row.rev === 1 && !row.archivedAt && db.taskLabels.length === (before.taskLabels?.length ?? 0) + 1 && eq(o, [["taskLabel", "create", row.id, null, "pending"]]), { row, outbox: o }];
  });

  const RTASK = `pl-rec-task-${Date.now() % 1e6}`;
  await step("PL13", "Create task screen shows the label as a choice (More options): picking it fills Labels; 'Repeat weekly' + Create writes the task with the label and a WEEKLY series: EXACTLY [task:create, taskRecurrence:create, task:update@1] then, per occurrence day through today+7, [task:create(stable id), taskRecurrenceOccurrence:create(seriesId@date)]", async () => {
    await open(page, "/tasks/create");
    await page.getByLabel(TK.create.fields.title).first().fill(RTASK);
    await page.getByRole("button", { name: TK.create.more.toggle, exact: false }).first().click();
    const choice = page.getByRole("button", { name: LABEL, exact: true });
    await choice.waitFor({ timeout: 10000 });
    await choice.click();
    const labelsVal = await page.getByLabel(TK.create.fields.labels, { exact: true }).inputValue();
    const sw = page.getByRole("switch", { name: TK.create.fields.repeat, exact: true });
    if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
    await env.mark();
    await page.getByRole("button", { name: "Create task" }).click();
    await page.waitForFunction(() => /added (to|without)/i.test(document.body.innerText), null, { timeout: 15000 });
    const { db, o } = await env.delta((d) => d.tasks.filter((t) => t.title === RTASK && t.recurrenceOccurrenceId).length >= 2);
    const t = db.tasks.find((x) => x.title === RTASK && !x.recurrenceOccurrenceId);
    const series = db.taskRecurrences.find((s) => s.taskId === t?.id);
    S.rec = { taskId: t?.id, seriesId: series?.id };
    const d7 = addDay(today, 7);
    const maps = (db.taskRecurrenceOccurrences ?? []).filter((m) => m.seriesId === series?.id).sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
    const occTasks = db.tasks.filter((x) => x.recurrenceSeriesId === series?.id && x.recurrenceOccurrenceId);
    S.maps = maps;
    const occOps = maps.flatMap((m) => [["task", "create", m.taskId, null, "pending"], ["taskRecurrenceOccurrence", "create", `${series.id}@${m.localDate}`, null, "pending"]]);
    const occOk =
      eq(maps.map((m) => m.localDate), [today, d7]) && maps.every((m) => m.state === "PENDING" && m.id === `${series.id}@${m.localDate}` && /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(m.taskId)) &&
      occTasks.length === 2 && occTasks.every((x) => maps.some((m) => m.taskId === x.id && x.date === m.localDate && x.recurrenceOccurrenceId === m.id && x.status === "open" && eq(x.labels, [LABEL]) && x.recurring === true));
    const ok =
      labelsVal === LABEL && !!t && eq(t.labels, [LABEL]) && t.recurring === true && t.rev === 2 && t.recurrenceSeriesId === series?.id && !!series && series.rev === 1 && !series.retiredAt && series.rule.rule.kind === "WEEKLY" && series.rule.rule.interval === 1 &&
      series.rule.startDate === today && series.rule.endDate === null && eq(series.exceptions, {}) && occOk &&
      eq(o, [["task", "create", t.id, null, "pending"], ["taskRecurrence", "create", series.id, null, "pending"], ["task", "update", t.id, 1, "pending"], ...occOps]);
    return [ok, { labelsVal, task: t && { rev: t.rev, labels: t.labels, recurring: t.recurring, seriesId: t.recurrenceSeriesId }, series: series && { rev: series.rev, rule: series.rule }, maps, occTasks: occTasks.length, outbox: o }];
  });

  const panelOf = () => page.locator("div").filter({ has: page.getByRole("button", { name: RT.recurringTasks, exact: true }) }).last();
  const occButtons = () => panelOf().locator("button[aria-pressed]");
  await step("PL14", "task DETAIL page shows the RecurrencePanel for the series task (collapsed 'Recurring Tasks'); opening it lists the series' own occurrences (weekly: today and today+7 = the materialisation horizon) with the series task link; the hidden master is not on the Tasks list (exactly one row titled like it: today's occurrence)", async () => {
    await open(page, `/tasks/${S.rec.taskId}`);
    const btn = page.getByRole("button", { name: RT.recurringTasks, exact: true });
    await btn.waitFor({ timeout: 15000 });
    const before = (await btn.getAttribute("aria-expanded")) === "false";
    await btn.click();
    await page.getByRole("link", { name: RT.seriesTask, exact: true }).waitFor({ timeout: 10000 });
    await occButtons().first().waitFor({ timeout: 10000 });
    const n = await occButtons().count();
    const href = await page.getByRole("link", { name: RT.seriesTask, exact: true }).getAttribute("href");
    S.taskRowBeforeOcc = JSON.stringify((await readDb(page)).tasks.find((t) => t.id === S.rec.taskId));
    await open(page, "/tasks");
    await page.getByText(RTASK, { exact: false }).first().waitFor({ timeout: 10000 });
    const listed = await page.getByText(RTASK, { exact: false }).count();
    await open(page, `/tasks/${S.rec.taskId}`);
    await page.getByRole("button", { name: RT.recurringTasks, exact: true }).click();
    await occButtons().first().waitFor({ timeout: 10000 });
    return [before && n === 2 && href.endsWith(`/personal/tasks/${S.rec.taskId}`) && listed === 1, { collapsedFirst: before, occurrences: n, href, listedOnTasks: listed }];
  });

  await step("PL15", "occurrence 1 > 'Complete occurrence': the OCCURRENCE TASK becomes done (rev 1->2) and its mapping row DONE; the series row and the master task are untouched; EXACTLY [task:update@1(occurrence task), taskRecurrenceOccurrence:update@1]; UI says Done", async () => {
    await occButtons().nth(0).click();
    await panelOf().getByText(RT.thisOccurrence, { exact: false }).first().waitFor({ timeout: 8000 });
    await env.mark();
    await panelOf().getByRole("button", { name: RT.complete, exact: true }).click();
    const m0 = S.maps[0];
    const { db, o } = await env.delta((d) => d.taskRecurrenceOccurrences?.find((m) => m.id === m0.id)?.state === "DONE");
    const s = db.taskRecurrences.find((x) => x.id === S.rec.seriesId);
    const m = db.taskRecurrenceOccurrences.find((x) => x.id === m0.id);
    const occ = db.tasks.find((t) => t.id === m0.taskId);
    await panelOf().getByText(RT.occurrenceStates.DONE, { exact: false }).first().waitFor({ timeout: 8000 });
    const other = db.taskRecurrenceOccurrences.find((x) => x.id === S.maps[1].id);
    return [m?.rev === 2 && m.reason === null && occ?.status === "done" && occ.rev === 2 && s?.rev === 1 && Object.keys(s.exceptions).length === 0 && other?.state === "PENDING" && JSON.stringify(db.tasks.find((t) => t.id === S.rec.taskId)) === S.taskRowBeforeOcc && eq(o, [["task", "update", m0.taskId, 1, "pending"], ["taskRecurrenceOccurrence", "update", m0.id, 1, "pending"]]), { map: m, occ: occ && { status: occ.status, rev: occ.rev }, seriesRev: s?.rev, outbox: o }];
  });
  await step("PL16", "occurrence 2 > 'Skip occurrence': the occurrence task is DELETED (+ tombstone), the mapping row SKIPPED/USER_SKIP keeps the decision with its taskId; the DONE occurrence and the series are untouched; EXACTLY [task:delete@1, taskRecurrenceOccurrence:update@1]; UI says Skipped", async () => {
    await occButtons().nth(1).click();
    await panelOf().getByRole("button", { name: RT.skip, exact: true }).waitFor({ timeout: 8000 });
    await env.mark();
    await panelOf().getByRole("button", { name: RT.skip, exact: true }).click();
    const m1 = S.maps[1];
    const { db, o } = await env.delta((d) => d.taskRecurrenceOccurrences?.find((m) => m.id === m1.id)?.state === "SKIPPED");
    const m = db.taskRecurrenceOccurrences.find((x) => x.id === m1.id);
    const done = db.taskRecurrenceOccurrences.find((x) => x.id === S.maps[0].id);
    const s = db.taskRecurrences.find((x) => x.id === S.rec.seriesId);
    await panelOf().getByText(RT.occurrenceStates.SKIPPED, { exact: false }).first().waitFor({ timeout: 8000 });
    const tomb = (db.tombstones ?? []).some((x) => x.entityId === m1.taskId || x.id === m1.taskId || JSON.stringify(x).includes(m1.taskId));
    return [m?.reason === "USER_SKIP" && m.rev === 2 && m.taskId === m1.taskId && !db.tasks.some((t) => t.id === m1.taskId) && tomb && done?.state === "DONE" && s?.rev === 1 && eq(o, [["task", "delete", m1.taskId, 1, "pending"], ["taskRecurrenceOccurrence", "update", m1.id, 1, "pending"]]), { map: m, tomb, seriesRev: s?.rev, outbox: o }];
  });

  // ================================================================ week plan on Planning (rows == the list), then (5) shutdown rollover
  await step("PL17", "Planning: 'Create week plan' writes ONE planWeeks row (weekStart = the account week, rev 1) and EXACTLY [planWeek:create]; each day's 'Selected: N' equals the raw planDays row (blocked 0)", async () => {
    await open(page, "/planning");
    const btn = page.getByRole("button", { name: RT.createWeekPlan, exact: true });
    await btn.waitFor({ timeout: 15000 });
    const before = await readDb(page);
    await env.mark();
    await btn.click();
    const { db, o } = await env.delta((d) => (d.planWeeks ?? []).length > (before.planWeeks ?? []).length);
    const ws = weekStartOf(today);
    const row = db.planWeeks.find((w) => w.weekStartDate === ws);
    const h = page.getByText(RT.weekPlanScope, { exact: true });
    await h.waitFor({ timeout: 10000 });
    const lis = h.locator("xpath=following-sibling::ul[1]/li");
    const n = await lis.count();
    const uiCounts = [];
    for (let i = 0; i < n; i++) {
      const m = /Selected: (\d+) · blocked: (\d+)/.exec(norm(enDigits(await lis.nth(i).innerText())));
      uiCounts.push(m ? [Number(m[1]), Number(m[2])] : null);
    }
    const want = Array.from({ length: 7 }, (_, i) => [(db.planDays.find((p) => p.date === addDay(ws, i))?.items.length ?? 0), 0]);
    return [!!row && row.rev === 1 && n === 7 && eq(uiCounts, want) && eq(o, [["planWeek", "create", ws, null, "pending"]]), { row, uiCounts, want, outbox: o }];
  });

  await step("PL18", "Shutdown 'Finish day' opens the rollover dialog (confirm-gated): 'Include routed Tasks' writes the source plan [planDay:create, planDay:update@1..N]; 'Confirm selected moves' writes target+source in ONE transaction (adjacent seq) EXACTLY [planDay:create(tomorrow), planDay:update@N+1(today)] and moves the plan items", async () => {
    // an open task dated today is needed: Today-tab quick add gives it the date (and keeps the earlier tasks that are dated today)
    await open(page, "/tasks");
    S.shut = `pl-shut-${Date.now() % 1e6}`;
    // the Today tab shows no quick-add row once every task dated today is done (PL15 completed the series' only one): add from the "All" tab with the date word
    await page.getByRole("radio", { name: /^All/ }).first().click();
    await quickAdd(page, `${S.shut} today`);
    const db0 = await pollDb(page, (d) => d.tasks.some((t) => t.title === S.shut));
    const st = db0.tasks.find((t) => t.title === S.shut);
    if (st.date !== today) throw new Error(`quick add dated the task ${st.date}, wanted ${today}`);
    const unfinished = db0.tasks.filter((t) => t.status === "open" && t.date === today).map((t) => t.id).sort();
    const N = unfinished.length;
    S.N = N;
    S.unfinished = unfinished;
    await open(page, "/shutdown");
    await page.getByRole("button", { name: SH.finish.action, exact: true }).first().waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: SH.finish.action, exact: true }).first().click();
    await page.getByRole("heading", { name: RT.rolloverPreview, exact: true }).waitFor({ timeout: 10000 });
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("button", { name: RT.includeSourcePlan, exact: true }).waitFor({ timeout: 10000 });
    const planBefore = await readDb(page);
    await env.mark();
    await dlg.getByRole("button", { name: RT.includeSourcePlan, exact: true }).click();
    const prep = await env.delta((d) => (d.planDays.find((p) => p.date === today)?.items.length ?? 0) === N);
    const src = prep.db.planDays.find((p) => p.date === today);
    S.srcRev = src?.rev;
    const prepOk =
      !!src && src.items.length === N && src.rev === N + 1 && eq(src.items.map((i) => i.taskId).sort(), unfinished) &&
      src.items.every((i) => i.selectedTaskRevision === prep.db.tasks.find((t) => t.id === i.taskId).rev) &&
      eq(prep.o.map((x) => [x[0], x[1], x[2], x[3]]), [["planDay", "create", today, null], ...Array.from({ length: N }, (_, i) => ["planDay", "update", today, i + 1])]) &&
      !planBefore.planDays.some((p) => p.date === today) && prep.db.tasks.every((t) => JSON.stringify(t) === JSON.stringify(planBefore.tasks.find((x) => x.id === t.id)));
    S.prepOk = prepOk;
    // the preview refreshes: every item READY and ticked; commit
    await dlg.getByRole("button", { name: RT.commitRollover, exact: true }).waitFor({ timeout: 10000 });
    await page.waitForFunction((n) => document.querySelectorAll('[role="dialog"] [role="checkbox"][aria-checked="true"], [role="dialog"] button[role="checkbox"][data-state="checked"]').length === n, N, { timeout: 10000 });
    await env.mark();
    const seq0 = env.seq;
    await dlg.getByRole("button", { name: RT.commitRollover, exact: true }).click();
    const done = await env.delta((d) => d.planDays.some((p) => p.date === tomorrow));
    const dayS = done.db.planDays.find((p) => p.date === today);
    const dayT = done.db.planDays.find((p) => p.date === tomorrow);
    const wins = outboxOf(done.db, seq0);
    const consecutive = wins.length === 2 && wins[1].seq === wins[0].seq + 1;
    const commitOk =
      !!dayS && !!dayT && dayS.items.length === 0 && dayS.rev === N + 2 && dayT.rev === 1 && eq(dayT.items.map((i) => i.taskId).sort(), unfinished) &&
      dayT.items.every((i) => i.rev === 1 && i.selectedTaskRevision === done.db.tasks.find((t) => t.id === i.taskId).rev) &&
      eq(done.o, [["planDay", "create", tomorrow, null, "pending"], ["planDay", "update", today, N + 1, "pending"]]) && consecutive &&
      done.db.tasks.every((t) => JSON.stringify(t) === JSON.stringify(prep.db.tasks.find((x) => x.id === t.id)));
    S.targetItems = dayT?.items;
    return [S.prepOk && commitOk, { N, prep: opsOf(prep.o), prepOk: S.prepOk, srcRev: dayS?.rev, tgtRev: dayT?.rev, commit: done.o, consecutive, tasksUntouched: done.db.tasks.every((t) => JSON.stringify(t) === JSON.stringify(prep.db.tasks.find((x) => x.id === t.id))) }];
  });

  await step("PL19", "'Continue shutdown with applied items' moves each task with its CONFIRMED revision: EXACTLY one [task:update@<revision shown in the preview>] per task, date = tomorrow, nothing else written; stale preview refuses (see unit tests)", async () => {
    const dlg = page.getByRole("dialog");
    const before = await readDb(page);
    await env.mark();
    await dlg.getByRole("button", { name: RT.continueShutdown, exact: true }).click();
    const { db, o } = await env.delta((d) => S.unfinished.every((id) => d.tasks.find((t) => t.id === id)?.date === tomorrow), 12000);
    const want = S.unfinished.map((id) => ["task", "update", id, before.tasks.find((t) => t.id === id).rev, "pending"]);
    const got = [...o].sort((a, b) => (a[2] < b[2] ? -1 : 1));
    const sorted = [...want].sort((a, b) => (a[2] < b[2] ? -1 : 1));
    const tasks = S.unfinished.map((id) => db.tasks.find((t) => t.id === id));
    const planUnchanged = JSON.stringify(db.planDays) === JSON.stringify(before.planDays);
    const diag = { toasts: await page.evaluate(() => [...document.querySelectorAll("[data-tone], [role=status], [role=alert]")].map((n) => n.innerText.slice(0, 160))), console: env.logs.console.filter((l) => /error|warn/i.test(l)).slice(-5), errors: env.logs.errors.slice(-3) };
    const dialogOpen = (await page.getByRole("dialog").count()) > 0;
    return [eq(got, sorted) && tasks.every((t, i) => t.date === tomorrow && t.rev === before.tasks.find((x) => x.id === t.id).rev + 1) && planUnchanged, { ops: opsOf(o), want: opsOf(sorted), tasks: tasks.map((t) => [t.title, t.date, t.rev]), planUnchanged, dialogOpen, diag }];
  });

  await step("PL20", "Planning after the rollover: the week list's Selected counts equal the raw planDays rows (today 0, tomorrow N), and reopening the page writes nothing", async () => {
    await env.mark();
    await open(page, "/planning");
    const h = page.getByText(RT.weekPlanScope, { exact: true });
    await h.waitFor({ timeout: 15000 });
    const lis = h.locator("xpath=following-sibling::ul[1]/li");
    await lis.first().waitFor({ timeout: 8000 });
    const ws = weekStartOf(today);
    const db = await readDb(page);
    const uiCounts = [];
    for (let i = 0; i < (await lis.count()); i++) {
      const m = /Selected: (\d+) · blocked: (\d+)/.exec(norm(enDigits(await lis.nth(i).innerText())));
      uiCounts.push(m ? Number(m[1]) : null);
    }
    const want = Array.from({ length: 7 }, (_, i) => db.planDays.find((p) => p.date === addDay(ws, i))?.items.length ?? 0);
    const { o } = await env.delta(() => true, 300);
    return [eq(uiCounts, want) && (want[(weekdayOf(today) - 6 + 7) % 7] === 0) && o.length === 0, { uiCounts, want, outbox: o }];
  });

  page.off("dialog", onDialog);
}
