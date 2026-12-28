/* The adapter contract for the habits, reminders and writing adapters; data is made through the local repositories. */
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { describe, it } from "vitest";
import { openLocalDb } from "../db";
import { createLocalRepositories } from "../repos/create";
import { createLocalNotesRepository } from "../repos/notes/notes-repo";
import { createLocalJournalRecords } from "../repos/notes/journal-records";
import { makeRepoContext } from "../repos/shared/context";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { assertAdapterContract } from "./adapter-contract";
import { habitAdapters } from "./adapters/habits";
import { reminderAdapters } from "./adapters/reminders";
import { writingAdapters } from "./adapters/writing";
import type { Fields } from "./types";

type F = Fields & Record<string, never>;
const at = "2026-01-01T00:00:00.000Z";
const markdown = (content: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content });

/** The server's `data` for the fields of each type. */
const SERVER: Record<string, (f: F, id: string) => unknown> = {
  HABIT: (f) => ({
    title: f.title,
    icon: String(f.icon).toUpperCase(),
    category: f.area,
    unitLabel: f.unitLabel,
    timeOfDay: String(f.timeOfDay).toUpperCase(),
    preferredTime: f.preferredTime,
    reminder: f.reminder,
    type: f.targetAmount === null ? "CHECKBOX" : "QUANTITY",
    unit: f.unit ?? "COUNT",
    schedules: [{ revision: 1, effectiveFrom: f.startDay, target: f.targetAmount ?? "1", status: f.archived ? "ARCHIVED" : "ACTIVE", schedule: { startDate: f.startDay, rule: { kind: "DAILY" } } }],
  }),
  HABIT_ENTRY: (f) => ({ habitId: f.habitId, localDate: f.day, kind: f.family === "LOG" ? "QUANTITY" : f.family, value: f.value }),
  ROUTINE: (f) => ({ title: f.title, habitIds: f.habitIds, status: f.archived ? "ARCHIVED" : "ACTIVE", schedule: f.schedule, createdAt: at }),
  ROUTINE_RUN: (f) => ({ routineId: f.routineId, localDate: f.date, state: f.state, revision: 2, scheduledAt: at, startedAt: at, completedAt: null }),
  REMINDER: (f) => ({ ...f, state: String(f.state).toUpperCase(), habitId: null, routineId: null }),
  NOTIFICATION_PREFERENCE: (f) => {
    const quiet = f.quiet as { start: string; end: string } | null;
    return { inApp: f.inApp, quietStart: quiet?.start ?? null, quietEnd: quiet?.end ?? null };
  },
  NOTE_FOLDER: (f) => ({ ...f, createdAt: at, updatedAt: at }),
  NOTE: (f) => ({ ...f, content: markdown(String(f.content)), createdAt: at }),
  JOURNAL: (f) => {
    const text = [f.text, f.wentWell ? `## Went well\n${f.wentWell}` : ""].filter(Boolean).join("\n\n");
    return { kind: f.kind, localDate: f.day, timezone: "Asia/Tehran", title: f.title, content: markdown(text), tags: f.tags, prompts: f.prompts, createdAt: at, recordedAt: at };
  },
  MOOD: (f) => ({ localDate: f.day, mood: f.mood, energy: f.energy === null ? null : f.energy === "low" ? 2 : f.energy === "high" ? 4 : 3, recordedAt: at }),
};

describe("habits, reminders and writing adapters", () => {
  it("keep the adapter contract", async () => {
    const db = await openLocalDb(`p18-${randomUUID()}`);
    const repos = createLocalRepositories(db);
    const ctx = makeRepoContext();
    const today = ctx.today();
    const habit = await repos.habits.create({ title: "Water", target: { amount: 8, unit: "glasses" }, reminder: { time: "09:00", ifNotDone: true } });
    await repos.habits.logAmount(habit.id, today, 3);
    await repos.habits.setDayMark(habit.id, addDaysToDay(today, -1), "skip");
    const routine = await repos.routines.create({ title: "Morning", habitIds: [habit.id] });
    await repos.routines.setSchedule(routine, { kind: "DAILY", startDate: addDaysToDay(today, -3), endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: null, reminder: false, timezone: "Asia/Tehran" });
    await repos.routines.execute((await repos.routines.occurrences(routine.id, today, addDaysToDay(today, 1)))[0]!, "START");
    await repos.reminders.create({ title: "Call", body: "note", taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "local", day: addDaysToDay(today, 1), time: "08:00", repeat: null } });
    await repos.notifications.updatePreferences({ quietStart: "22:00", quietEnd: "07:00" });
    const notes = createLocalNotesRepository(db, ctx);
    const folder = await notes.folders.create({ body: { title: "Top" } });
    await notes.notes.create({ body: { title: "Note", content: markdown("text"), folderId: folder.id } });
    await repos.journal.saveEntry(today, { text: "line", wentWell: "good", tags: ["a"], prompts: [{ id: "p", answer: "yes" }], mood: 4, energy: "low" });
    await createLocalJournalRecords(db, ctx).journal.create({ body: { title: "Idea", content: markdown("free") } });

    for (const adapter of [...habitAdapters, ...reminderAdapters, ...writingAdapters]) await assertAdapterContract(db, adapter, SERVER[adapter.type] as never);
  });
});
