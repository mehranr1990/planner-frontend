/* Habits, routines, reminders, notification preferences, notes, journal and mood against the real Backend. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, rest, type Account, type Device } from "./device"; // first: it installs IndexedDB
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalNotesRepository } from "@/local/repos/notes/notes-repo";
import { createLocalJournalRecords } from "@/local/repos/notes/journal-records";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";

const ctx = makeRepoContext();
const today = ctx.today();
const ago = (days: number) => addDaysToDay(today, -days);
const notesOf = (d: Device) => createLocalNotesRepository(d.db, ctx);
const recordsOf = (d: Device) => createLocalJournalRecords(d.db, ctx);
const md = (content: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content });
const ifMatch = (rev: number) => ({ "If-Match": `"${rev}"` });

/** Every field of the rows, except the ones listed as not carried. */
type Row = Record<string, unknown>;
async function table(d: Device, name: string, omit: string[] = [], nested?: string): Promise<Row[]> {
  const rows = (await d.db.table(name).toArray()) as Row[];
  return rows
    .map((row) => {
      const out = { ...((nested ? row[nested] : row) as Row) };
      for (const key of omit) delete out[key];
      for (const [key, value] of Object.entries(out)) {
        if (value === undefined || value === null || (Array.isArray(value) && !value.length) || value === false) delete out[key];
        else if (Array.isArray(value) && value.every((v) => typeof v !== "object")) out[key] = [...value].sort();
      }
      return out;
    })
    .sort((a, b) => JSON.stringify([a.id, a.day, a.date, a.title]).localeCompare(JSON.stringify([b.id, b.day, b.date, b.title])));
}

/** Uncarried: local bookkeeping and the fields named in the adapters' headers. */
const HABIT_OMIT = ["rev", "updatedAt", "rank", "reminderArmedAt", "pinned"];
const habits = (d: Device) => table(d, "habits", HABIT_OMIT);
const routines = (d: Device) => table(d, "habitRoutines", ["rev", "updatedAt", "createdAt"]);
const runs = (d: Device) => table(d, "habitRoutineDays", ["rev", "updatedAt", "scheduledAt", "startedAt", "completedAt"]);
const reminders = (d: Device) => table(d, "habitReminders", ["rev", "updatedAt", "armedAt", "nextAt"]);
const prefs = (d: Device) => table(d, "settingsNotificationPrefs", ["rev", "updatedAt"]);
const NOTE_OMIT = ["revision", "revisionId", "previousRevisionId", "spaceId", "createdByUserId", "createdAt", "recordedAt", "current"];
const notes = (d: Device) => table(d, "notesNotes", NOTE_OMIT, "note");
const folders = (d: Device) => table(d, "notesFolders", ["revision", "spaceId", "createdByUserId", "createdAt", "updatedAt"], "folder");
const days = (d: Device) => table(d, "notesJournal", ["updatedAt", "checkedInAt"], "entry");
const records = (d: Device) => table(d, "notesJournalRecords", ["rev", "updatedAt", "createdAt", "recordedAt"]);

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};
/** Runs until the report is "synced"; anything left is shown with its reason. */
async function synced(d: Device) {
  let report = await d.run();
  for (let i = 0; i < 2 && report.state !== "synced"; i++) report = await d.run();
  const status = await d.engine.status();
  expect({ state: report.state, refused: status.refused, held: status.held, recovery: (await d.engine.listRecovery()).map((r) => `${r.kind} ${r.type} ${r.code ?? ""}`) }).toEqual({
    // Something listed as waiting is never reported as synced.
    state: status.waiting.length ? "pending" : "synced",
    refused: [],
    held: [],
    recovery: [],
  });
}
async function second(account: Account) {
  const b = await createDevice(account);
  await b.turnOn();
  await synced(b);
  return b;
}
const conflicts = async (d: Device) => (await d.engine.listRecovery()).filter((r) => r.kind === "conflict");
const items = async (account: Account, path: string) => ((await rest(account, "GET", path)) as unknown as { items: Row[] }).items;

describe("notes and folders", () => {
  it("first upload (with a lost response), round trip, edit, delete, restore, conflict", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const repo = notesOf(a);
    const top = await repo.folders.create({ body: { title: "Top" } });
    const child = await repo.folders.create({ body: { title: "Child", parentId: top.id, position: 2 } });
    const old = await repo.folders.create({ body: { title: "Old" } });
    const note = await repo.notes.create({ body: { title: "Plan", content: md("# one"), folderId: child.id } });
    const archivedIn = await repo.notes.create({ body: { title: "Inside old", content: md("kept"), folderId: old.id } });
    await repo.folders.removeById({ path: { id: old.id }, header: ifMatch(1) }); // archived before Sync was on
    await repo.notes.updateById({ path: { id: archivedIn.id }, header: ifMatch(1), body: { state: "ARCHIVED" } });

    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await synced(a);
    expect(await items(account, "notes/folders")).toHaveLength(3);

    const b = await second(account);
    expect(await notes(b)).toEqual(await notes(a));
    expect(await folders(b)).toEqual(await folders(a));

    await notesOf(b).notes.updateById({ path: { id: note.id }, header: ifMatch((await b.db.table("notesNotes").get(note.id))!.rev as number), body: { title: "Plan B", content: md("# two") } });
    await settle(b, a);
    expect(await notes(a)).toEqual(await notes(b));

    const rev = async (d: Device) => (await d.db.table("notesNotes").get(note.id))!.rev as number;
    await repo.notes.removeById({ path: { id: note.id }, header: ifMatch(await rev(a)) });
    await settle(a, b);
    await synced(a);
    expect((await b.db.table("notesNotes").get(note.id))!.note).toMatchObject({ state: "DELETED", title: "Plan B" });
    await notesOf(b).notes.updateById({ path: { id: note.id }, header: ifMatch(await rev(b)), body: { state: "ACTIVE" } });
    await settle(b, a);
    await synced(b);
    expect(await notes(a)).toEqual(await notes(b));

    await repo.notes.updateById({ path: { id: note.id }, header: ifMatch(await rev(a)), body: { content: md("from A") } });
    await notesOf(b).notes.updateById({ path: { id: note.id }, header: ifMatch(await rev(b)), body: { content: md("from B") } });
    await a.run();
    await b.run();
    const [conflict] = await conflicts(b);
    expect(conflict).toMatchObject({ type: "NOTE" });
    expect((await b.db.table("notesNotes").get(note.id))!.note.content.content).toBe("from B");
    await b.engine.resolve(conflict!.id, "mine");
    await settle(b, a);
    await synced(b);
    expect((await a.db.table("notesNotes").get(note.id))!.note.content.content).toBe("from B");
    expect(await notes(a)).toEqual(await notes(b));
  });
});

describe("journal and mood", () => {
  it("round-trips day entries, records and moods; edits, void, remove, re-create, conflict", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    await a.repos.journal.saveEntry(ago(2), { text: "body\n## Tags", wentWell: "slept", prompts: [{ id: "p 1", answer: "yes" }], tags: ["Work", "home"], mood: 4, energy: "high" });
    await a.repos.journal.checkIn(ago(1), { mood: 2, energy: "low" }); // mood only
    await a.repos.journal.saveEntry(today, { text: "no mood" });
    const free = await recordsOf(a).journal.create({ body: { title: "Idea", content: md("freeform"), localDate: ago(1) } });

    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await synced(a);

    const b = await second(account);
    expect(await days(b)).toEqual(await days(a));
    expect(await records(b)).toEqual(await records(a));

    await b.repos.journal.saveEntry(ago(2), { tags: [], prompts: [], mood: 1 });
    await recordsOf(b).journal.updateById({ path: { id: free.id }, header: ifMatch(1), body: { title: "Idea 2", content: md("changed") } });
    await settle(b, a);
    await synced(a);
    expect(await days(a)).toEqual(await days(b));
    expect(await records(a)).toEqual(await records(b));

    // Mood cleared, then set again.
    await a.repos.journal.saveEntry(ago(2), { mood: null });
    await settle(a, b);
    await synced(a);
    expect(await days(b)).toEqual(await days(a));
    await b.repos.journal.saveEntry(ago(2), { mood: 5, energy: "medium" });
    await settle(b, a);
    await synced(b);
    expect(await days(a)).toEqual(await days(b));

    // Remove the day (entry and mood) and a record, then write the day again.
    await a.repos.journal.removeEntry(ago(1));
    await recordsOf(a).journal.removeById({ path: { id: free.id }, header: ifMatch((await a.db.table("notesJournalRecords").get(free.id))!.rev as number) });
    await settle(a, b);
    await synced(a);
    expect(await b.repos.journal.entry(ago(1))).toBeNull();
    expect((await b.db.table("notesJournalRecords").get(free.id))!.deleted).toBe(true);
    await b.repos.journal.checkIn(ago(1), { mood: 3, energy: "medium", note: "again" });
    await settle(b, a);
    await synced(b);
    expect(await days(a)).toEqual(await days(b));

    await a.repos.journal.saveEntry(today, { text: "text from A" });
    await b.repos.journal.saveEntry(today, { text: "text from B" });
    await a.run();
    await b.run();
    const [conflict] = await conflicts(b);
    expect(conflict).toMatchObject({ type: "JOURNAL" });
    expect((await b.repos.journal.entry(today))!.text).toBe("text from B");
    await b.engine.resolve(conflict!.id, "theirs");
    await settle(b, a);
    await synced(b);
    expect((await b.repos.journal.entry(today))!.text).toBe("text from A");
  });

  it("the same new day on two devices is a conflict, and a day replaced by the online app arrives", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    await a.turnOn();
    await b.turnOn();
    await synced(a);
    await synced(b);
    await a.repos.journal.saveEntry(today, { text: "A", mood: 4 });
    await b.repos.journal.saveEntry(today, { text: "B", mood: 4 });
    await synced(a);
    await b.run();
    expect((await conflicts(b)).map((c) => c.type)).toEqual(["JOURNAL"]);
    await b.engine.resolve((await conflicts(b))[0]!.id, "mine");
    await settle(b, a);
    await synced(a);
    expect((await a.repos.journal.entry(today))!.text).toBe("B");

    // The online app deletes the day and writes a new check-in (another server id), with tag columns unused.
    const [entry] = await items(account, `journal/daily-checkins?from=${today}&to=${addDaysToDay(today, 1)}&deleted=false`);
    await rest(account, "DELETE", `journal/entries/${entry!.id as string}`, undefined, ifMatch(entry!.revision as number));
    await rest(account, "POST", "journal/daily-checkins", { content: md("web text\n\n## Tags\n#web"), localDate: today }, { "Idempotency-Key": crypto.randomUUID() });
    await synced(a);
    expect(await a.repos.journal.entry(today)).toMatchObject({ text: "web text", tags: ["web"], mood: 4 });
    await a.repos.journal.saveEntry(today, { text: "edited after web" });
    await synced(a);
    await synced(b);
    expect(await b.repos.journal.entry(today)).toMatchObject({ text: "edited after web", tags: ["web"] });
  });
});

describe("habits and entries", () => {
  it("first upload of history (lost response), every local field on a second device, edits and marks", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const repo = a.repos.habits;
    const water = await repo.create({ title: "Water", target: { amount: 8, unit: "لیوان" }, icon: "water", area: "Health", timeOfDay: "morning", preferredTime: "08:30", reminder: { time: "09:00", ifNotDone: true } });
    const read = await repo.create({ title: "Read", restWeekdays: [] });
    const gone = await repo.create({ title: "Old habit" });
    await repo.logAmount(water.id, ago(3), 8);
    await repo.logAmount(water.id, ago(2), 3.5);
    await repo.setDone(read.id, ago(3), true); // before the start day
    await repo.setDayMark(read.id, ago(2), "skip");
    await repo.setDayMark(read.id, ago(1), "rest");
    await repo.setDone(read.id, today, true);
    await repo.setDone(gone.id, today, true);
    await repo.setArchived(gone.id, true); // archived with history before Sync was on

    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await synced(a);
    expect(await items(account, "habits")).toHaveLength(3);

    const b = await second(account);
    const comparable = async (d: Device) =>
      (await habits(d)).map(({ startDay: _start, target, ...h }) => ({ ...h, target: target ? { ...(target as Row), unit: undefined, label: (target as Row).label ?? (target as Row).unit } : undefined }));
    // Uncarried: the unit's own spelling (label keeps it) and a start day after the first logged day.
    expect(await comparable(b)).toEqual(await comparable(a));
    const history = (await b.db.table("habitEntryRevisions").toArray()) as Row[];
    expect(history.length).toBeGreaterThan(0);

    // Edit, done -> skip -> done, clear and set again, on the other device.
    await b.repos.habits.update(read.id, { title: "Read more", restWeekdays: [5] });
    await b.repos.habits.setDayMark(read.id, today, "skip");
    await b.repos.habits.logAmount(water.id, ago(2), 8);
    await settle(b, a);
    await synced(b);
    expect((await a.db.table("habits").get(read.id))).toMatchObject({ title: "Read more", restWeekdays: [5], skippedDays: expect.arrayContaining([today]) });
    expect((await a.db.table("habits").get(water.id))!.doneDays).toContain(ago(2));
    await a.repos.habits.setDone(read.id, today, true);
    await settle(a, b);
    await synced(a);
    await a.repos.habits.setDone(read.id, today, false);
    await settle(a, b);
    await synced(a);
    expect((await b.db.table("habits").get(read.id))!.doneDays).not.toContain(today);
    await b.repos.habits.setDone(read.id, today, true);
    await settle(b, a);
    await synced(b);
    expect(await comparable(a)).toEqual(await comparable(b));

    // A raised target must not rewrite what was logged.
    await a.repos.habits.update(water.id, { target: { amount: 10, unit: "لیوان" } });
    await settle(a, b);
    await synced(a);
    expect((await b.db.table("habits").get(water.id))!.amounts).toMatchObject({ [ago(3)]: 8, [ago(2)]: 8 });

    await a.repos.habits.setArchived(water.id, true);
    await settle(a, b);
    await synced(a);
    expect((await b.db.table("habits").get(water.id))!.archived).toBe(true);
    await b.repos.habits.setArchived(water.id, false);
    await b.repos.habits.logAmount(water.id, today, 2);
    await settle(b, a);
    await synced(b);
    expect((await a.db.table("habits").get(water.id))).toMatchObject({ archived: false, amounts: expect.objectContaining({ [today]: 2 }) });

    // Two-sided change of one day.
    await a.repos.habits.logAmount(water.id, today, 4);
    await b.repos.habits.logAmount(water.id, today, 6);
    await a.run();
    await b.run();
    const [conflict] = await conflicts(b);
    expect(conflict).toMatchObject({ type: "HABIT_ENTRY" });
    await b.engine.resolve(conflict!.id, "mine");
    await settle(b, a);
    await synced(b);
    expect((await a.db.table("habits").get(water.id))!.amounts[today]).toBe(6);
  });

  it("follows the online app: several logs of a day, and a mark voided then logged again", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const habit = await a.repos.habits.create({ title: "Pages", target: { amount: 10, unit: "pages" } });
    await a.turnOn();
    await synced(a);
    const server = async () => (await rest(account, "GET", `habits/${habit.id}`)) as unknown as { revision: number };
    const post = async (value: string) =>
      (await rest(account, "POST", `habits/${habit.id}/entries`, { habitRevision: (await server()).revision, localDate: today, value }, { "Idempotency-Key": crypto.randomUUID() })) as unknown as { id: string; revision: number };
    const first = await post("4");
    await post("3");
    await synced(a);
    const amount = async (d: Device) => (await d.db.table("habits").get(habit.id))!.amounts?.[today] as number | undefined;
    expect(await amount(a)).toBe(7);
    const b = await second(account);
    expect(await amount(b)).toBe(7);

    // Lowered below the extra log: it is voided, one entry holds the day.
    await a.repos.habits.logAmount(habit.id, today, 2);
    await synced(a);
    await synced(b);
    expect(await amount(b)).toBe(2);
    const live = async () => (await items(account, `habits/${habit.id}/entries?from=${today}&to=${addDaysToDay(today, 1)}`)).filter((e) => e.state === "RECORDED").map((e) => Number(e.value));
    expect(await live()).toEqual([2]);

    const kept = (await items(account, `habits/${habit.id}/entries?from=${today}&to=${addDaysToDay(today, 1)}`)).find((e) => e.state === "RECORDED")!;
    await rest(account, "PATCH", `habits/${habit.id}/entries/${kept.id as string}`, { habitRevision: (await server()).revision, void: true }, ifMatch(kept.revision as number));
    await post("5");
    await synced(a);
    expect(await amount(a)).toBe(5);
    await a.repos.habits.logAmount(habit.id, today, 9);
    await synced(a);
    expect(await live()).toEqual([9]);
    expect(first.id).toBeTruthy();
  });
});

describe("routines and runs", () => {
  it("round-trips a routine with schedule and runs; rename, conflict, archive", async () => {
    const account = await createAccount();
    const zone = ((await rest(account, "GET", "me/settings")) as unknown as { timezone: string }).timezone;
    const a = await createDevice(account);
    const habit = await a.repos.habits.create({ title: "Stretch" });
    const routine = await a.repos.routines.create({ title: "Morning", habitIds: [habit.id] });
    const schedule = { kind: "DAILY" as const, startDate: ago(10), endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: null, reminder: false, timezone: zone };
    await a.repos.routines.setSchedule(routine, schedule);
    const run = async (d: Device, date: string, action: "START" | "COMPLETE" | "SKIP") => {
      const occurrence = (await d.repos.routines.occurrences(routine.id, date, addDaysToDay(date, 1)))[0]!;
      return d.repos.routines.execute(occurrence, action);
    };
    await run(a, ago(2), "START");
    await run(a, ago(2), "COMPLETE");
    await run(a, ago(1), "SKIP");
    await run(a, today, "START");

    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await synced(a);
    const b = await second(account);
    expect(await routines(b)).toEqual(await routines(a));
    expect(await runs(b)).toEqual(await runs(a));

    await run(b, today, "COMPLETE");
    await b.repos.routines.update({ ...routine, revision: (await b.db.table("habitRoutines").get(routine.id))!.rev as number }, { title: "Early" });
    await settle(b, a);
    await synced(b);
    expect(await routines(a)).toEqual(await routines(b));
    expect(await runs(a)).toEqual(await runs(b));

    const current = async (d: Device) => (await d.repos.routines.list())[0]!;
    await a.repos.routines.update(await current(a), { title: "From A" });
    await b.repos.routines.update(await current(b), { title: "From B" });
    await a.run();
    await b.run();
    const [conflict] = await conflicts(b);
    expect(conflict).toMatchObject({ type: "ROUTINE" });
    await b.engine.resolve(conflict!.id, "theirs");
    await settle(b, a);
    await synced(b);
    expect((await current(b)).title).toBe("From A");

    await run(a, ago(3), "COMPLETE");
    await a.repos.routines.remove(await current(a));
    await settle(a, b);
    await synced(a);
    expect(await routines(b)).toEqual(await routines(a));
    expect(await runs(b)).toEqual(await runs(a));
  });
});

describe("reminders and notification preferences", () => {
  it("round-trips every schedule kind; edit, pause, delete, conflict", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const repo = a.repos.reminders;
    const later = addDaysToDay(today, 30);
    const task = await a.repos.tasks.create({ title: "With reminder", date: later, time: "10:00" } as never);
    const base = { body: null, taskId: null, channels: ["inApp" as const], urgent: false };
    const once = await repo.create({ ...base, title: "Once", schedule: { kind: "at", at: `${later}T08:00:00.000Z` } });
    const weekly = await repo.create({ ...base, title: "Weekly", body: "note", urgent: true, schedule: { kind: "local", day: later, time: "07:15", repeat: { frequency: "weekdays", interval: 1, weekdays: [1, 3], until: null, count: 5 } } });
    const linked = await repo.create({ ...base, title: "Task", taskId: task.id, schedule: { kind: "task", field: "scheduled", offsetMinutes: -15, time: "09:00" } });
    await repo.setPaused(weekly, true);

    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await synced(a);
    expect(await items(account, "reminders")).toHaveLength(3);
    const b = await second(account);
    expect(await reminders(b)).toEqual(await reminders(a));

    const of = async (d: Device, id: string) => (await d.repos.reminders.list()).find((r) => r.id === id)!;
    await b.repos.reminders.update(await of(b, once.id), { title: "Once edited", schedule: { kind: "at", at: `${later}T09:00:00.000Z` } });
    await b.repos.reminders.setPaused(await of(b, weekly.id), false);
    await settle(b, a);
    await synced(b);
    expect(await reminders(a)).toEqual(await reminders(b));

    await a.repos.reminders.remove(await of(a, linked.id));
    await settle(a, b);
    await synced(a);
    expect(await reminders(b)).toEqual(await reminders(a));
    expect(await reminders(b)).toHaveLength(2);

    await a.repos.reminders.update(await of(a, once.id), { title: "From A" });
    await b.repos.reminders.remove(await of(b, once.id));
    await a.run();
    await b.run();
    // Deleted here, edited there: the delete stands and the other version is preserved.
    expect((await b.engine.listRecovery()).map((r) => r.kind)).toEqual(["delete-kept-remote"]);
    await settle(b, a);
    expect(await reminders(a)).toEqual(await reminders(b));

    await a.repos.reminders.update(await of(a, weekly.id), { title: "A title" });
    await b.repos.reminders.update(await of(b, weekly.id), { title: "B title" });
    await a.run();
    await b.run();
    expect((await conflicts(b)).map((c) => c.type)).toEqual(["REMINDER"]);
  });

  it("carries the preferences this app has, including later changes, and leaves habit-managed reminders alone", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    await a.repos.notifications.updatePreferences({ quietStart: "22:00", quietEnd: "07:00" });
    await a.repos.habits.create({ title: "Reminded", reminder: { time: "09:00", ifNotDone: true } });
    await a.turnOn();
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await synced(a);
    const b = await second(account);
    expect(await prefs(b)).toEqual(await prefs(a));
    expect(await reminders(b)).toEqual([]);

    await b.repos.notifications.updatePreferences({ channels: { inApp: false } });
    await settle(b, a);
    await synced(b);
    expect(await prefs(a)).toEqual(await prefs(b));

    await a.repos.notifications.updatePreferences({ quietStart: "23:00", quietEnd: "06:00" });
    await b.repos.notifications.updatePreferences({ quietStart: "21:00", quietEnd: "05:00" });
    await a.run();
    await b.run();
    const [conflict] = await conflicts(b);
    expect(conflict).toMatchObject({ type: "NOTIFICATION_PREFERENCE" });
    await b.engine.resolve(conflict!.id, "mine");
    await settle(b, a);
    await synced(b);
    expect((await prefs(a))[0]).toMatchObject({ quietStart: "21:00" });

    // Off and on again: nothing is deleted or duplicated.
    await a.engine.disable();
    await a.turnOn();
    await synced(a);
    await synced(b);
    expect(await reminders(b)).toEqual([]);
    expect((await items(account, "reminders")).filter((r) => r.state !== "CANCELED")).toHaveLength(1);
    expect(await habits(b)).toEqual(await habits(a));
  });
});

describe("archiving together with other pending work", () => {
  it("sends an archived routine with its schedule and runs, and a renamed, archived habit with a new day", async () => {
    const account = await createAccount();
    const zone = ((await rest(account, "GET", "me/settings")) as unknown as { timezone: string }).timezone;
    const a = await createDevice(account);
    const habit = await a.repos.habits.create({ title: "Floss" });
    const routine = await a.repos.routines.create({ title: "Night", habitIds: [habit.id] });
    await a.repos.routines.setSchedule(routine, { kind: "DAILY", startDate: ago(5), endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: null, reminder: false, timezone: zone });
    await a.repos.routines.execute((await a.repos.routines.occurrences(routine.id, ago(1), today))[0]!, "COMPLETE");
    await a.repos.routines.remove((await a.repos.routines.list())[0]!);
    await a.turnOn();
    await synced(a);

    await a.repos.habits.setDone(habit.id, ago(1), true);
    await a.repos.habits.update(habit.id, { title: "Floss daily" });
    await a.repos.habits.setArchived(habit.id, true);
    await synced(a);
    const b = await second(account);
    expect(await routines(b)).toEqual(await routines(a));
    expect(await runs(b)).toEqual(await runs(a));
    // A day logged before the start moves the cloud's start back; the other device still gets this device's own.
    expect(await habits(b)).toEqual(await habits(a));
    expect((await b.db.table("habits").get(habit.id))).toMatchObject({ archived: true, title: "Floss daily", doneDays: [ago(1)], startDay: today });
  });
});

describe("two-sided changes of the remaining types", () => {
  it("habit, routine run, note folder and mood: merge or conflict, with a lost response on the edit", async () => {
    const account = await createAccount();
    const zone = ((await rest(account, "GET", "me/settings")) as unknown as { timezone: string }).timezone;
    const a = await createDevice(account);
    const habit = await a.repos.habits.create({ title: "Walk" });
    const routine = await a.repos.routines.create({ title: "Evening", habitIds: [habit.id] });
    await a.repos.routines.setSchedule(routine, { kind: "DAILY", startDate: ago(5), endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: null, reminder: false, timezone: zone });
    const folder = await notesOf(a).folders.create({ body: { title: "Shared" } });
    await a.repos.journal.checkIn(ago(1), { mood: 3, energy: "medium" });
    await a.turnOn();
    await synced(a);
    const b = await second(account);

    // Different fields merge.
    await a.repos.habits.update(habit.id, { title: "Walk far" });
    await b.repos.habits.update(habit.id, { icon: "exercise" });
    await notesOf(a).folders.updateById({ path: { id: folder.id }, header: ifMatch(1), body: { title: "Renamed" } });
    await notesOf(b).folders.updateById({ path: { id: folder.id }, header: ifMatch((await b.db.table("notesFolders").get(folder.id))!.rev as number), body: { position: 7 } });
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    await settle(a, b, a);
    await synced(a);
    await synced(b);
    expect((await a.db.table("habits").get(habit.id))).toMatchObject({ title: "Walk far", icon: "exercise" });
    expect(await folders(a)).toEqual(await folders(b));
    expect((await a.db.table("notesFolders").get(folder.id))!.folder).toMatchObject({ title: "Renamed", position: 7 });
    expect(await items(account, "habits")).toHaveLength(1);

    // The same field is a conflict.
    const choose = async (type: string, choice: "mine" | "theirs") => {
      await a.run();
      await b.run();
      const [conflict] = await conflicts(b);
      expect(conflict).toMatchObject({ type });
      await b.engine.resolve(conflict!.id, choice);
      await settle(b, a);
      await synced(b);
      await synced(a);
    };
    await a.repos.habits.update(habit.id, { title: "A walk" });
    await b.repos.habits.update(habit.id, { title: "B walk" });
    await choose("HABIT", "theirs");
    expect((await b.db.table("habits").get(habit.id))!.title).toBe("A walk");

    const rename = async (d: Device, title: string) =>
      notesOf(d).folders.updateById({ path: { id: folder.id }, header: ifMatch((await d.db.table("notesFolders").get(folder.id))!.rev as number), body: { title } });
    await rename(a, "A folder");
    await rename(b, "B folder");
    await choose("NOTE_FOLDER", "mine");
    expect((await a.db.table("notesFolders").get(folder.id))!.folder).toMatchObject({ title: "B folder" });

    await a.repos.journal.saveEntry(ago(1), { mood: 5 });
    await b.repos.journal.saveEntry(ago(1), { mood: 1 });
    await choose("MOOD", "mine");
    expect((await a.repos.journal.entry(ago(1)))!.mood).toBe(1);

    const run = async (d: Device, action: "COMPLETE" | "SKIP") =>
      d.repos.routines.execute((await d.repos.routines.occurrences(routine.id, today, addDaysToDay(today, 1)))[0]!, action);
    await run(a, "COMPLETE");
    await run(b, "SKIP");
    await choose("ROUTINE_RUN", "theirs");
    expect(await runs(b)).toEqual(await runs(a));
    expect((await runs(b))[0]).toMatchObject({ state: "COMPLETED" });
  });
});

describe("changes that must not damage the cloud or get stuck", () => {
  async function linked() {
    const account = await createAccount();
    const a = await createDevice(account);
    await a.turnOn();
    await synced(a);
    return { account, a };
  }
  const reasons = async (d: Device) => (await d.engine.status()).waiting.map((w) => `${w.record.split("|")[0]}: ${w.reason}`).sort();

  it("keeps the logged history when a habit's target is removed, and sends the change", async () => {
    const { account, a } = await linked();
    const habit = await a.repos.habits.create({ title: "Glasses", target: { amount: 8, unit: "glasses" } });
    await a.repos.habits.logAmount(habit.id, ago(1), 8);
    await a.repos.habits.logAmount(habit.id, today, 3.5);
    await synced(a);
    const recorded = async () => (await items(account, `habits/${habit.id}/entries?from=${ago(2)}&to=${addDaysToDay(today, 1)}`)).map((e) => `${e.localDate as string} ${e.state as string} ${Number(e.value)}`).sort();
    const before = await recorded();
    await a.repos.habits.update(habit.id, { target: null });
    await a.repos.habits.setDone(habit.id, ago(2), true);
    await synced(a);
    // The amounts stay what they were (and keep their unit); only the new checkbox day is added.
    expect(await recorded()).toEqual([`${ago(2)} RECORDED 1`, ...before]);
    const units = (await items(account, `habits/${habit.id}/entries?from=${ago(2)}&to=${addDaysToDay(today, 1)}`)).map((e) => `${e.localDate as string} ${(e.measure as { unit: string } | undefined)?.unit ?? "now"}`).sort();
    expect(units).toEqual([`${ago(2)} now`, `${ago(1)} GLASSES`, `${today} GLASSES`]);
    expect(await reasons(a)).toEqual([]);
  });

  it("uploads a note whose linked task was deleted, and carries a reminder of it to another device", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Temp", date: addDaysToDay(today, 3), time: "10:00" } as never);
    const note = await notesOf(a).notes.create({ body: { title: "Linked", content: md("x"), taskId: task.id } });
    await a.repos.reminders.create({ title: "About task", body: null, taskId: task.id, channels: ["inApp"], urgent: false, schedule: { kind: "task", field: "scheduled", offsetMinutes: 0, time: "09:00" } });
    await a.repos.tasks.remove([task.id]);
    await a.turnOn();
    await synced(a);
    expect((await items(account, "notes")).map((n) => n.id)).toEqual([note.id]);
    // The cloud cannot hold such a reminder: its private record carries it, and nothing is scheduled online.
    expect(await reasons(a)).toEqual([]);
    expect(await items(account, "reminders")).toEqual([]);
    const b = await createDevice(account);
    await b.turnOn();
    await synced(b);
    expect((await b.db.table("habitReminders").toArray()).map((r) => [r.title, r.taskId])).toEqual([["About task", task.id]]);
    expect((await a.db.table("notesNotes").get(note.id))!.note.taskId).toBe(task.id);
  });

  it("takes a journal day without a mood that the online app deleted and wrote again", async () => {
    const { account, a } = await linked();
    await a.repos.journal.saveEntry(today, { text: "first" });
    await synced(a);
    const current = async () => (await items(account, `journal/daily-checkins?from=${today}&to=${addDaysToDay(today, 1)}&deleted=false`))[0]!;
    const replace = async (text: string) => {
      const entry = await current();
      await rest(account, "DELETE", `journal/entries/${entry.id as string}`, undefined, ifMatch(entry.revision as number));
      await rest(account, "POST", "journal/daily-checkins", { content: md(text), localDate: today }, { "Idempotency-Key": crypto.randomUUID() });
    };
    await replace("second");
    await synced(a);
    expect((await a.repos.journal.entry(today))!.text).toBe("second");

    // The deletion seen on its own first, the new entry only later.
    const entry = await current();
    await rest(account, "DELETE", `journal/entries/${entry.id as string}`, undefined, ifMatch(entry.revision as number));
    await synced(a);
    expect(await a.repos.journal.entry(today)).toBeNull();
    await rest(account, "POST", "journal/daily-checkins", { content: md("third"), localDate: today }, { "Idempotency-Key": crypto.randomUUID() });
    await synced(a);
    expect((await a.repos.journal.entry(today))!.text).toBe("third");
    const history = await recordsOf(a).journal.getByIdHistory({ path: { id: today } });
    expect(history.items.map((i) => i.content.content)).toEqual(expect.arrayContaining(["first", "second", "third"]));
  });

  it("sends a mood given after the day's text was cleared", async () => {
    const { account, a } = await linked();
    await a.repos.journal.saveEntry(today, { text: "words" });
    await synced(a);
    await a.repos.journal.saveEntry(today, { text: "" });
    await synced(a);
    await a.repos.journal.checkIn(today, { mood: 4, energy: "high" });
    await synced(a);
    const b = await second(account);
    expect(await b.repos.journal.entry(today)).toMatchObject({ mood: 4, text: "" });
  });

  it("archives a folder only after what was moved into it has arrived", async () => {
    const { account, a } = await linked();
    const repo = notesOf(a);
    const folder = await repo.folders.create({ body: { title: "Target" } });
    const child = await repo.folders.create({ body: { title: "Mover" } });
    const note = await repo.notes.create({ body: { title: "Mover", content: md("x") } });
    await synced(a);
    await repo.notes.updateById({ path: { id: note.id }, header: ifMatch(1), body: { folderId: folder.id } });
    await repo.folders.updateById({ path: { id: child.id }, header: ifMatch(1), body: { parentId: folder.id } });
    await repo.folders.removeById({ path: { id: folder.id }, header: ifMatch(1) });
    await synced(a);
    const b = await second(account);
    expect(await notes(b)).toEqual(await notes(a));
    expect(await folders(b)).toEqual(await folders(a));
    expect((await b.db.table("notesFolders").get(folder.id))!.folder.state).toBe("ARCHIVED");
  });

  it("sends a routine of the app's own time zone to an account in another one, and keeps that zone", async () => {
    const { account, a } = await linked();
    await rest(account, "PATCH", "me/settings", { timezone: "Europe/Berlin" }, ifMatch(1));
    await synced(a);
    const habit = await a.repos.habits.create({ title: "Zone" });
    const routine = await a.repos.routines.create({ title: "Zoned", habitIds: [habit.id] });
    await a.repos.routines.setSchedule(routine, { kind: "DAILY", startDate: ago(5), endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: null, reminder: false, timezone: getPlannerTimeZone() });
    await a.repos.routines.execute((await a.repos.routines.occurrences(routine.id, ago(1), today))[0]!, "COMPLETE");
    await synced(a);
    await synced(a);
    expect((await a.engine.status()).refused).toEqual([]);
    expect(await reasons(a)).toEqual([]);
    const b = await second(account);
    expect(await runs(b)).toEqual(await runs(a));
    expect(await routines(b)).toEqual(await routines(a));
    expect(((await b.db.table("habitRoutines").get(routine.id))!.schedule as { timezone: string }).timezone).toBe(getPlannerTimeZone());
  });
});
