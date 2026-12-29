/* Coverage gaps (habits, routines, reminders, notes, journal): the CLIENT_RECORD kinds, field by field on two devices. */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { createLocalNotesRepository } from "@/local/repos/notes/notes-repo";
import { createLocalJournalRecords } from "@/local/repos/notes/journal-records";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createAccount, createDevice, rest, type Device } from "./device";

type Row = Record<string, unknown>;
const today = getPlannerToday();
const md = (content: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content });
const synced = async (device: Device) => {
  let report = await device.run();
  if (report.state === "pending") report = await device.run();
  if (report.state !== "synced") console.log(JSON.stringify(await device.engine.listRecovery()));
  expect(report.state, JSON.stringify(await device.engine.status())).toBe("synced");
  expect((await device.engine.status()).conflicts).toBe(0);
};
/** A stored row without this database's own bookkeeping. */
const rows = async (device: Device, table: string, drop: string[] = []) =>
  ((await device.db.table(table).toArray()) as Row[])
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !["rev", "updatedAt", ...drop].includes(key))))
    .sort((x, y) => String(x.id).localeCompare(String(y.id)));

describe("habits, routines, reminders and writing extras", () => {
  it("pinned, order, unit spelling, routine stamps, run times, project links and writing stamps, both ways", async () => {
    const account = await createAccount();
    await rest(account, "GET", "me/settings");
    await rest(account, "PATCH", "me/settings", { timezone: "Europe/Berlin" }, { "If-Match": '"1"' });
    const a = await createDevice(account);
    const notes = createLocalNotesRepository(a.db, makeRepoContext()) as never as { notes: { create(i: unknown): Promise<{ id: string }> } };
    const records = createLocalJournalRecords(a.db, makeRepoContext()).journal as never as { create(i: unknown): Promise<unknown> };

    const first = await a.repos.habits.create({ title: "Stretch" });
    const water = await a.repos.habits.create({ title: "Water", target: { amount: 8, unit: "Glasses" } });
    await a.db.table("habits").update(water.id, { pinned: true, startDay: addDaysToDay(today, -3) });
    await a.db.table("habits").update(first.id, { rank: 5 });
    await a.repos.habits.logAmount(water.id, today, 3);
    const routine = await a.repos.routines.create({ title: "Morning", habitIds: [first.id] });
    await a.db.table("habitRoutines").update(routine.id, { createdAt: Date.parse("2026-01-02T03:04:05.000Z") });
    await a.repos.routines.setSchedule(routine, { kind: "DAILY", startDate: today, endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: 20, reminder: false, timezone: getPlannerTimeZone() } as never);
    const occurrence = (await a.repos.routines.occurrences(routine.id, today, addDaysToDay(today, 1)))[0]!;
    await a.repos.routines.execute(occurrence, "START" as never);
    await a.db.table("habitRoutineDays").update(`${routine.id}:${today}`, { scheduledAt: `${today}T00:00:00.000Z`, startedAt: `${today}T00:01:02.000Z` });

    const project = await a.repos.projectCreate.create({ name: "P", key: "PBH", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.repos.milestones.listPhases(project.id))[0]!;
    const projectTask = await a.repos.projectTasks.create(project.id, { title: "in project", phaseId: phase.id });
    const reminder = await a.repos.reminders.create({ title: "Call", body: "b", taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "at", at: `${addDaysToDay(today, 9)}T09:00:00.000Z` } });
    await a.db.table("habitReminders").update(reminder.id, { taskId: projectTask.id });
    const note = await notes.notes.create({ body: { title: "Note", content: md("# one") } });
    const stored = (await a.db.table("notesNotes").get(note.id)) as { note: Row };
    await a.db.table("notesNotes").update(note.id, { note: { ...stored.note, taskId: projectTask.id, createdAt: "2026-02-03T04:05:06.000Z" } });
    await a.repos.journal.saveEntry(today, { text: "t", mood: 4 });
    await a.db.table("notesJournal").toCollection().modify((row: { entry: Row }) => void (row.entry.checkedInAt = `${today}T01:02:03.000Z`));
    await records.create({ body: { title: "Free", content: md("x"), localDate: today, timezone: "Asia/Tehran" } });
    await a.db.table("notesJournalRecords").toCollection().modify({ createdAt: "2026-03-04T05:06:07.000Z" });

    await a.turnOn();
    await synced(a);

    const b = await createDevice(account);
    await b.turnOn();
    await synced(b);

    const habits = async (d: Device) => (await rows(d, "habits", ["reminderArmedAt", "amounts", "doneDays"])).map((h) => ({ id: h.id, title: h.title, pinned: h.pinned, rank: h.rank, startDay: h.startDay, target: (h.target as Row | null)?.unit ?? null }));
    expect(await habits(b)).toEqual(await habits(a));
    const createdAt = async (d: Device) => (await rows(d, "habitRoutines")).map((r) => [r.createdAt, (r.schedule as Row).timezone]);
    expect(await createdAt(b)).toEqual(await createdAt(a));
    const runs = async (d: Device) => (await rows(d, "habitRoutineDays", ["revision"])).map((r) => [r.state, r.scheduledAt, r.startedAt, r.completedAt]);
    expect(await runs(b)).toEqual(await runs(a));
    expect((await b.db.table("habitReminders").get(reminder.id))!.taskId).toBe(projectTask.id);
    const noteOf = async (d: Device) => (({ createdAt, taskId }) => [createdAt, taskId])((await d.db.table("notesNotes").get(note.id))!.note as Row);
    expect(await noteOf(b)).toEqual(["2026-02-03T04:05:06.000Z", projectTask.id]);
    expect((await b.db.table("notesJournal").get(today))!.entry.checkedInAt).toBe(`${today}T01:02:03.000Z`);
    expect((await rows(b, "notesJournalRecords"))[0]!.createdAt).toBe("2026-03-04T05:06:07.000Z");
    // Nothing went out from the second device that would replace the first one's choices.
    expect(b.pushes).toEqual([]);

    // Edits on the second device come back.
    await b.db.table("habits").update(water.id, { pinned: false, rank: 0 });
    await b.db.table("habits").update(first.id, { pinned: true });
    const bRun = (await b.repos.routines.occurrences(routine.id, today, addDaysToDay(today, 1)))[0]!;
    await b.repos.routines.execute(bRun, "COMPLETE" as never);
    await b.db.table("habitReminders").update(reminder.id, { taskId: null });
    const mine = (await b.db.table("habitReminders").get(reminder.id))!;
    await b.repos.reminders.update({ ...mine, revision: mine.rev } as never, { title: "Call again", body: mine.body, taskId: null, schedule: mine.schedule, channels: mine.channels, urgent: mine.urgent } as never);
    await b.repos.habits.setDone(first.id, today, true);
    await synced(b);
    await synced(a);
    await synced(b);
    expect(await habits(a)).toEqual(await habits(b));
    expect((await habits(a)).find((h) => h.id === water.id)).toMatchObject({ pinned: false, rank: 0, target: "Glasses" });
    expect(await runs(a)).toEqual(await runs(b));
    expect((await runs(a))[0]![0]).toBe("COMPLETED");
    expect((await a.db.table("habitReminders").get(reminder.id))!).toMatchObject({ title: "Call again", taskId: null });
    expect(await createdAt(a)).toEqual(await createdAt(b));
  });
});
