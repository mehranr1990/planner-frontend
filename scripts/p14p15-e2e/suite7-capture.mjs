// P14/P15 round 2, suite 7 section "capture": inbox CONVERT dialog (Journal / Event / Reminder), the processed-captures link, and the
// BRAIN DUMP convert-to-task, through the real screens offline. Assertions read the raw IndexedDB: rows + the EXACT outbox tuples
// since the mark, and "ONE transaction" = every outbox row of the window shares one createdAt (writeAtomic stamps one Date.now()
// per transaction) on top of the exact op set. Tables: captureInbox, captureBrainDump, notesJournal, planBlocks, habitReminders, tasks.
import { open, readDb, pollDb, opsOf, waitText, tehranDay, sleep, step } from "./lib.mjs";

const TEXT = {
  journal: "cpj journal capture zebra",
  event: "cpe event capture otter",
  reminder: "cpr reminder capture walnut",
  dump: "cpd dump line mango",
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pending = (o) => o.every((x) => x[4] === "pending");
const oneTx = (db, seq) => {
  const rows = db.outbox.filter((x) => (x.seq ?? 0) > seq);
  return rows.length > 0 && new Set(rows.map((x) => x.createdAt)).size === 1;
};
const counts = (db) => ({ tasks: db.tasks.length, blocks: db.planBlocks.length, reminders: db.habitReminders.length, journal: db.notesJournal.length, inbox: db.captureInbox.length, dump: db.captureBrainDump.length });

export default async function run(env) {
  const { page } = env;
  const inboxRow = (db, text) => db.captureInbox.find((r) => r.text === text);

  /**
   * Captures `text` through the capture field, makes it the Process card's item, opens "Convert or link capture", lets `fill` choose the
   * destination/fields, submits, and returns the window since right BEFORE the submit (the capture's own inboxItem:create is excluded).
   */
  async function convert(text, fill) {
    await open(page, "/inbox");
    await page.getByLabel("Capture to inbox").fill(text);
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    await pollDb(page, (d) => !!inboxRow(d, text));
    // Other sections may have left untriaged captures: select OUR row so the dialog converts it ("Process “text”" is the row's button; "Accept suggestion ..." is not).
    await page.locator(`button[aria-label^="Process"][aria-label*="${text}"]`).first().click();
    await page.getByRole("button", { name: "Convert or link capture", exact: true }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByText(text, { exact: true }).waitFor({ timeout: 10000 });
    const pre = await readDb(page);
    await fill(dlg);
    await env.mark();
    const s0 = env.seq;
    await dlg.getByRole("button", { name: "Convert capture", exact: true }).click();
    const { db, o } = await env.delta((d) => inboxRow(d, text)?.state === "processed");
    return { pre, db, o, s0, inbox: inboxRow(db, text), preInbox: inboxRow(pre, text) };
  }
  const chooseDestination = async (dlg, name) => {
    await dlg.getByRole("combobox", { name: "Destination", exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };

  const day = tehranDay();
  let journalDay = null;
  let eventId = null;

  await step("CP1", "inbox convert -> Journal: ONE transaction = journal row (text appended) + capture processed, exactly [journal:*, inboxItem:update@1]", async () => {
    const r = await convert(TEXT.journal, (dlg) => chooseDestination(dlg, "Journal"));
    const before = r.pre.notesJournal.find((x) => x.id === day);
    const tomb = (r.pre.notesTombstones ?? []).find((x) => x.id === day);
    const entry = r.db.notesJournal.find((x) => x.id === day);
    journalDay = entry?.id ?? null;
    const wantRev = before ? before.rev + 1 : (tomb?.rev ?? 0) + 1;
    const wantOps = [before ? `journal:update@${before.rev}` : "journal:create", "inboxItem:update@1"];
    const c0 = counts(r.pre);
    const c1 = counts(r.db);
    const pass =
      !!entry && entry.rev === wantRev && entry.entry.text.includes(TEXT.journal) && (!before || entry.entry.text.startsWith(before.entry.text)) &&
      r.inbox.state === "processed" && r.inbox.processedTo === "journal" && r.inbox.destinationDay === day && r.inbox.destinationId === undefined && r.inbox.rev === 2 && r.preInbox.rev === 1 &&
      c1.tasks === c0.tasks && c1.blocks === c0.blocks && c1.reminders === c0.reminders && c1.journal === c0.journal + (before ? 0 : 1) &&
      same(opsOf(r.o), wantOps) && same(r.o.map((x) => x[2]), [day, r.inbox.id]) && pending(r.o) && oneTx(r.db, r.s0);
    return [pass, { day, journalRev: entry?.rev, wantRev, inbox: r.inbox && { state: r.inbox.state, processedTo: r.inbox.processedTo, destinationDay: r.inbox.destinationDay, rev: r.inbox.rev }, c0, c1, outbox: r.o }];
  });

  await step("CP2", "inbox convert -> Event 09:00-10:30: ONE transaction = block row (EVENT, TIMED schedule) + capture processed, exactly [block:create, inboxItem:update@1]", async () => {
    const r = await convert(TEXT.event, async (dlg) => {
      await chooseDestination(dlg, "Event");
      await dlg.getByLabel("Start time", { exact: true }).fill("09:00");
      await dlg.getByLabel("End time", { exact: true }).fill("10:30");
    });
    const block = r.db.planBlocks.find((x) => x.title === TEXT.event);
    eventId = block?.id ?? null;
    const sched = block?.calendarSchedule;
    const c0 = counts(r.pre);
    const c1 = counts(r.db);
    const pass =
      !!block && block.rev === 1 && block.kind === "event" && block.calendarKind === "EVENT" && block.scope === "personal" && block.allDay === undefined &&
      same(sched, { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${day}T09:00`, localEnd: `${day}T10:30` }) &&
      Date.parse(block.start) === Date.parse(`${day}T09:00:00+03:30`) && Date.parse(block.end) === Date.parse(`${day}T10:30:00+03:30`) &&
      block.calendar?.description === TEXT.event && block.calendar.status === "ACTIVE" && block.calendar.recurrence === null &&
      r.inbox.state === "processed" && r.inbox.processedTo === "event" && r.inbox.destinationId === block.id && r.inbox.destinationDay === undefined && r.inbox.rev === 2 &&
      c1.blocks === c0.blocks + 1 && c1.tasks === c0.tasks && c1.reminders === c0.reminders && c1.journal === c0.journal &&
      same(opsOf(r.o), ["block:create", "inboxItem:update@1"]) && same(r.o.map((x) => x[2]), [block.id, r.inbox.id]) && pending(r.o) && oneTx(r.db, r.s0);
    return [pass, { block: block && { rev: block.rev, kind: block.kind, calendarKind: block.calendarKind, schedule: sched, start: block.start, end: block.end, calendar: block.calendar }, inbox: r.inbox && { processedTo: r.inbox.processedTo, destinationId: r.inbox.destinationId }, c0, c1, outbox: r.o }];
  });

  await step("CP3", "inbox convert -> Reminder 23:59: ONE transaction = reminder row (in-app channel, local schedule) + capture processed, exactly [reminder:create, inboxItem:update@1]", async () => {
    const r = await convert(TEXT.reminder, async (dlg) => {
      await chooseDestination(dlg, "Reminder");
      await dlg.getByLabel("Start time", { exact: true }).fill("23:59");
    });
    const rem = r.db.habitReminders.find((x) => x.title === TEXT.reminder);
    const c0 = counts(r.pre);
    const c1 = counts(r.db);
    const pass =
      !!rem && rem.rev === 1 && rem.body === TEXT.reminder && rem.taskId === null && rem.urgent === false && rem.state === "active" && same(rem.channels, ["inApp"]) &&
      same(rem.schedule, { kind: "local", day, time: "23:59", repeat: null }) &&
      r.inbox.state === "processed" && r.inbox.processedTo === "reminder" && r.inbox.destinationId === rem.id && r.inbox.rev === 2 &&
      c1.reminders === c0.reminders + 1 && c1.tasks === c0.tasks && c1.blocks === c0.blocks && c1.journal === c0.journal &&
      same(opsOf(r.o), ["reminder:create", "inboxItem:update@1"]) && same(r.o.map((x) => x[2]), [rem.id, r.inbox.id]) && pending(r.o) && oneTx(r.db, r.s0);
    return [pass, { reminder: rem && { rev: rem.rev, channels: rem.channels, schedule: rem.schedule, state: rem.state, nextAt: rem.nextAt }, inbox: r.inbox && { processedTo: r.inbox.processedTo, destinationId: r.inbox.destinationId }, c0, c1, outbox: r.o }];
  });

  await step("CP4", "processed-captures panel: the Journal row links to /personal/journal?entry=<day>, the Event row to ?calendarEvent=<id>, the Reminder row offers Open Reminder", async () => {
    await open(page, "/inbox");
    await page.getByRole("button", { name: "Converted captures and destinations" }).click();
    const rowOf = (text) => page.locator("li").filter({ hasText: text }).last();
    const jl = rowOf(TEXT.journal).getByRole("link", { name: "Open Journal" });
    const el = rowOf(TEXT.event).getByRole("link", { name: "Open Event" });
    await jl.waitFor({ timeout: 10000 });
    const jh = await jl.getAttribute("href");
    const eh = await el.getAttribute("href");
    const reminderBtn = await rowOf(TEXT.reminder).getByRole("button", { name: "Open Reminder" }).count();
    const pass = !!jh && jh.endsWith(`/personal/journal?entry=${journalDay}`) && !!eh && eventId !== null && eh.endsWith(`/personal/calendar?calendarEvent=${eventId}`) && reminderBtn === 1;
    return [pass, { journalHref: jh, eventHref: eh, journalDay, eventId, reminderBtn }];
  });

  await step("CP5", "following the journal link opens that day's journal (data-journal-day = entry day, text visible); ?entry=<yesterday> shows yesterday instead", async () => {
    await open(page, "/inbox");
    await page.getByRole("button", { name: "Converted captures and destinations" }).click();
    const link = page.locator("li").filter({ hasText: TEXT.journal }).last().getByRole("link", { name: "Open Journal" });
    await link.click();
    await page.waitForURL((u) => u.pathname.endsWith("/personal/journal") && u.searchParams.get("entry") === journalDay, { timeout: 15000 });
    await page.locator("[data-screen=journal]").waitFor({ timeout: 15000 });
    const shown = await page.locator("[data-screen=journal]").getAttribute("data-journal-day");
    await page.waitForFunction((t) => [...document.querySelectorAll("textarea,input")].some((e) => String(e.value).includes(t)), TEXT.journal, { timeout: 10000 });
    // The same route with another day must show THAT day (a route that ignored ?entry would show today's text).
    const yesterday = tehranDay(Date.now() - 86_400_000);
    await open(page, `/journal?entry=${yesterday}`);
    await page.locator("[data-screen=journal]").waitFor({ timeout: 15000 });
    await sleep(500);
    const other = await page.locator("[data-screen=journal]").getAttribute("data-journal-day");
    const leaked = await page.evaluate((t) => [...document.querySelectorAll("textarea,input")].some((e) => String(e.value).includes(t)), TEXT.journal);
    return [shown === journalDay && other === yesterday && other !== journalDay && !leaked, { shown, journalDay, other, yesterday, leaked }];
  });

  await step("CP6", "brain dump convert-to-task: ONE transaction = task row + the line tagged (sortedTo task, taskId, sortedDay), exactly [task:create, brainDumpPage:update@<page rev>]", async () => {
    await open(page, "/brain-dump");
    const box = page.getByPlaceholder(/on your mind/);
    if (await box.count()) await box.fill(TEXT.dump);
    else {
      // today's page already has lines: start a new line after the last unsorted one (Enter splits/creates a line and moves the caret)
      const last = page.locator("[data-line] textarea").last();
      await last.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type(TEXT.dump);
    }
    await waitText(page, /Saved/);
    await pollDb(page, (d) => d.captureBrainDump.some((r) => r.lines.some((l) => l.text === TEXT.dump)));
    await sleep(600); // let the debounce settle: the window must start after the last draft write
    const pre = await readDb(page);
    const pageRow = pre.captureBrainDump.find((r) => r.lines.some((l) => l.text === TEXT.dump));
    const line = pageRow.lines.find((l) => l.text === TEXT.dump);
    const lineEl = page.locator(`[data-line="${line.id}"]`);
    await lineEl.hover();
    await lineEl.getByRole("button", { name: "Sort this line" }).click();
    await page.getByRole("menuitem", { name: "Task", exact: true }).click();
    const titleInput = page.getByLabel("Task title", { exact: true });
    const title = await titleInput.inputValue();
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: "Create task", exact: true }).click();
    const { db, o } = await env.delta((d) => d.captureBrainDump.find((r) => r.day === pageRow.day)?.lines.find((l) => l.id === line.id)?.sortedTo === "task");
    const page1 = db.captureBrainDump.find((r) => r.day === pageRow.day);
    const l1 = page1.lines.find((l) => l.id === line.id);
    const task = db.tasks.find((t) => t.id === l1.taskId);
    const tagged = await page.locator(`[data-line="${line.id}"][data-sorted="task"]`).count();
    const others = (rows) => JSON.stringify(rows.filter((l) => l.id !== line.id));
    const pass =
      !!task && task.title === title && title.includes("mango") && task.scope === "personal" && task.status === "open" && task.rev === 1 && task.date === pageRow.day && task.time === null &&
      typeof task.durationMinutes === "number" && task.durationMinutes > 0 && task.activity?.[0]?.kind === "created" && task.activity[0].source === "manual" &&
      db.tasks.length === pre.tasks.length + 1 && db.captureInbox.length === pre.captureInbox.length &&
      page1.rev === pageRow.rev + 1 && l1.text === TEXT.dump && l1.sortedTo === "task" && l1.sortedDay === task.date && others(page1.lines) === others(pageRow.lines) && page1.savedAt !== null &&
      tagged === 1 &&
      same(opsOf(o), ["task:create", `brainDumpPage:update@${pageRow.rev}`]) && same(o.map((x) => x[2]), [task.id, pageRow.day]) && pending(o) && oneTx(db, s0);
    return [pass, { title, task: task && { rev: task.rev, date: task.date, durationMinutes: task.durationMinutes, activity: task.activity }, pageRev: [pageRow.rev, page1.rev], line: l1, tagged, outbox: o }];
  });
}
