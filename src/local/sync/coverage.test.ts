/*
 * The guard of coverage.ts. A table or field that is neither synced nor registered as device-only breaks here (or in
 * `tsc`, through the exhaustive maps in coverage.ts):
 *  1. every table of MIGRATIONS is registered, and nothing else;
 *  2. the gaps are exactly the list below (a new gap must be named here; a fixed one must be removed);
 *  3. every field of rows written by the real repositories is registered;
 *  4. every browser-storage key in the source is registered;
 *  5. for synced fields, behaviour: a change is read, is sent, and arrives on a device that has the old row. Fields
 *     marked synced without such a proof are listed in UNPROVEN.
 */
import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { openLocalDb, type LocalDb } from "../db";
import { MIGRATIONS } from "../db/schema";
import { createLocalRepositories } from "../repos/create";
import { createLocalCalendarGap } from "../repos/plan/calendar-gap";
import { createLocalPlanningGap } from "../repos/plan/planning-gap";
import { makeRepoContext } from "../repos/shared/context";
import { createLocalTaskLabels } from "../repos/tasks/labels-repo";
import { createLocalTaskRecurrences } from "../repos/tasks/recurrence-repo";
import { createLocalNotesRepository } from "../repos/notes/notes-repo";
import { createLocalJournalRecords } from "../repos/notes/journal-records";
import { createClientRecordAdapter } from "./adapters/client-record";
import { captureRecordKinds } from "./adapters/record-capture";
import { goalRecordKinds } from "./adapters/record-goals";
import { projectRecordKinds } from "./adapters/record-projects";
import { planRecordKinds } from "./adapters/record-plan";
import { taskRecordKinds } from "./adapters/record-tasks";
import { calendarEventAdapter, timeBlockAdapter } from "./adapters/calendar";
import { brainDumpAdapter, textCaptureAdapter } from "./adapters/capture";
import { createFileAdapters, fileKinds } from "./adapters/files";
import { financeAdapters, financeKinds } from "./adapters/finance";
import { historyAdapters, historyKinds } from "./adapters/histories";
import { focusKinds, timeEntryAdapter } from "./adapters/focus";
import { goalAdapter, goalReviewAdapter, lifeAreaAdapter } from "./adapters/goals";
import { habitAdapter, habitEntryAdapter, habitKinds, routineAdapter, routineRunAdapter } from "./adapters/habits";
import { dailyPlanAdapter, planningReviewAdapter, prioritiesAdapter, workingHoursAdapter } from "./adapters/planning";
import { createProjectAdapters } from "./adapters/projects";
import { seedWorkflow } from "../repos/projects/core/seed";
import { notificationPreferenceAdapter, reminderAdapter, reminderKinds } from "./adapters/reminders";
import { checklistAdapter, labelAdapter } from "./adapters/task-links";
import { recurrenceAdapter, taskAdapter } from "./adapters/tasks";
import { createSettingsAdapters, createSettingsKinds } from "./adapters/settings";
import { defaultPreferences } from "@/features/preferences/preferences-store";
import { DEFAULT_PLANNER_SETTINGS, type PlannerSettings } from "@/features/planner-settings/planner-settings";
import { journalAdapter, moodAdapter, noteAdapter, noteFolderAdapter, writingKinds } from "./adapters/writing";
import { GAPS, knownGaps, NESTED_COVERAGE, PLANNER_COVERAGE, PREFERENCES_COVERAGE, STORAGE_COVERAGE, TABLE_COVERAGE, WAITING_REASONS, type FieldMap } from "./coverage";
import { createSyncRegistry } from "./registry";
import { createAdapterCtx } from "./ctx";
import { canonical } from "./merge";
import type { AnyAdapter } from "./types";

type Row = Record<string, unknown>;

/** The gaps of today. THIS LIST MAY ONLY SHRINK: implement the field, then delete its line. */
const KNOWN_GAPS: readonly string[] = JSON.parse(readFileSync(join(process.cwd(), "src/local/sync/coverage-gaps.json"), "utf8")) as string[];

/** Synced on paper (and by the live tests of their adapter) but without a behavioural case below. May only shrink. */
const UNPROVEN: readonly string[] = JSON.parse(readFileSync(join(process.cwd(), "src/local/sync/coverage-unproven.json"), "utf8")) as string[];

const open = () => openLocalDb(`coverage-${randomUUID()}`);

// ── 1 and 2: tables and gaps ──────────────────────────────────────────────────────────────────────────────────────

describe("sync coverage registry", () => {
  it("registers every table of MIGRATIONS and nothing else", async () => {
    const db = await open();
    const tables = db.tables.map((table) => table.name).sort();
    expect(Object.keys(TABLE_COVERAGE).sort()).toEqual(tables);
    // The same from the migration list itself (a table dropped by a later version is stored as null).
    const stores = new Map<string, string | null>();
    for (const migration of MIGRATIONS) for (const [name, spec] of Object.entries(migration.stores)) stores.set(name, spec);
    expect([...stores].filter(([, spec]) => spec !== null).map(([name]) => name).sort()).toEqual(tables);
  });

  it("names every gap, and only real ones", () => {
    expect(knownGaps()).toEqual([...KNOWN_GAPS].sort());
    const used = new Set(knownGaps().map((line) => line.slice(line.lastIndexOf(":") + 1)));
    expect(Object.keys(GAPS).filter((id) => !used.has(id))).toEqual([]);
  });

  it("says synced only for types that have an adapter", () => {
    const types = new Set(createSyncRegistry({ retentionPolicyVersion: async () => "v" }).adapters.filter((a) => !a.deviceOnly).map((a) => a.type));
    const maps = [...Object.values(TABLE_COVERAGE).map((t) => t.fields), ...Object.values(NESTED_COVERAGE), STORAGE_COVERAGE, PREFERENCES_COVERAGE, PLANNER_COVERAGE];
    const claimed = maps.flatMap((map) => Object.values(map)).flatMap((entry) => (entry.status === "synced" ? [entry.type] : []));
    // "*_DELETE": a tombstone, sent as the delete command of whichever adapter knew the record.
    expect([...new Set(claimed)].filter((type) => type !== "*_DELETE" && !types.has(type))).toEqual([]);
  });

  it("maps every waiting reason of the adapters to a gap or to transient", () => {
    const dir = join(process.cwd(), "src/local/sync/adapters");
    const found: string[] = [];
    for (const name of readdirSync(dir).filter((file) => !file.includes(".test."))) {
      const source = readFileSync(join(dir, name), "utf8");
      // Sentences the person is told (four words or more).
      for (const match of source.matchAll(/["`]((?:The|A|Time|Priorities|Sorting) [^"`\n]*(?: [^"`\n ]+){3}[^"`\n]*)["`]/g)) found.push(match[1]!);
      // Short codes: in the files adapter and in the list of what stays on this device.
      if (name === "files.ts")
        for (const match of source.matchAll(/(?:waiting\??:?|return|[?:]) "([a-z]+(?:-[a-z]+)+:?)"/g)) found.push(match[1]!);
      if (name === "projects-device.ts") {
        for (const match of source.matchAll(/(?:push\(|\? \[)"([a-z-]+)"/g)) found.push(match[1]!);
        for (const match of source.matchAll(/for \(const key of \[([^\]]+)\]/g)) found.push(...[...match[1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!));
      }
    }
    // The scan itself works: reasons get fewer as gaps close, so this is only a floor.
    expect(found.length).toBeGreaterThan(25);
    expect(found.filter((reason) => !Object.keys(WAITING_REASONS).some((known) => reason === known || (known.includes(" ") && reason.includes(known))))).toEqual([]);
  });

  // ── 4: browser storage ──────────────────────────────────────────────────────────────────────────────────────────
  it("registers every browser storage key of the source", () => {
    const found = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.|test-fixtures/.test(entry.name) && entry.name !== "coverage.ts")
          for (const match of readFileSync(path, "utf8").matchAll(/["'`]((?:mp|planexa\.local|planexa-local|planner\.push|company-scope)(?:[-.:][A-Za-z.:-]*?)?)(?=\$\{|["'`])/g)) found.add(match[1]!);
      }
    };
    walk(join(process.cwd(), "src"));
    expect([...found].filter((key) => !(key in STORAGE_COVERAGE)).sort()).toEqual([]);
  });
});

// ── 3: every field the real repositories write ────────────────────────────────────────────────────────────────────

const unknownKeys = (path: string, map: FieldMap, value: unknown, out: Set<string>) => {
  if (value && typeof value === "object") for (const key of Object.keys(value)) if (!(key in map)) out.add(`${path}.${key}`);
};

/** The values of `name` in every object found at `path` of a row. */
function nestedObjects(row: unknown, table: string, path: string): unknown[] {
  let values: unknown[] = [row];
  for (const part of path.slice(table.length + 1).split(".")) {
    const many = part.endsWith("[]") || part.endsWith("{}");
    const key = many ? part.slice(0, -2) : part;
    values = values.flatMap((value) => {
      const next = (value as Row | null | undefined)?.[key];
      return next === undefined || next === null ? [] : many ? Object.values(next as Row) : [next];
    });
  }
  return values;
}
const nestedValues = (row: unknown, table: string, path: string, name: string) => nestedObjects(row, table, path).map((value) => (value as Row)[name] ?? null);

/** Keys of every stored row (and nested value) that the registry does not know. */
async function unregistered(db: LocalDb): Promise<{ unknown: string[]; reached: string[] }> {
  const out = new Set<string>();
  const reached: string[] = [];
  for (const table of db.tables) {
    const coverage = TABLE_COVERAGE[table.name]!;
    const rows = (await table.toArray()) as Row[];
    if (rows.length) reached.push(table.name);
    if (coverage.device) continue;
    for (const row of rows) {
      unknownKeys(table.name, coverage.fields, row, out);
      for (const [key, entry] of Object.entries(coverage.fields)) {
        if (entry.status === "unused" && row[key] !== undefined && row[key] !== null) out.add(`${table.name}.${key} is written but registered as unused`);
      }
      for (const [path, map] of Object.entries(NESTED_COVERAGE)) {
        if (!path.startsWith(`${table.name}.`)) continue;
        for (const value of nestedObjects(row, table.name, path)) unknownKeys(path, map, value, out);
      }
    }
  }
  return { unknown: [...out].sort(), reached };
}

describe("fields written by the real repositories", () => {
  it("are all registered", async () => {
    const db = await open();
    const ctx = makeRepoContext();
    const repos = createLocalRepositories(db);
    const today = getPlannerToday();
    const saturday = [0, -1, -2, -3, -4, -5, -6].map((n) => addDaysToDay(today, n)).find((value) => weekdayOfDay(value) === 6)!;
    const later = addDaysToDay(today, 8);
    const md = (content: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content });
    const timed = (start: string, end: string) => ({ kind: "TIMED" as const, timezone: "Asia/Tehran", localStart: `${later}T${start}`, localEnd: `${later}T${end}` });

    // tasks, labels, recurrence, plan, calendar
    const goal = await repos.goals.create({ title: "Goal", area: "Health", target: "Done", milestones: [{ title: "one", dueDay: later }] });
    await repos.goals.update(goal.id, { notes: "why", target: "Better" });
    await repos.goals.setMilestoneDone(goal.id, goal.milestones![0]!.id, true);
    const task = await repos.tasks.create({ title: "Task", date: today, time: "09:00", priority: "high", energy: "low", durationMinutes: 30, labels: ["free"], deadline: later, goalId: goal.id });
    await repos.tasks.update(task.id, { description: "text", checklist: [{ id: randomUUID(), title: "item", done: false }] });
    const removed = await repos.tasks.create({ title: "Removed" });
    await repos.tasks.remove([removed.id]);
    const labels = createLocalTaskLabels(db);
    const label = await labels.create({ name: "Work", color: "#112233" });
    await labels.assign(task.id, label.id);
    await labels.remove((await labels.create({ name: "Gone", color: null })).id);
    const repeating = await repos.tasks.create({ title: "Repeat", date: today });
    const recurrences = createLocalTaskRecurrences(db, ctx);
    await recurrences.create({ taskId: repeating.id, definition: { version: 1, timezone: "Asia/Tehran", startDate: today, localTime: "09:00", endDate: null, rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } });
    await recurrences.materialiseAll();
    await repos.blocks.schedule(task.id, { day: today, start: "09:00", durationMinutes: 60 });
    await repos.plan.setPriorities(today, [{ kind: "task", id: task.id }]);
    await repos.workingHours.update((current) => current);
    const planning = createLocalPlanningGap(db, ctx).planning;
    await planning.createWeeksByDate({ path: { date: saturday } } as never);
    await planning.createDaysByDate({ path: { date: today } } as never);
    await planning.setDaysByDateItemsByTaskId({ path: { date: today, taskId: task.id }, header: { "If-Match": `"${(await db.table("planDays").get(today)).rev}"` }, body: { taskRevision: (await db.table("tasks").get(task.id)).rev, plannedMinutes: 45 } } as never);
    const calendar = createLocalCalendarGap(db, ctx).calendar;
    await calendar.createTimeBlocks({ body: { title: "Deep work", schedule: timed("14:00", "15:00") } } as never);
    const event = await calendar.createEvents({ body: { title: "Standup", description: "daily", schedule: timed("10:00", "10:15"), recurrence: { version: 1, timezone: "Asia/Tehran", startDate: later, localTime: "10:00", endDate: null, rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } } } as never);
    await calendar.createEventsByIdSeries({ path: { id: event.id }, header: { "If-Match": `"${(await db.table("planBlocks").get(event.id)).rev}"` }, body: { scope: "THIS_OCCURRENCE", recurrenceKey: `${later}T10:00`, exceptionRevision: 0, patch: { title: "Moved" } } } as never);
    await repos.review.save(saturday, { wentWell: "a", step: "carry" });

    // capture
    await repos.inbox.capture({ text: "captured" });
    await repos.brainDump.add(today, "line");

    // finance
    const spent = await repos.finance.addTransaction({ kind: "expense", amountToman: 100, category: "food", title: "Lunch", day: today, time: null });
    await repos.finance.updateTransaction(spent.id, { amountToman: 120 });
    await repos.finance.setBudget(today, 900);
    const bill = await repos.bills.create({ name: "Rent", kind: "expense", amountRial: "700", dueDay: today, repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null } });
    await repos.bills.recordPayment(bill, today);

    // habits, routines, reminders, notification preferences
    const habit = await repos.habits.create({ title: "Stretch" });
    await repos.habits.setDone(habit.id, today, true);
    const water = await repos.habits.create({ title: "Water" });
    await repos.habits.update(water.id, { target: { amount: 8, unit: "glasses" }, reminder: { time: "08:00", ifNotDone: true } });
    await repos.habits.logAmount(water.id, today, 3);
    const routine = await repos.routines.create({ title: "Morning", habitIds: [habit.id] });
    await repos.routines.setSchedule(routine, { kind: "DAILY", startDate: today, endDate: null, weekdays: [], startTime: "00:00", expectedMinutes: 20, reminder: true, timezone: "Asia/Tehran" } as never);
    const occurrence = (await repos.routines.occurrences(routine.id, today, addDaysToDay(today, 1)))[0]!;
    await repos.routines.execute(occurrence, "START" as never);
    await repos.reminders.create({ title: "Call", body: "b", taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "at", at: `${later}T09:00:00.000Z` } });
    await repos.notifications.updatePreferences({ quietStart: "22:00", quietEnd: "07:00" });

    // notes, journal, mood
    const notes = createLocalNotesRepository(db, ctx) as never as { folders: { create(i: unknown): Promise<{ id: string }> }; notes: { create(i: unknown): Promise<{ id: string }> } };
    const folder = await notes.folders.create({ body: { title: "Folder", parentId: null, position: 0 } });
    await notes.notes.create({ body: { title: "Note", content: md("# one"), folderId: folder.id } });
    await repos.journal.saveEntry(today, { text: "t", wentWell: "w", prompts: [{ id: "p", answer: "a" }], tags: ["x"], mood: 4, energy: "high" });
    const records = createLocalJournalRecords(db, ctx).journal as never as { create(i: unknown): Promise<unknown> };
    await records.create({ body: { title: "Free", content: md("x"), localDate: today, timezone: "Asia/Tehran" } });

    // projects and files
    const project = await repos.projectCreate.create({ name: "Project", key: "COV", template: "kanban", startDate: today, endDate: later });
    const pid = project.id;
    const phase = (await repos.milestones.listPhases(pid))[0]!;
    const milestone = await repos.milestones.createMilestone(pid, { title: "M", due: later, phaseId: phase.id });
    const one = await repos.projectTasks.create(pid, { title: "one", phaseId: phase.id, priority: "high" });
    const two = await repos.projectTasks.create(pid, { title: "two", phaseId: phase.id });
    await repos.projectTasks.update(pid, one.id, { milestoneId: milestone.id, estimateHours: 2 } as never, (await db.table("projectTasks").get(one.id)).rev);
    await repos.schedule.addLink(pid, { predecessorId: one.id, successorId: two.id, type: "FS", lagDays: 0 });
    await repos.comments.add(pid, one.id, "comment");
    await repos.projectWork.addWorkLog(pid, one.id, { startedAt: new Date(Date.now() - 7_200_000).toISOString(), endedAt: new Date(Date.now() - 3_600_000).toISOString() });
    await repos.projectWork.addChecklistItem(pid, one.id, "step");
    await repos.projectWork.createDocument(pid, { title: "Page", body: "x" });
    await repos.projectGoals.create(pid, { title: "Aim", horizon: "SHORT_TERM", description: "d", milestoneId: milestone.id });
    await repos.projectWork.createRegisterItem(pid, { kind: "RISK", title: "Risk", description: "d", severity: "HIGH", mitigation: "m", probability: 60 });
    const riskRow = (await db.table("projectRisks").where("projectId").equals(pid).first())!;
    await repos.projectWork.addRegisterChecklistItem(pid, riskRow.id, "check");
    const risks = repos.risks as never as { update(p: string, r: string, patch: unknown, rev: number): Promise<unknown>; addComment(p: string, r: string, body: string): Promise<unknown> };
    await risks.addComment(pid, riskRow.id, "note");
    await risks.update(pid, riskRow.id, { title: "Risk 2", severity: "low", trigger: "t", reviewBy: later }, (await db.table("projectRisks").get(riskRow.id)).rev);
    await repos.fields!.save(pid, [{ id: "", name: "F", type: "text", appliesTo: ["tasks"], required: false, valueCount: 0 }] as never);
    await repos.projectTasks.remove(pid, [two.id]);
    const folderRow = await repos.files.createFolder(pid, "Docs");
    await repos.files.upload(pid, { name: "a.txt", folderId: folderRow.id, file: new File(["a"], "a.txt", { type: "text/plain" }) } as never);
    await repos.taskFiles.upload(task.id, new File(["b"], "b.txt", { type: "text/plain" }));

    const result = await unregistered(db);
    expect(result.unknown).toEqual([]);
    // What this seed does not produce is covered by the typed maps only.
    expect(Object.keys(TABLE_COVERAGE).filter((name) => !result.reached.includes(name) && !TABLE_COVERAGE[name]!.device).sort()).toMatchInlineSnapshot(`
      [
        "financeBudgets",
        "financeCategories",
        "financeLedger",
        "financeSavings",
        "financeSavingsVersions",
        "focusDay",
        "localVoiceCaptures",
        "notesRevisions",
        "projectActivity",
        "projectAllocations",
        "projectCapacity",
        "projectMemberAssignments",
        "projectTaskDetails",
        "projectTaskFieldValues",
        "projectWorkflowDrafts",
        "timeEntry",
      ]
    `);
  });
});

// ── 5: behaviour of the synced fields ─────────────────────────────────────────────────────────────────────────────

const AT = "2026-10-01T00:00:00.000Z";
const stamp = { createdAt: AT, updatedAt: AT, recordedAt: AT, savedAt: AT, revision: 1, revisionId: "r", timezone: "Asia/Tehran" };
const bits = { rev: 1, updatedAt: 1 };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const project = createProjectAdapters({ retentionPolicyVersion: async () => "v" });
const fileAdapters = createFileAdapters({});
const byType = (type: string) => [...project.adapters, ...financeAdapters, ...fileAdapters].find((a) => a.type === type)! as AnyAdapter;

interface Case {
  adapter: AnyAdapter;
  table: string;
  /** Sync id of the record (default: the primary key of the first row of `table`). */
  localId?: string;
  rows: Record<string, Row[]>;
  /** field -> its new value */
  change: Row;
  /** Server metadata `write` and `command` read beside the fields. */
  data?: Row | ((fields: Row) => Row);
  /**
   * Fields that only travel with a new record (append-only money, or set once): proven with the create command and a
   * device that does not have the record yet. An EDIT of them is not sent.
   */
  created?: Row;
}

const day = "2026-10-05";
const taskRow = (n: number, extra: Row = {}): Row => ({ id: id(n), title: "Task", scope: "personal", priority: null, energy: null, durationMinutes: null, date: null, time: null, status: "open", createdAt: AT, done: 0, ...bits, ...extra });
const projectRow: Row = { id: id(1), name: "P", key: "PKEY", initials: "P", tint: "blue", description: "", template: "blank", startDate: null, endDate: null, health: null, statusNote: null, manualStatus: "planned", capacityHours: null, createdAt: 1, status: "active", ...bits };
const account: Row = { id: id(70), name: "Cash", currency: "IRR", scale: 0, archived: false, createdAt: 1, ...bits };

const CASES: Case[] = [
  { adapter: lifeAreaAdapter, table: "captureLifeAreas", rows: { captureLifeAreas: [{ id: id(2), title: "Health", position: 0, status: "ACTIVE", createdAt: AT, ...bits }] }, change: { title: "Work", position: 3, status: "ARCHIVED" } },
  {
    adapter: goalAdapter,
    table: "captureGoals",
    rows: { captureGoals: [{ id: id(3), title: "Goal", progress: 0, status: "on-track", nextStep: null, nextStepDay: null, lifecycle: "active", order: 1, ...bits }], captureLifeAreas: [{ id: id(2), title: "Health", position: 0, status: "ACTIVE", createdAt: AT, ...bits }] },
    change: { habitLinks: [{ id: id(6), habitId: id(23), sourceRevision: 1, from: "2026-10-01", to: "2026-11-01", weight: "1", contributes: true, createdAt: AT, updatedAt: AT }], title: "New", progress: 0.5, lifecycle: "archived", area: "Health", target: "done", dueDay: day, notes: "why", milestones: [{ id: id(4), title: "m", dueDay: null, doneDay: null }], managed: true, metrics: [{ id: id(5), title: "km", unit: "km", baseline: "0", target: "10", current: "1", contributes: true, weight: "1", createdAt: AT, updatedAt: AT }] },
    data: { milestones: [], metrics: [], taskLinks: [], habitLinks: [] },
  },
  {
    adapter: taskAdapter,
    table: "tasks",
    rows: { tasks: [taskRow(10, { date: day }), taskRow(11)], taskLabels: [{ id: id(12), name: "Work", color: null, archivedAt: null, createdAt: AT, revision: 1, ...bits }] },
    change: { parentTaskId: id(11), title: "New", priority: "high", energy: "low", context: "DEEP_WORK", durationMinutes: 30, date: "2026-10-06", time: "09:00", deadline: day, status: "done", labels: ["Work"], description: "text", category: "admin" },
  },
  { adapter: labelAdapter, table: "taskLabels", rows: { taskLabels: [{ id: id(12), name: "Work", color: null, archivedAt: null, createdAt: AT, revision: 1, ...bits }] }, change: { name: "Home", color: "#112233", archivedAt: AT }, data: { archivedAt: AT } },
  { adapter: checklistAdapter, table: "tasks", localId: `${id(10)}/${id(13)}`, rows: { tasks: [taskRow(10, { checklist: [{ id: id(13), title: "a", done: false }] })] }, change: { checklist: [{ id: id(13), title: "b", done: true }] } },
  {
    adapter: recurrenceAdapter,
    table: "taskRecurrences",
    rows: { tasks: [taskRow(10)], taskRecurrences: [{ id: id(14), taskId: id(10), rule: { rule: { kind: "DAILY", interval: 1 } }, exceptions: {}, createdAt: 1, retiredAt: null, retiredReason: null, ...bits }] },
    change: { rule: { rule: { kind: "DAILY", interval: 2 } }, retiredAt: AT },
    data: { retiredAt: AT },
  },
  { adapter: workingHoursAdapter, table: "planWorkingHours", localId: "workingHours", rows: { planWorkingHours: [{ key: "workingHours", workingHours: { days: [] }, ...bits }] }, change: { workingHours: { days: [1] } } },
  { adapter: prioritiesAdapter, table: "planPriorities", rows: { planPriorities: [{ day, refs: [], ...bits }], tasks: [taskRow(10)] }, change: { refs: [{ kind: "task", id: id(10) }] } },
  { adapter: dailyPlanAdapter, table: "planDays", rows: { planDays: [{ date: day, id: id(15), createdAt: 1, items: [], ...bits }], tasks: [taskRow(10)] }, change: { items: [{ id: id(16), taskId: id(10), selectedTaskRevision: 1, plannedMinutes: 30, createdAt: 1, ...bits }] }, data: { id: id(15), items: [] } },
  { adapter: planningReviewAdapter, table: "reviewWeekly", rows: { reviewWeekly: [{ id: day, ...bits, review: { week: day, step: "wins", wins: [], priorities: [], routes: {}, wentWell: "", slipped: "", change: "", completedAt: null, updatedAt: AT } }] }, change: { review: { week: day, step: "carry", wins: [], priorities: [], routes: {}, wentWell: "w", slipped: "s", change: "c", completedAt: AT, updatedAt: AT } } },
  {
    adapter: timeBlockAdapter,
    table: "planBlocks",
    rows: { tasks: [taskRow(10)], planBlocks: [{ id: id(17), title: "Block", start: "2026-10-05T05:30:00.000Z", end: "2026-10-05T06:30:00.000Z", scope: "personal", kind: "event", calendarKind: "TIME_BLOCK", ...bits }] },
    change: { title: "New", taskId: id(10), start: "2026-10-05T04:30:00.000Z", end: "2026-10-05T07:30:00.000Z" },
    data: { selectedTaskRevision: null },
  },
  {
    adapter: calendarEventAdapter,
    table: "planBlocks",
    rows: { planBlocks: [{ id: id(18), title: "Event", start: "2026-10-05T05:30:00.000Z", end: "2026-10-05T06:30:00.000Z", scope: "personal", kind: "event", calendarKind: "EVENT", ...bits, calendarSchedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${day}T09:00`, localEnd: `${day}T10:00` } }] },
    change: { calendarSchedule: { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${day}T11:00`, localEnd: `${day}T12:00` }, calendar: { description: "d", status: "CANCELED", createdAt: AT, recurrence: null, exceptions: {} } },
  },
  { adapter: textCaptureAdapter, table: "captureInbox", rows: { captureInbox: [{ id: id(19), text: "a", source: "quick-add", capturedAt: AT, state: "untriaged", seq: 1, ...bits }] }, change: { text: "b", state: "archived" }, created: { origin: "share", source: "share"} },
  { adapter: brainDumpAdapter, table: "captureBrainDump", rows: { captureBrainDump: [{ day, lines: [{ id: id(20), text: "a" }], savedAt: null, ...bits }] }, change: { lines: [{ id: id(20), text: "b", struck: true }] } },
  { adapter: timeEntryAdapter, table: "timeEntry", rows: { timeEntry: [{ id: id(21), opId: id(22), day, days: [day], startAt: "2026-10-05T05:00:00.000Z", endAt: "2026-10-05T05:25:00.000Z", startMs: 0, endMs: 1, durationMs: 1, timezone: "Asia/Tehran", cycle: 1, taskId: null, source: "focus", ...bits }] }, change: { startAt: "2026-10-05T04:00:00.000Z", endAt: "2026-10-05T06:00:00.000Z" } },
  {
    adapter: habitAdapter,
    table: "habits",
    rows: { habits: [{ id: id(23), title: "H", pinned: false, doneDays: [], restWeekdays: [], startDay: "2026-10-01", rank: 0, reminderArmedAt: 0, ...bits }] },
    change: { title: "New", restWeekdays: [5], icon: "book", area: "Learning", timeOfDay: "morning", preferredTime: "08:00", reminder: { time: "08:00", ifNotDone: true }, archived: true },
    data: { schedules: [{ revision: 1, effectiveFrom: "2026-10-01", target: "1", status: "ACTIVE", schedule: { startDate: "2026-10-01", rule: { kind: "DAILY" } } }] },
  },
  { adapter: routineAdapter, table: "habitRoutines", rows: { habits: [], habitRoutines: [{ id: id(24), title: "R", habitIds: [], archived: false, schedule: null, createdAt: 1, ...bits }] }, change: { title: "New", habitIds: [id(23)], archived: true, schedule: { kind: "DAILY", startDate: day, endDate: null, weekdays: [], startTime: "07:00", expectedMinutes: 20, reminder: true, timezone: "Asia/Tehran" } } },
  {
    adapter: routineRunAdapter,
    table: "habitRoutineDays",
    localId: `${id(24)}:${day}`,
    rows: { habitRoutines: [{ id: id(24), title: "R", habitIds: [], archived: false, schedule: null, createdAt: 1, ...bits }], habitRoutineDays: [{ id: `${id(24)}:${day}`, routineId: id(24), date: day, state: "RUNNING", revision: 1, scheduledAt: null, startedAt: null, completedAt: null, ...bits }] },
    change: { state: "COMPLETED" },
    data: (fields) => ({ routineId: id(24), localDate: day, state: fields.state, revision: 1 }),
  },
  {
    adapter: reminderAdapter,
    table: "habitReminders",
    rows: { tasks: [taskRow(10)], habitReminders: [{ id: id(25), title: "R", body: null, taskId: null, schedule: { kind: "at", at: "2027-01-01T09:00:00.000Z" }, channels: ["inApp"], urgent: false, state: "active", nextAt: null, armedAt: 0, ...bits }] },
    change: { title: "New", body: "b", taskId: id(10), schedule: { kind: "at", at: "2027-02-01T09:00:00.000Z" }, channels: ["email"], urgent: true, state: "paused" },
    data: { rule: {} },
  },
  { adapter: notificationPreferenceAdapter, table: "settingsNotificationPrefs", localId: "prefs", rows: { settingsNotificationPrefs: [{ key: "prefs", inApp: true, quietStart: "22:00", quietEnd: "07:00", ...bits }] }, change: { inApp: false, quietStart: "23:00", quietEnd: "06:00" } },
  { adapter: noteFolderAdapter, table: "notesFolders", rows: { notesFolders: [{ id: id(29), ...bits, folder: { id: id(29), title: "Parent", parentId: null, position: 1, state: "ACTIVE" } }, { id: id(26), ...bits, folder: { id: id(26), title: "F", parentId: null, position: 0, state: "ACTIVE" } }] }, change: { folder: { id: id(26), title: "G", parentId: id(29), position: 2, state: "ARCHIVED" } } },
  { adapter: noteAdapter, table: "notesNotes", rows: { tasks: [taskRow(10)], notesFolders: [{ id: id(29), ...bits, folder: { id: id(29), title: "Parent", parentId: null, position: 1, state: "ACTIVE" } }], captureGoals: [], notesNotes: [{ id: id(27), ...bits, note: { id: id(27), title: "N", content: { format: "MARKDOWN", version: 1, content: "a" }, folderId: null, taskId: null, goalId: null, state: "ACTIVE", revisionId: "x", createdAt: AT } }] }, change: { note: { id: id(27), title: "M", content: { format: "MARKDOWN", version: 1, content: "b" }, folderId: id(29), taskId: id(10), goalId: id(3), state: "ARCHIVED", revisionId: "x", createdAt: AT } } },
  { adapter: journalAdapter, table: "notesJournal", rows: { notesJournal: [{ id: day, ...bits, entry: { day, mood: null, energy: null, checkedInAt: null, wentWell: "", text: "a", prompts: [], tags: [], updatedAt: AT } }] }, change: { entry: { day, mood: null, energy: null, checkedInAt: null, wentWell: "w", text: "b", prompts: [{ id: "p", answer: "a" }], tags: ["t"], updatedAt: AT } } },
  { adapter: journalAdapter, table: "notesJournalRecords", rows: { notesJournalRecords: [{ id: id(28), day, createdAt: AT, recordedAt: AT, deleted: false, title: "a", content: "a", timezone: "Asia/Tehran", ...bits }] }, change: { title: "b", content: "b" } },
  { adapter: moodAdapter, table: "notesJournal", rows: { notesJournal: [{ id: day, ...bits, entry: { day, mood: 2, energy: "low", checkedInAt: AT, wentWell: "", text: "", prompts: [], tags: [], updatedAt: AT } }] }, change: { entry: { day, mood: 5, energy: "high", checkedInAt: AT, wentWell: "", text: "", prompts: [], tags: [], updatedAt: AT } } },
  { adapter: byType("FINANCE_ACCOUNT"), table: "financeAccounts", rows: { financeAccounts: [account] }, change: { name: "Bank", archived: true } },
  { adapter: byType("FINANCE_CATEGORY"), table: "financeCategories", rows: { financeCategories: [{ id: id(71), name: "Food", kind: "EXPENSE", position: 0, archived: false, createdAt: 1, ...bits }] }, change: { name: "Fun", position: 4, archived: true } },
  { adapter: byType("FINANCE_BUDGET"), table: "financeBudgetDefs", rows: { financeBudgetDefs: [{ id: id(72), name: "B", currency: "IRR", scale: 0, limit: "100", categoryId: null, period: "MONTHLY", timezone: "Asia/Tehran", calendar: "JALALI", firstDayOfWeek: 6, archived: false, createdAt: 1, ...bits }] }, change: { name: "C", limit: "200", archived: true } },
  { adapter: byType("FINANCE_SAVINGS_GOAL"), table: "financeSavings", rows: { financeSavings: [{ id: id(73), revisionId: id(74), name: "S", currency: "IRR", scale: 0, target: "100", mode: "MANUAL", accountId: null, manualAmount: "0", archived: false, createdAt: 1, ...bits }] }, change: { name: "T", target: "200", manualAmount: "5", archived: true } },
  { adapter: byType("PROJECT"), table: "projects", rows: { projects: [projectRow] }, change: { name: "New", key: "NEWK", tint: "amber", description: "d", startDate: day, endDate: "2026-12-01", statusNote: { text: "s", at: AT }, manualStatus: "completed", status: "archived" } },
  { adapter: byType("PHASE"), table: "projectPhases", rows: { projects: [projectRow], projectPhases: [{ id: id(30), projectId: id(1), name: "A", start: null, end: null, position: 0, ...bits }] }, change: { name: "B", start: day, end: day, position: 2 } },
  { adapter: byType("MILESTONE"), table: "projectMilestones", rows: { projects: [projectRow], projectPhases: [{ id: id(30), projectId: id(1), name: "A", start: null, end: null, position: 0, ...bits }], projectMilestones: [{ id: id(31), projectId: id(1), title: "M", due: null, phaseId: null, done: false, ...bits }] }, change: { title: "N", due: day, phaseId: id(30), done: true } },
  {
    adapter: byType("PROJECT_RISK"),
    table: "projectRisks",
    rows: { projects: [projectRow], projectRisks: [{ id: id(32), projectId: id(1), seq: 1, kind: "risk", title: "R", severity: "medium", status: "open", ownerId: "me", raisedById: "me", raisedAt: AT, ...bits }] },
    change: { title: "S", severity: "high", probabilityPercent: 80, mitigation: "m", description: "d", checklist: [{ id: id(33), text: "c", done: false }], status: "closed" },
    data: { createdAt: AT, code: "R-01" },
  },
  { adapter: byType("PROJECT_DOCUMENT"), table: "projectDocuments", rows: { projects: [projectRow], projectDocuments: [{ id: id(34), projectId: id(1), title: "D", body: "a", createdAt: AT, retiredAt: null, version: 1, ...bits }] }, change: { title: "E", body: "b" } },
  { adapter: byType("PROJECT_GOAL"), table: "projectGoals", rows: { projects: [projectRow], projectGoals: [{ id: id(35), projectId: id(1), createdAt: 1, title: "G", horizon: "SHORT_TERM", description: null, status: "ACTIVE", progress: 0, milestoneId: null, ...bits }] }, change: { title: "H", description: "d", status: "COMPLETED", progress: 50 } },
];

const account2: Row = { ...account, id: id(75), name: "Bank", createdAt: 2 };
const category: Row = { id: id(71), name: "Food", kind: "EXPENSE", position: 0, archived: false, createdAt: 1, ...bits };
const category2: Row = { ...category, id: id(76), name: "Fun", position: 1 };
const txRows = { financeAccounts: [account, account2], financeCategories: [category, category2], financeTransactions: [{ id: id(77), kind: "expense", amountRial: "100", amountToman: 10, category: "food", title: "Lunch", day, time: "12:00", accountId: id(70), categoryId: id(71), createdAt: 1, ...bits }] };
const txData = (fields: Row) => ({ type: fields.type, effect: "POSTED", state: "POSTED", occurredAt: fields.occurredAt ?? AT, billId: null, postings: (fields.postings as Row[]).map((p, n) => ({ ...p, id: id(90 + n), scale: 0 })), exchangeRate: null });
const posting = (accountId: unknown, amount: string, role: string, categoryId: unknown = null): Row => ({ id: id(78), accountId, currency: "IRR", scale: 0, amount, role, categoryId });
const ledgerRow: Row = { id: id(79), type: "EXPENSE", occurredAt: AT, localDate: day, timezone: "Asia/Tehran", note: null, sourceCaptureId: null, postings: [posting(id(70), "-5", "EXPENSE", id(71))], exchangeRate: null, createdAt: 1, ...bits };
const billRows = { financeAccounts: [account], financeBills: [{ id: id(80), name: "Rent", kind: "expense", amount: "100", currency: "IRR", dueDay: day, repeat: null, archived: false, effectiveFrom: day, accountId: id(70), timezone: "Asia/Tehran", ...bits }], financeBillVersions: [{ id: `${id(80)}:1`, billId: id(80), seq: 1, effectiveFrom: day, current: true, name: "Rent", amount: "100", currency: "IRR", dueDay: day, repeat: null, archived: false }] };

const phaseRow: Row = { id: id(30), projectId: id(1), name: "A", start: null, end: null, position: 0, ...bits };
const pTask = (n: number, extra: Row = {}): Row => ({ id: id(n), projectId: id(1), title: "T", statusId: seedWorkflow("blank", AT).statuses[0]!.id, phaseId: null, milestoneId: null, assignees: [], priority: null, due: null, start: null, estimateHours: null, order: 0, createdAt: AT, modifiedAt: AT, ...bits, ...extra });
const inProject = { projects: [projectRow], projectWorkflows: [{ projectId: id(1), ...bits, workflow: seedWorkflow("blank", AT) }] };

CASES.push(
  {
    adapter: byType("FINANCE_TRANSACTION"),
    table: "financeTransactions",
    rows: txRows,
    change: {},
    created: { kind: "income", amountRial: "250", day: "2026-10-06", time: "13:00", title: "Dinner", note: "n", accountId: id(75), categoryId: id(76) },
    data: txData,
  },
  {
    adapter: byType("FINANCE_TRANSACTION"),
    table: "financeLedger",
    rows: { ...txRows, financeTransactions: [], financeLedger: [ledgerRow] },
    change: {},
    created: { type: "ADJUSTMENT", occurredAt: "2026-10-04T08:00:00.000Z", localDate: "2026-10-04", timezone: "Europe/London", note: "n", postings: [posting(id(70), "-7", "EXPENSE", id(71))] },
    data: txData,
  },
  { adapter: byType("FINANCE_BILL"), table: "financeBillVersions", localId: id(80), rows: billRows, change: { name: "Water", amount: "200", dueDay: "2026-10-09", archived: true, effectiveFrom: "2026-10-07", repeat: { frequency: "monthly", interval: 1, weekdays: [], until: null, count: null } }, data: { timezone: "Asia/Tehran" } },
  { adapter: byType("PROJECT_TASK"), table: "projectTasks", rows: { ...inProject, projectPhases: [phaseRow], projectMilestones: [{ id: id(31), projectId: id(1), title: "M", due: null, phaseId: null, done: false, ...bits }], projectTasks: [pTask(40)] }, change: { title: "U", priority: "high", estimateHours: 2, order: 3, due: day, start: day, statusId: seedWorkflow("blank", AT).statuses.at(-1)!.id, milestoneId: id(31) }, data: (fields) => ({ projectId: id(1), sectionId: null, milestoneId: fields.milestoneId, position: fields.position }) },
  { adapter: byType("PROJECT_CHECKLIST"), table: "projectTaskChecklists", rows: { ...inProject, projectTasks: [pTask(40)], projectTaskChecklists: [{ id: id(40), projectId: id(1), items: [], ...bits }] }, change: { items: [{ id: id(41), title: "s", completed: true }] } },
  { adapter: byType("PROJECT_COMMENT"), table: "projectTaskComments", rows: { ...inProject, projectTasks: [pTask(40)], projectTaskComments: [{ id: id(42), projectId: id(1), taskId: id(40), authorId: "me", at: AT, body: "a", versions: [], ...bits }] }, change: { body: "b" }, data: { createdAt: AT } },
  { adapter: byType("PROJECT_WORK_LOG"), table: "projectTaskWorkLogs", rows: { ...inProject, projectTasks: [pTask(40)], projectTaskWorkLogs: [{ id: id(43), projectId: id(1), taskId: id(40), startedAt: "2026-10-05T05:00:00.000Z", endedAt: "2026-10-05T06:00:00.000Z", seconds: 3600, voided: false, ...bits }] }, change: { voided: true }, created: { startedAt: "2026-10-05T04:00:00.000Z", endedAt: "2026-10-05T07:00:00.000Z" } },
  { adapter: byType("PROJECT_DEPENDENCY"), table: "projectTaskDeps", rows: { ...inProject, projectTasks: [pTask(40), pTask(44), pTask(45)], projectTaskDeps: [{ id: id(46), projectId: id(1), predecessorId: id(40), successorId: id(44), type: "FS", lagDays: 0, ...bits }] }, change: { lagDays: 2 }, created: { predecessorId: id(45), successorId: id(45), type: "SS" } },
);

// What only this client has of a Project record travels as PROJECT_EXTRA.
const extraCase = (kind: string, target: number, table: string, rows: Record<string, Row[]>, change: Row): Case => ({ adapter: byType("PROJECT_EXTRA"), table, localId: `${kind}:${id(target)}`, rows, change });
const doneTask = pTask(40, { statusId: seedWorkflow("blank", AT).statuses.find((s) => s.category === "done")!.id });
const riskRow: Row = { id: id(32), projectId: id(1), seq: 1, kind: "risk", title: "R", severity: "medium", status: "open", ownerId: "me", raisedById: "me", raisedAt: AT, checklist: [{ id: id(33), text: "c", done: false }], ...bits };
const fieldRow: Row = { id: id(52), projectId: id(1), position: 0, field: { id: id(52), name: "F", type: "text", appliesTo: ["tasks"], required: false }, ...bits };
const milestoneRow: Row = { id: id(31), projectId: id(1), title: "M", due: null, phaseId: null, done: false, ...bits };
const later = "2026-09-01T00:00:00.000Z";
const withWorkflow = seedWorkflow("blank", AT);
CASES.push(
  extraCase("PROJECT", 1, "projects", { projects: [projectRow] }, { health: "at-risk", initials: "XY", template: "kanban", capacityHours: 12, createdAt: Date.parse(later), lifecycleAt: later }),
  extraCase("TASK", 40, "projectTasks", { ...inProject, projectTasks: [doneTask] }, { createdAt: later, startedAt: later, completedAt: later }),
  extraCase("TASK", 40, "projectTaskDetails", { ...inProject, projectTasks: [pTask(40)], projectTaskDetails: [{ id: id(40), projectId: id(1), subtasks: [], showInCalendar: true, ...bits }] }, { showInCalendar: false }),
  extraCase("COMMENT", 42, "projectTaskComments", { ...inProject, projectTasks: [pTask(40)], projectTaskComments: [{ id: id(42), projectId: id(1), taskId: id(40), authorId: "me", at: AT, body: "a", versions: [], ...bits }] }, { at: later }),
  extraCase("COMMENT", 53, "projectRiskComments", { projects: [projectRow], projectRiskComments: [{ id: id(53), projectId: id(1), riskId: id(32), authorId: "me", at: AT, body: "a", ...bits }] }, { at: later }),
  extraCase("DOCUMENT", 34, "projectDocuments", { projects: [projectRow], projectDocuments: [{ id: id(34), projectId: id(1), title: "D", body: "a", createdAt: AT, retiredAt: null, version: 1, ...bits }] }, { createdAt: later }),
  extraCase("GOAL", 35, "projectGoals", { projects: [projectRow], projectGoals: [{ id: id(35), projectId: id(1), createdAt: 1, title: "G", horizon: "SHORT_TERM", description: null, status: "ACTIVE", progress: 0, milestoneId: null, ...bits }] }, { createdAt: Date.parse(later) }),
  extraCase("RISK", 32, "projectRisks", { ...inProject, projectTasks: [pTask(40)], projectMilestones: [milestoneRow], projectRisks: [riskRow] }, {
    status: "watching", reviewBy: day, trigger: "t", milestoneId: id(31), taskIds: [id(40)], raisedAt: later,
  }),
  ...([{ person: { id: "me", name: "Me", initials: "ME" } }, { doneOn: day }, { due: day }, { taskId: id(40) }] as Row[]).map((extra) =>
    extraCase("RISK", 32, "projectRisks", { ...inProject, projectTasks: [pTask(40)], projectRisks: [riskRow] }, { checklist: [{ id: id(33), text: "c", done: false, ...extra }] })),
  extraCase("FIELD", 52, "projectFields", { projects: [projectRow], projectFields: [fieldRow] }, { position: 3 }),
  ...([{ required: true }, { appliesTo: ["tasks", "risks"] }, { type: "url" }] as Row[]).map((change) =>
    extraCase("FIELD", 52, "projectFields", { projects: [projectRow], projectFields: [fieldRow] }, { field: { ...(fieldRow.field as Row), ...change } })),
  ...([{ wipLimits: { [withWorkflow.statuses[0]!.id]: 3 } }, { transitionRoles: { [withWorkflow.statuses[0]!.id]: "manager" } }] as Row[]).map((change) =>
    extraCase("WORKFLOW", 1, "projectWorkflows", { ...inProject, syncIds: withWorkflow.statuses.map((status, n) => ({ key: `PROJECT_STATUS|${id(1)}/${status.id}`, server: `PROJECT_STATUS|${id(80 + n)}` })).concat({ key: `PROJECT_WORKFLOW|board:${id(1)}`, server: `PROJECT_WORKFLOW|${id(89)}` }) }, { workflow: { ...withWorkflow, ...change } })),
  {
    adapter: byType("PROJECT_ALLOCATION"),
    table: "projectAllocations",
    rows: {
      ...inProject, projectTasks: [pTask(40)], projectAllocations: [{ id: id(54), projectId: id(1), taskId: id(40), personId: "me", date: day, plannedMinutes: 30, ...bits }],
      syncRecords: [{ key: `PROJECT_TASK_ASSIGNMENT|${id(55)}`, localKey: `PROJECT_TASK_ASSIGNMENT|assign:${id(40)}`, type: "PROJECT_TASK_ASSIGNMENT", id: id(55), localId: `assign:${id(40)}`, scope: "", rev: 1, base: null, baseData: { endedAt: null }, deleted: false, gen: 0, planned: 0 }],
      syncIds: [{ key: `PROJECT_TASK_ASSIGNMENT|assign:${id(40)}`, server: `PROJECT_TASK_ASSIGNMENT|${id(55)}` }],
    },
    change: { date: "2026-10-07", plannedMinutes: 90 },
    data: { assignmentId: id(55), taskId: id(40), member: { accessId: "x" } },
  },
);

const budgetRow: Row = { id: id(72), name: "B", currency: "IRR", scale: 0, limit: "100", categoryId: null, period: "MONTHLY", timezone: "Asia/Tehran", calendar: "JALALI", firstDayOfWeek: 6, archived: false, createdAt: 1, ...bits };
const reviewRow: Row = { id: id(50), goalId: id(3), kind: "REVIEW", reflection: "a", percentage: "0.00", goalRevision: 1, targetText: null, createdAt: AT, ...bits };
const goalRow = (n: number): Row => ({ id: id(n), title: "Goal", progress: 0, status: "on-track", nextStep: null, nextStepDay: null, lifecycle: "active", order: 1, ...bits });

CASES.push(
  {
    adapter: byType("FINANCE_BUDGET_PERIOD"),
    table: "financeBudgetPeriods",
    rows: { financeBudgetDefs: [budgetRow], financeBudgetPeriods: [{ id: id(51), budgetId: id(72), startDate: "2026-09-23", endDate: "2026-10-22", currency: "IRR", scale: 0, limit: "100", categoryId: null, timezone: "Asia/Tehran", calendar: "JALALI", firstDayOfWeek: 6, createdAt: 1, ...bits }] },
    change: { limit: "300" },
    created: { startDate: "2026-10-23" },
  },
  { adapter: goalReviewAdapter, table: "captureGoalLog", rows: { captureGoals: [goalRow(3)], captureGoalLog: [reviewRow] }, change: {}, created: { reflection: "b" }, data: { kind: "REVIEW" } },
);

/** One CLIENT_RECORD: read here, sent as a new record, written on the other device, read there the same. */
async function travels(from: AnyAdapter, to: AnyAdapter, mine: LocalDb, other: LocalDb, localId: string): Promise<Row> {
  const local = await inside(mine, from, () => from.read(createAdapterCtx(mine, Date.now), localId));
  const next = local?.fields as Row;
  expect(next, `${localId} is read`).toBeTruthy();
  const command = await inside(mine, from, () => from.command(createAdapterCtx(mine, Date.now), { localId, id: id(66), desired: next, server: null, serverData: null, rev: 0, serverDeleted: false }));
  expect(command?.operation, `${localId} is sent`).toBe("CLIENT_RECORD_PUT");
  const body = command!.body as { kind: string; key: string; slot?: string; value: Row };
  const data = { ...body, slot: body.slot ?? "" };
  const fields = await inside(other, to, () => to.toFields(createAdapterCtx(other, Date.now), data));
  const arrivedAs = await inside(other, to, () => to.localIdOf!(createAdapterCtx(other, Date.now), id(66), data));
  await inside(other, to, () => to.write(createAdapterCtx(other, Date.now), { localId: arrivedAs!, fields: fields as never, data, scopeId: "" }));
  const there = (await inside(other, to, () => to.read(createAdapterCtx(other, Date.now), arrivedAs!)))?.fields as Row;
  expect(canonical(there), `${localId} arrives`).toBe(canonical(next));
  return next;
}
// Private records (CLIENT_RECORD): one case per field, each on the record that carries it.
const taskRecords = createClientRecordAdapter(taskRecordKinds) as AnyAdapter;
for (const [kind, field, value, slot] of [
  ["TASK", "area", { id: "health", name: "Health" }, ""],
  ["TASK", "project", "Side", ""],
  ["TASK", "order", 7, ""],
  ["TASK", "createdAt", "2026-09-01T00:00:00.000Z", ""],
  ["TASK", "completedAt", "2026-10-02T00:00:00.000Z", ""],
  ["TASK_NOTE", "notes", [{ id: "n1", body: "note", createdAt: AT }], "n1"],
  ["TASK_ACTIVITY", "activity", [{ id: "a1", at: AT, kind: "completed" }], "a1"],
  ["TASK_LINK", "links", [{ id: "l1", kind: "url", label: "u", url: "https://example.test" }], "l1"],
] as [string, string, unknown, string][])
  CASES.push({ adapter: taskRecords, table: "tasks", localId: `${kind}/${id(10)}${slot ? `/${slot}` : ""}`, rows: { tasks: [taskRow(10, field === "completedAt" ? { status: "done", done: 1 } : {})] }, change: { [field]: value } });

const planRecords = createClientRecordAdapter(planRecordKinds) as AnyAdapter;
const blockRow: Row = { id: id(17), title: "Block", start: "2026-10-05T05:30:00.000Z", end: "2026-10-05T06:30:00.000Z", scope: "personal", kind: "event", calendarKind: "TIME_BLOCK", ...bits };
const projectWork: Record<string, Row[]> = { projects: [{ id: id(1), name: "P", ...bits }], projectTasks: [{ id: id(40), projectId: id(1), title: "T", ...bits }] };
for (const change of [{ energy: "low" }, { done: true }, { kind: "break" }, { taskId: id(40) }] as Row[])
  CASES.push({ adapter: planRecords, table: "planBlocks", localId: `BLOCK/${id(17)}`, rows: { planBlocks: [blockRow], ...projectWork }, change });
CASES.push(
  { adapter: planRecords, table: "planDays", localId: `DAY/${day}`, rows: { planDays: [{ date: day, id: id(15), createdAt: 1, items: [], ...bits }], ...projectWork }, change: { items: [{ id: id(16), taskId: id(40), selectedTaskRevision: 1, plannedMinutes: 30, createdAt: 1, ...bits }] } },
  { adapter: planRecords, table: "planPriorities", localId: `DAY/${day}`, rows: { planPriorities: [{ day, refs: [], ...bits }], ...projectWork }, change: { refs: [{ kind: "task", id: id(40) }] } },
);

// Capture: the sorting itself travels with the item, the rest with its private record.
const captureRecords = createClientRecordAdapter(captureRecordKinds) as AnyAdapter;
const inboxRow: Row = { id: id(19), text: "a", source: "quick-add", capturedAt: AT, state: "untriaged", seq: 1, ...bits };
for (const change of [{ capturedAt: "2026-09-01T00:00:00.000Z" }, { audioSeconds: 12 }, { destinationDay: "2026-10-06" }, { processedTo: "journal" }] as Row[])
  CASES.push({ adapter: captureRecords, table: "captureInbox", localId: `CAPTURE/${id(19)}`, rows: { captureInbox: [{ ...inboxRow, state: "processed" }] }, change });

const goalRecords = createClientRecordAdapter(goalRecordKinds) as AnyAdapter;
const metric = (n: number): Row => ({ id: id(n), title: "km", unit: "km", baseline: "0", target: "10", current: "1", contributes: true, weight: "1", createdAt: AT, updatedAt: AT });
const stored: Row = { id: id(3), title: "Goal", progress: 0, status: "on-track", nextStep: null, nextStepDay: null, lifecycle: "completed", order: 1, managed: true, milestones: [{ id: id(4), title: "m", dueDay: null, doneDay: "2026-10-02" }], metrics: [metric(5), metric(6)], ...bits };
const link = { sourceRevision: 1, createdAt: AT, updatedAt: AT, weight: "1", contributes: false };
const goalRecordRows: Record<string, Row[]> = { captureGoals: [{ ...stored, taskLinks: { [id(40)]: link } }], tasks: [taskRow(40, { scope: id(1), projectTaskId: id(40), goalId: id(3) })], ...projectWork };
for (const change of [
  { order: 5 },
  { completedDay: "2026-10-03" },
  { milestones: [{ id: id(4), title: "m", dueDay: null, doneDay: "2026-10-04", nextAction: "call" }] },
  { metrics: [metric(5), { ...metric(6), primary: true }] },
  { taskLinks: { [id(40)]: { ...link, weight: "3", contributes: true } } },
] as Row[])
  CASES.push({ adapter: goalRecords, table: "captureGoals", localId: `GOAL/${id(3)}`, rows: goalRecordRows, change });
CASES.push({
  adapter: goalRecords,
  table: "captureGoalLog",
  localId: `GOAL_LOG/${id(3)}/${id(52)}`,
  rows: { captureGoals: [stored], captureGoalLog: [{ id: id(52), goalId: id(3), kind: "SNAPSHOT", reflection: null, percentage: "10.00", goalRevision: 1, targetText: null, createdAt: AT, ...bits }] },
  change: {},
  created: { kind: "TARGET", percentage: "20.00", goalRevision: 2, sources: [{ id: "s", sourceId: id(4), kind: "MILESTONE", weight: 1, raw: 1, numerator: 1, denominator: 1 }], targetText: "aim", createdAt: "2026-09-01T00:00:00.000Z", reflection: "r" },
});

/** Table-level fields that travel inside a nested object are proven through that object. */
const proven = new Set<string>();

async function device(spec: Case, change: Row, without = false): Promise<{ db: LocalDb; localId: string; primary: string }> {
  const db = await open();
  for (const [table, rows] of Object.entries(spec.rows)) if (rows.length) await db.table(table).bulkPut(structuredClone(rows));
  const primary = db.table(spec.table).schema.primKey.keyPath as string;
  const target = spec.rows[spec.table]!.at(spec.table === "tasks" ? 0 : -1)!;
  const row = { ...structuredClone(target), ...structuredClone(change) };
  if (without) await db.table(spec.table).delete(target[primary] as string);
  else await db.table(spec.table).put(row);
  return { db, localId: spec.localId ?? String(target[primary]), primary: String(target[primary]) };
}

const inside = <T>(db: LocalDb, adapter: AnyAdapter, work: () => Promise<T> | T): Promise<T> =>
  db.transaction("rw", [...new Set([...adapter.tables, "syncIds", "syncRecords", "syncOps", "outbox"])].map((name) => db.table(name)), async () => await work());

describe("synced fields travel", () => {
  for (const spec of CASES) {
    const all: [string, unknown, boolean][] = [...Object.entries(spec.change).map(([k, v]): [string, unknown, boolean] => [k, v, false]), ...Object.entries(spec.created ?? {}).map(([k, v]): [string, unknown, boolean] => [k, v, true])];
    for (const [field, value, created] of all) {
      it(`${spec.adapter.type} ${spec.table}.${field}${created ? " (new record)" : ""}`, async () => {
        const before = await device(spec, {});
        const after = await device(spec, { [field]: value });
        const read = async (at: typeof before) => (await inside(at.db, spec.adapter, () => spec.adapter.read(createAdapterCtx(at.db, Date.now), at.localId)))?.fields as Row;
        const old = await read(before);
        const next = await read(after);
        expect(canonical(next), "the change is read").not.toBe(canonical(old));

        const data = (fields: Row) => ({ ...stamp, ...(typeof spec.data === "function" ? spec.data(fields) : spec.data) });
        // The other device still has the old row (or, for a new record, none); the server's answer is written there.
        const other = created ? await device(spec, {}, true) : before;
        const ctx = createAdapterCtx(other.db, Date.now);
        const serverId = await inside(other.db, spec.adapter, () => ctx.serverId(spec.adapter.type, other.localId));
        const sender = createAdapterCtx(after.db, Date.now);
        const command = await inside(after.db, spec.adapter, () =>
          spec.adapter.command(sender, { localId: after.localId, id: serverId, desired: next, server: created ? null : old, serverData: created ? null : data(old), rev: created ? 0 : 1, serverDeleted: false }),
        );
        expect(command, "the change is sent").toBeTruthy();

        await inside(other.db, spec.adapter, () => spec.adapter.write(ctx, { localId: other.localId, fields: next, data: data(next), scopeId: "" }));
        expect(canonical(await read(other)), "the change arrives").toBe(canonical(next));
        expect((await unregistered(other.db)).unknown).toEqual([]);
        proven.add(`${spec.table}.${field}`);
        // A nested value is proven only when its own value changed and arrived on the other device.
        const rows = await Promise.all([(await device(spec, {})).db, after.db, other.db].map(async (db) => (await db.table(spec.table).get(after.primary)) as Row | undefined));
        for (const [path, map] of Object.entries(NESTED_COVERAGE)) {
          if (!path.startsWith(`${spec.table}.`)) continue;
          for (const [name, entry] of Object.entries(map)) {
            if (entry.status !== "synced") continue;
            const [a, b, c] = rows.map((row) => canonical(nestedValues(row, spec.table, path, name)));
            if (a !== b && b === c) proven.add(`${path}.${name}`);
          }
        }
      });
    }
  }

  it("PROJECT_COMMENT_VERSION and PROJECT_ALLOCATION from the server", async () => {
    const other = await open();
    await other.table("projects").put(projectRow);
    await other.table("projectWorkflows").put({ projectId: id(1), ...bits, workflow: seedWorkflow("blank", AT) });
    await other.table("projectTasks").put(pTask(40));
    await other.table("projectTaskComments").put({ id: id(42), projectId: id(1), taskId: id(40), authorId: "me", at: AT, body: "b", versions: [], ...bits });
    const ctx = createAdapterCtx(other, Date.now);
    const versions = byType("PROJECT_COMMENT_VERSION");
    for (const [revision, body] of [[1, "a"], [2, "b"]] as const) {
      await inside(other, versions, () => versions.write(ctx, { localId: id(60 + revision), fields: {}, data: { commentId: id(42), revision, body, createdAt: AT }, scopeId: "" }));
    }
    expect(((await other.table("projectTaskComments").get(id(42))) as { versions: Row[] }).versions.map((v) => [v.revision, v.body])).toEqual([[1, "a"], [2, "b"]]);
    proven.add("projectTaskComments.versions");
    const assignments = byType("PROJECT_TASK_ASSIGNMENT");
    await other.table("syncRecords").put({ key: `PROJECT_TASK_ASSIGNMENT|${id(55)}`, localKey: `PROJECT_TASK_ASSIGNMENT|${id(55)}`, type: assignments.type, id: id(55), localId: id(55), scope: "", rev: 1, base: null, baseData: { endedAt: null }, deleted: false, gen: 0, planned: 0 });
    const allocation = byType("PROJECT_ALLOCATION");
    await inside(other, allocation, () => allocation.write(ctx, { localId: id(54), fields: { date: day, timezone: "Asia/Tehran", plannedMinutes: 45 }, data: { assignmentId: id(55), taskId: id(40), member: { accessId: "x" } }, scopeId: "" }));
    expect(await other.table("projectAllocations").get(id(54))).toMatchObject({ projectId: id(1), taskId: id(40), date: day, plannedMinutes: 45 });
    proven.add("projectAllocations.taskId");
  });

  // One record per habit and day: its own shape, so its own cases.
  for (const [field, family, value, target] of [
    ["doneDays", "LOG", [day], null],
    ["skippedDays", "SKIP", [day], null],
    ["restDays", "REST", [day], null],
    ["amounts", "LOG", { [day]: 3 }, { amount: 8, unit: "count" }],
  ] as const) {
    it(`HABIT_ENTRY habits.${field}`, async () => {
      const habit: Row = { id: id(23), title: "H", pinned: false, doneDays: [], restWeekdays: [], startDay: "2026-10-01", rank: 0, reminderArmedAt: 0, target, ...bits };
      const agreed = { title: "H", icon: "default", area: null, restWeekdays: [], targetAmount: target ? "8" : null, unit: target ? "COUNT" : null, unitLabel: null, startDay: "2026-10-01", archived: false, timeOfDay: "anytime", preferredTime: null, reminder: null };
      const record = { key: `HABIT|${id(23)}`, localKey: `HABIT|${id(23)}`, type: "HABIT", id: id(23), localId: id(23), scope: "", rev: 1, base: agreed, baseData: null, deleted: false, gen: 0, planned: 0 };
      const localId = `${id(23)}|${day}|${family}`;
      const [mine, other] = [await open(), await open()];
      for (const db of [mine, other]) {
        await db.table("habits").put(habit);
        await db.table("syncRecords").put(record);
      }
      await mine.table("habits").put({ ...habit, [field]: value });
      const read = (db: LocalDb) => inside(db, habitEntryAdapter, () => habitEntryAdapter.read(createAdapterCtx(db, Date.now), localId));
      const next = (await read(mine))?.fields as Row;
      expect(next, "the change is read").toBeTruthy();
      expect(await read(other)).toBeNull();
      const command = await inside(mine, habitEntryAdapter, () => habitEntryAdapter.command(createAdapterCtx(mine, Date.now), { localId, id: id(60), desired: next as never, server: null, serverData: null, rev: 0, serverDeleted: false }));
      expect(command, "the change is sent").toBeTruthy();
      await inside(other, habitEntryAdapter, () => habitEntryAdapter.write(createAdapterCtx(other, Date.now), { localId, fields: next as never, data: {}, scopeId: "" }));
      expect(((await other.table("habits").get(id(23))) as Row)[field]).toEqual(value);
      proven.add(`habits.${field}`);
    });
  }

  // Sent only with the create and kept from the server's record, so it is no part of the merged fields.
  it("JOURNAL notesJournalRecords.timezone", async () => {
    const row: Row = { id: id(28), day, createdAt: AT, recordedAt: AT, deleted: false, title: "a", content: "a", timezone: "Europe/London", ...bits };
    const [mine, other] = [await open(), await open()];
    await mine.table("notesJournalRecords").put(row);
    const ctx = createAdapterCtx(mine, Date.now);
    const next = (await inside(mine, journalAdapter, () => journalAdapter.read(ctx, id(28))))!.fields!;
    const command = await inside(mine, journalAdapter, () => journalAdapter.command(ctx, { localId: id(28), id: id(60), desired: next, server: null, serverData: null, rev: 0, serverDeleted: false }));
    expect((command!.body as Row).timezone).toBe("Europe/London");
    await inside(other, journalAdapter, () => journalAdapter.write(createAdapterCtx(other, Date.now), { localId: id(28), fields: next, data: { ...stamp, timezone: "Europe/London" }, scopeId: "" }));
    expect(((await other.table("notesJournalRecords").get(id(28))) as Row).timezone).toBe("Europe/London");
    proven.add("notesJournalRecords.timezone");
  });

  // The link travels in the command itself (FINANCE_TX_FROM_CAPTURE), not in the merged fields.
  it("FINANCE_TRANSACTION sourceCaptureId", async () => {
    const adapter = byType("FINANCE_TRANSACTION");
    const capture = id(61);
    for (const [table, row, state] of [
      ["financeTransactions", { ...txRows.financeTransactions[0], sourceCaptureId: capture }, "POSTED"],
      ["financeLedger", { ...ledgerRow, sourceCaptureId: capture }, "POSTED"],
      ["financeTxHistory", { ...txRows.financeTransactions[0], sourceCaptureId: capture, effect: "POSTED", state: "REVERSED", rootId: id(77) }, "REVERSED"],
    ] as [string, Row, string][]) {
      const [mine, other] = [await open(), await open()];
      for (const db of [mine, other]) {
        await db.table("financeAccounts").bulkPut([account, account2]);
        await db.table("financeCategories").bulkPut([category, category2]);
      }
      await mine.table(table).put(row);
      await mine.table("captureInbox").put({ id: capture, text: "a", source: "quick-add", capturedAt: AT, state: "processed", seq: 1, ...bits });
      await mine.table("syncRecords").put({ key: `CAPTURE|${capture}`, localKey: `CAPTURE|${capture}`, type: "CAPTURE", id: capture, localId: capture, scope: "", rev: 2, base: {}, baseData: { state: "INBOX", type: "EXPENSE" }, deleted: false, gen: 0, planned: 0 });
      const ctx = createAdapterCtx(mine, Date.now);
      const next = (await inside(mine, adapter, () => adapter.read(ctx, String(row.id))))!.fields as Row;
      const command = await inside(mine, adapter, () => adapter.command(ctx, { localId: String(row.id), id: id(60), desired: next, server: null, serverData: null, rev: 0, serverDeleted: false }));
      expect([command!.operation, command!.parentId, command!.baseRevision]).toEqual(["FINANCE_TX_FROM_CAPTURE", capture, 2]);
      expect(next.state).toBe(state);
      await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId: String(row.id), fields: next, data: { ...stamp, ...txData(next), sourceCaptureId: capture }, scopeId: "" }));
      expect(((await other.table(table).get(String(row.id))) as Row).sourceCaptureId).toBe(capture);
      proven.add(`${table}.sourceCaptureId`);
    }
  });

  // Browser storage, not a table: read, sent, and written into the other device's storage.
  it.each([
    ["SETTINGS", "planexa.local.prefs", { locale: "fa", calendar: "jalali" }, { locale: "en", calendar: "gregorian" }, { locale: "en", preferredCalendar: "GREGORIAN" }],
    ["FOCUS_SETTINGS", "planexa.local.planner", { focus: { focusMinutes: 25 } }, { focus: { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 30, cyclesBeforeLongBreak: 6, autoStartNext: true, dailyGoalMinutes: 60 } }, null],
  ] as [string, string, Row, Row, Row | null][])("%s in browser storage", async (type, key, old, changed, serverData) => {
    const memory = () => {
      const map = new Map<string, string>([[key, JSON.stringify(old)]]);
      return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    };
    const [here, there] = [memory(), memory()];
    const adapterFor = (settings: typeof here) => createSettingsAdapters({ settings }).find((a) => a.type === type)!;
    const [mine, other] = [await open(), await open()];
    const read = async () => (await inside(mine, adapterFor(here), () => adapterFor(here).read(createAdapterCtx(mine, Date.now), "x")))?.fields as Row | undefined;
    const before = await read();
    here.setItem(key, JSON.stringify(changed));
    const next = (await read())!;
    expect(canonical(next)).not.toBe(canonical(before ?? null));
    const command = await inside(mine, adapterFor(here), () => adapterFor(here).command(createAdapterCtx(mine, Date.now), { localId: "x", id: id(60), desired: next, server: before ?? null, serverData, rev: 1, serverDeleted: false }));
    expect(command, "the change is sent").toBeTruthy();
    await inside(other, adapterFor(there), () => adapterFor(there).write(createAdapterCtx(other, Date.now), { localId: "x", fields: next, data: {}, scopeId: "" }));
    const written = JSON.parse(there.getItem(key)!) as Row;
    expect(written).toMatchObject(type === "SETTINGS" ? changed : { focus: (changed as { focus: Row }).focus });
  });

  // Sorting is one command: the state and the destination travel together.
  it.each([
    ["task", "taskId", "TASK", "targetTaskId", "tasks", taskRow(10)],
    ["note", "destinationId", "NOTE", "targetNoteId", "notesNotes", { id: id(27) }],
  ] as [string, string, string, string, string, Row][])("CAPTURE sorted into a %s", async (kind, field, to, column, table, target) => {
    const row: Row = { id: id(19), text: "a", source: "quick-add", capturedAt: AT, state: "untriaged", seq: 1, ...bits };
    const [mine, other] = [await open(), await open()];
    for (const db of [mine, other]) {
      await db.table(table).put(structuredClone(target));
      await db.table("captureInbox").put(row);
    }
    const read = async () => (await inside(mine, textCaptureAdapter, () => textCaptureAdapter.read(createAdapterCtx(mine, Date.now), id(19))))!.fields!;
    const before = await read();
    await mine.table("captureInbox").put({ ...row, state: "processed", processedTo: kind, [field]: target.id });
    const next = await read();
    const command = await inside(mine, textCaptureAdapter, () => textCaptureAdapter.command(createAdapterCtx(mine, Date.now), { localId: id(19), id: id(19), desired: next, server: before, serverData: null, rev: 1, serverDeleted: false }));
    expect([command!.operation, command!.body]).toEqual(["CAPTURE_TRIAGE", { to, targetId: target.id }]);
    await inside(other, textCaptureAdapter, () => textCaptureAdapter.write(createAdapterCtx(other, Date.now), { localId: id(19), fields: next, data: { state: "TRIAGED", [column]: target.id }, scopeId: "" }));
    expect(await other.table("captureInbox").get(id(19))).toMatchObject({ state: "processed", processedTo: kind, [field]: target.id });
    for (const name of ["state", field]) proven.add(`captureInbox.${name}`);
  });

  // Pull only: what arrives on the other device is the proof.
  it("PROJECT_RISK_HISTORY from a server event", async () => {
    const adapter = byType("PROJECT_RISK_HISTORY");
    const other = await open();
    await other.table("projects").put(projectRow);
    await other.table("projectRisks").put({ id: id(32), projectId: id(1), seq: 1, kind: "risk", title: "R", severity: "high", status: "open", ownerId: "me", raisedById: "me", raisedAt: AT, ...bits });
    const data = { itemId: id(32), actorId: id(62), createdAt: AT, before: { severity: "MEDIUM", probability: 50, status: "OPEN" }, after: { severity: "HIGH", probability: 50, status: "OPEN" } };
    await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId: id(63), fields: {}, data, scopeId: "" }));
    const rows = (await other.table("projectRiskHistory").toArray()) as Row[];
    expect(rows.map((row) => [row.riskId, row.projectId, row.field, row.from, row.to, row.at])).toEqual([[id(32), id(1), "severity", "medium", "high", AT]]);
    for (const field of ["riskId", "at", "actorId", "field", "from", "to", "projectId"]) proven.add(`projectRiskHistory.${field}`);
  });

  it("a task cancelled elsewhere gets a cancelled column, without a workflow change to send", async () => {
    const adapter = byType("PROJECT_TASK");
    const other = await open();
    await other.table("projects").put(projectRow);
    await other.table("projectWorkflows").put({ projectId: id(1), ...bits, workflow: seedWorkflow("blank", AT) });
    const fields = { title: "T", description: null, priority: "NONE", status: "CANCELED", estimatedMinutes: null, phaseId: null, milestoneId: null, position: 0, due: null, start: null, date: null, time: null };
    await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId: id(40), fields, data: { projectId: id(1) }, scopeId: "" }));
    const workflow = (await other.table("projectWorkflows").get(id(1))) as { rev: number; workflow: ReturnType<typeof seedWorkflow> };
    const task = (await other.table("projectTasks").get(id(40))) as Row;
    expect([workflow.rev, workflow.workflow.statuses.find((s) => s.id === task.statusId)?.category]).toEqual([1, "canceled"]);
    expect(((await inside(other, adapter, () => adapter.read(createAdapterCtx(other, Date.now), id(40))))!.fields as Row).status).toBe("CANCELED");
  });

  // A subtask travels as a Project task of its own, with a parent.
  it("PROJECT_TASK projectTaskDetails.subtasks", async () => {
    const adapter = byType("PROJECT_TASK");
    const [mine, other] = [await open(), await open()];
    for (const db of [mine, other]) {
      await db.table("projects").put(projectRow);
      await db.table("projectWorkflows").put({ projectId: id(1), ...bits, workflow: seedWorkflow("blank", AT) });
      await db.table("projectTasks").put(pTask(40));
    }
    await mine.table("projectTaskDetails").put({ id: id(40), projectId: id(1), subtasks: [{ id: id(64), title: "s", done: true }], showInCalendar: true, ...bits });
    const next = (await inside(mine, adapter, () => adapter.read(createAdapterCtx(mine, Date.now), id(64))))!.fields as Row;
    const command = await inside(mine, adapter, () => adapter.command(createAdapterCtx(mine, Date.now), { localId: id(64), id: id(64), desired: next, server: null, serverData: null, rev: 0, serverDeleted: false }));
    expect((command!.body as Row).parentTaskId).toBe(id(40));
    await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId: id(64), fields: next, data: { projectId: id(1) }, scopeId: "" }));
    expect(((await other.table("projectTaskDetails").get(id(40))) as Row).subtasks).toEqual([{ id: id(64), title: "s", done: true }]);
    expect(await other.table("projectTasks").get(id(64))).toBeUndefined();
    proven.add("projectTaskDetails.subtasks");
    proven.add("projectTaskDetails.projectId");
  });

  // The board is keyed apart from its Project; column ids are mapped, so it is proven on its own.
  it("PROJECT_WORKFLOW projectWorkflows.workflow", async () => {
    const adapter = byType("PROJECT_WORKFLOW");
    const board = `board:${id(1)}`;
    const [mine, other] = [await open(), await open()];
    for (const db of [mine, other]) {
      await db.table("projects").put(projectRow);
      await db.table("projectWorkflows").put({ projectId: id(1), ...bits, workflow: seedWorkflow("blank", AT) });
    }
    const changed = seedWorkflow("blank", AT);
    await mine.table("projectWorkflows").put({ projectId: id(1), ...bits, workflow: { ...changed, name: "Mine", statuses: [...changed.statuses, { id: "waiting", name: "Waiting", category: "todo" }], transitions: { ...changed.transitions, waiting: ["todo"] } } });
    const next = (await inside(mine, adapter, () => adapter.read(createAdapterCtx(mine, Date.now), board)))!.fields as Row;
    const command = await inside(mine, adapter, () => adapter.command(createAdapterCtx(mine, Date.now), { localId: board, id: id(65), desired: next, server: null, serverData: null, rev: 0, serverDeleted: false }));
    expect(command!.operation).toBe("PROJECT_WORKFLOW_CREATE");
    await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId: board, fields: next, data: {}, scopeId: "" }));
    const written = ((await other.table("projectWorkflows").get(id(1))) as { workflow: ReturnType<typeof seedWorkflow> }).workflow;
    expect(written.name).toBe("Mine");
    expect(written.statuses.map((s) => s.name).sort()).toEqual(["Done", "In progress", "To do", "Waiting"]);
    const added = written.statuses.find((s) => s.name === "Waiting")!;
    expect(written.transitions[added.id]).toEqual(["todo"]);
    for (const field of ["projectWorkflows.projectId", "projectWorkflows.workflow", "projectWorkflows.workflow.statuses", "projectWorkflows.workflow.transitions", "projectWorkflows.workflow.name"]) proven.add(field);
  });

  // Settings sections: one CLIENT_RECORD each, from one browser storage to another.
  it("CLIENT_RECORD settings sections", async () => {
    const memory = () => {
      const map = new Map<string, string>([
        ["planexa.local.planner", JSON.stringify(DEFAULT_PLANNER_SETTINGS)],
        ["planexa.local.prefs", JSON.stringify(defaultPreferences)],
      ]);
      return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    };
    const [here, there] = [memory(), memory()];
    const [mine, other] = [await open(), await open()];
    const planner = JSON.parse(here.getItem("planexa.local.planner")!) as PlannerSettings;
    const changed = {
      modules: { ...planner.modules, [Object.keys(planner.modules)[0]!]: false },
      week: { weekStartsOn: 0, workDays: [0], halfDays: [1], weekendDays: [5] },
      workHours: { start: "08:00", end: "12:00" },
      planning: { rollover: "keep", defaultDurationMinutes: 45, defaultEnergy: "high" },
      weeklyReview: { weekday: 1, time: "10:00" },
      privacy: { journalLock: true, financeLock: true },
      insights: { protectedFocus: { start: "09:00", end: "10:00" }, estimateBuffers: { design: 20 } },
    };
    here.setItem("planexa.local.planner", JSON.stringify({ ...planner, ...changed }));
    here.setItem("planexa.local.prefs", JSON.stringify({ ...defaultPreferences, digits: "latn", currency: "rial" }));
    const adapterFor = (settings: typeof here) => createClientRecordAdapter(createSettingsKinds({ settings })) as AnyAdapter;
    for (const section of [...Object.keys(changed), "digits", "currency"]) {
      await travels(adapterFor(here), adapterFor(there), mine, other, `SETTING/${section}`);
    }
    expect(JSON.parse(there.getItem("planexa.local.planner")!)).toMatchObject(changed);
    expect(JSON.parse(there.getItem("planexa.local.prefs")!)).toMatchObject({ digits: "latn", currency: "rial" });
  });

  // Fields that travel as CLIENT_RECORD: the other device has the record itself, without them.
  const projectRows = { projectTasks: [pTask(40)] };
  const reminderRow: Row = { id: id(25), title: "R", body: null, taskId: null, schedule: { kind: "at", at: "2027-01-01T09:00:00.000Z" }, channels: ["inApp"], urgent: false, state: "active", nextAt: null, armedAt: 0, ...bits };
  const noteRow: Row = { id: id(27), ...bits, note: { id: id(27), title: "N", content: { format: "MARKDOWN", version: 1, content: "a" }, folderId: null, taskId: null, goalId: null, state: "ACTIVE", revisionId: "x", createdAt: AT } };
  const dayRow: Row = { id: day, ...bits, entry: { day, mood: 3, energy: null, checkedInAt: AT, wentWell: "", text: "a", prompts: [], tags: [], updatedAt: AT } };
  const recordRow: Row = { id: id(28), day, createdAt: AT, recordedAt: AT, deleted: false, title: "a", content: "a", timezone: "Asia/Tehran", ...bits };
  const later = "2026-09-01T03:00:00.000Z";
  const habitRow: Row = { id: id(23), title: "H", pinned: false, doneDays: [], restWeekdays: [], startDay: "2026-10-01", rank: 0, reminderArmedAt: 0, target: { amount: 8, unit: "count", label: null }, ...bits };
  const routineRow: Row = { id: id(24), title: "R", habitIds: [], archived: false, schedule: null, createdAt: 1, ...bits };
  const runRow: Row = { id: `${id(24)}:${day}`, routineId: id(24), date: day, state: "RUNNING", revision: 1, scheduledAt: null, startedAt: null, completedAt: null, ...bits };

  it.each([
    ["habits", "habits", `HABIT/${id(23)}`, habitRow, { pinned: true, rank: 7, startDay: "2026-10-03", target: { amount: 8, unit: "Count", label: null } }, {}, ["pinned", "rank", "startDay", "target"]],
    ["habitRoutines", "habitRoutines", `ROUTINE/${id(24)}`, routineRow, { createdAt: Date.parse(later) }, {}, ["createdAt"]],
    ["habitRoutineDays", "habitRoutineDays", `ROUTINE_RUN/${id(24)}:${day}`, runRow, { scheduledAt: later, startedAt: later, completedAt: later }, { habitRoutines: [routineRow] }, ["scheduledAt", "startedAt", "completedAt"]],
    ["habitReminders", "habitReminders", `REMINDER/${id(25)}`, reminderRow, { taskId: id(40) }, projectRows, ["taskId"]],
    ["notesNotes", "notesNotes", `NOTE/${id(27)}`, noteRow, { note: { ...(noteRow.note as Row), createdAt: later, taskId: id(40) } }, projectRows, []],
    ["notesJournal", "notesJournal", `JOURNAL/${day}`, dayRow, { entry: { ...(dayRow.entry as Row), checkedInAt: later } }, {}, []],
    ["notesJournalRecords", "notesJournalRecords", `JOURNAL/${id(28)}`, recordRow, { createdAt: later }, {}, ["createdAt"]],
  ] as [string, string, string, Row, Row, Record<string, Row[]>, string[]][])("CLIENT_RECORD %s fields", async (_name, table, localId, row, change, beside, fields) => {
    const adapter = createClientRecordAdapter([...habitKinds, ...reminderKinds, ...writingKinds]) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    for (const db of [mine, other]) {
      for (const [name, rows] of Object.entries(beside)) await db.table(name).bulkPut(structuredClone(rows));
      await db.table(table).put(structuredClone(row));
    }
    await mine.table(table).put({ ...structuredClone(row), ...structuredClone(change) });
    await travels(adapter, adapter, mine, other, localId);
    const written = (await other.table(table).get(String(row.id))) as Row;
    expect(written).toMatchObject(change);
    expect((await unregistered(other)).unknown).toEqual([]);
    for (const field of fields) proven.add(`${table}.${field}`);
    if (table === "notesNotes") for (const field of ["createdAt", "taskId"]) proven.add(`notesNotes.note.${field}`);
    if (table === "notesJournal") proven.add("notesJournal.entry.checkedInAt");
  });

  // Finance, focus and file extras.
  const entryRow: Row = { id: id(21), opId: id(22), day, days: [day], startAt: "2026-10-05T05:00:00.000Z", endAt: "2026-10-05T05:25:00.000Z", startMs: 0, endMs: 1, durationMs: 1, timezone: "Asia/Tehran", cycle: 1, taskId: null, source: "focus", ...bits };
  const fileRow: Row = { id: id(67), ownerType: "task", ownerId: id(10), folderId: null, name: "a.txt", mime: "text/plain", sizeBytes: 1, sha256: "s", version: 1, versions: [{ version: 1, blobId: "b", sizeBytes: 1, sha256: "s", mime: "text/plain", name: "a.txt", at: 1 }], scan: "not-scanned-local", createdAt: 1, ...bits };
  const folderRow2: Row = { id: id(68), projectId: id(1), name: "F", nameKey: "f", createdAt: 1, ...bits };
  const linkRow: Row = { id: `${id(10)}:${id(67)}`, taskId: id(10), fileId: id(67), attachedAt: 1, rev: 1 };
  const voiceRow: Row = { id: id(67), fileId: id(67), durationMs: 1, sampleRate: 1, createdAt: 1, updatedAt: 1, rev: 1 };
  const at = Date.parse(later);

  it.each([
    ["financeAccounts", account, {}],
    ["financeTransactions", txRows.financeTransactions[0] as Row, {}],
    ["financeLedger", ledgerRow, {}],
    ["financeBudgetDefs", budgetRow, {}],
    ["financeSavings", { id: id(73), revisionId: id(74), name: "S", currency: "IRR", scale: 0, target: "100", mode: "MANUAL", accountId: null, manualAmount: "0", archived: false, createdAt: 1, ...bits }, {}],
  ] as [string, Row, Record<string, Row[]>][])("CLIENT_RECORD %s.createdAt", async (table, row, beside) => {
    const adapter = createClientRecordAdapter(financeKinds) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    for (const db of [mine, other]) {
      for (const [name, rows] of Object.entries(beside)) await db.table(name).bulkPut(structuredClone(rows));
      await db.table(table).put(structuredClone(row));
    }
    await mine.table(table).put({ ...structuredClone(row), createdAt: at });
    await travels(adapter, adapter, mine, other, `FINANCE/${String(row.id)}`);
    expect(((await other.table(table).get(String(row.id))) as Row).createdAt).toBe(at);
    proven.add(`${table}.createdAt`);
  });

  it("CLIENT_RECORD a savings version the server never saw", async () => {
    const adapter = createClientRecordAdapter(financeKinds) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    const goal: Row = { id: id(73), revisionId: id(74), name: "S", currency: "IRR", scale: 0, target: "200", mode: "MANUAL", accountId: null, manualAmount: "0", archived: false, createdAt: 1, ...bits };
    const version: Row = { ...goal, id: id(69), goalId: id(73), revisionId: id(69), target: "100" };
    await mine.table("financeSavings").put(goal);
    await other.table("financeSavings").put(goal);
    await mine.table("financeSavingsVersions").put(version);
    await travels(adapter, adapter, mine, other, `SAVINGS_VERSION/${id(73)}/${id(69)}`);
    expect(await other.table("financeSavingsVersions").get(id(69))).toMatchObject({ goalId: id(73), target: "100", name: "S" });
  });

  it.each([
    ["timeEntry", `TIME_ENTRY/${id(21)}`, entryRow, { cycle: 3 }, {}, ["cycle"]],
    ["localFiles", `FILE/${id(67)}`, fileRow, { createdAt: at, versions: [{ ...(fileRow.versions as Row[])[0], at, note: "n", restoredFrom: 1 }] }, { tasks: [taskRow(10)] }, ["createdAt"]],
    ["localFileFolders", `FILE_FOLDER/${id(68)}`, folderRow2, { createdAt: at }, {}, ["createdAt"]],
    ["localTaskFileLinks", `TASK_FILE/${id(10)}/${id(67)}`, linkRow, { attachedAt: at }, {}, ["attachedAt"]],
  ] as [string, string, Row, Row, Record<string, Row[]>, string[]][])("CLIENT_RECORD %s fields", async (table, localId, row, change, beside, fields) => {
    const adapter = createClientRecordAdapter([...focusKinds, ...fileKinds]) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    for (const db of [mine, other]) {
      for (const [name, rows] of Object.entries(beside)) await db.table(name).bulkPut(structuredClone(rows));
      await db.table(table).put(structuredClone(row));
    }
    await mine.table(table).put({ ...structuredClone(row), ...structuredClone(change) });
    await travels(adapter, adapter, mine, other, localId);
    expect((await other.table(table).get(String(row.id))) as Row).toMatchObject(change);
    for (const field of fields) proven.add(`${table}.${field}`);
    if (table === "localFiles") for (const field of ["at", "note", "restoredFrom"]) proven.add(`localFiles.versions[].${field}`);
    if (table === "localFiles") {
      await other.table("localVoiceCaptures").put(voiceRow);
      await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId, fields: { createdAt: later, versions: null } as never, data: { value: {} }, scopeId: "" }));
      expect(((await other.table("localVoiceCaptures").get(id(67))) as Row).createdAt).toBe(at);
      proven.add("localVoiceCaptures.createdAt");
    }
  });

  it("CLIENT_RECORD count-only focus sessions", async () => {
    const adapter = createClientRecordAdapter(focusKinds) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    await mine.table("focusDay").put({ day, cycle: 2, extra: 2, ...bits });
    await inside(mine, adapter, async () => void (await focusKinds[1]!.allocate!(createAdapterCtx(mine, Date.now))));
    const ids = await inside(mine, adapter, () => adapter.listLocal(createAdapterCtx(mine, Date.now)));
    expect(ids).toHaveLength(2);
    for (const localId of ids) {
      const fields = (await inside(mine, adapter, () => adapter.read(createAdapterCtx(mine, Date.now), localId)))!.fields!;
      const command = await inside(mine, adapter, () => adapter.command(createAdapterCtx(mine, Date.now), { localId, id: id(66), desired: fields, server: null, serverData: null, rev: 0, serverDeleted: false }));
      const data = command!.body as Row;
      expect(data.value).toEqual({ count: 1 });
      await inside(other, adapter, () => adapter.write(createAdapterCtx(other, Date.now), { localId, fields, data, scopeId: "" }));
    }
    expect(((await other.table("focusDay").get(day)) as Row).extra).toBe(2);
    proven.add("focusDay.day");
    proven.add("focusDay.extra");
  });

  it("CLIENT_RECORD what a Project keeps beside the server's: activity, board draft, note time, risk line", async () => {
    const adapter = createClientRecordAdapter(projectRecordKinds) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    const project: Row = { id: id(1), name: "P", status: "active", statusNote: { text: "on plan", at: AT }, ...bits };
    const draft = { version: 2, basedOn: 1, statuses: [{ id: "todo", name: "Todo", category: "todo" }, { id: "done", name: "Done", category: "done" }], transitions: { todo: ["done"] }, approvals: { "todo>done": ["me"] } };
    const risk: Row = { id: id(42), projectId: id(1), title: "r", ...bits };
    const activity: Row = { id: id(60), projectId: id(1), at: AT, actorId: "me", kind: "status", health: "at-risk", note: "late", ...bits };
    const moved: Row = { id: id(61), projectId: id(1), at: AT, actorId: "me", kind: "moved", task: "T", status: "Done", ...bits };
    const manual: Row = { id: id(62), projectId: id(1), at: AT, actorId: "me", kind: "manual-status", from: "active", to: "completed", ...bits };
    const milestone: Row = { id: id(63), projectId: id(1), at: AT, actorId: "me", kind: "milestone", title: "M", due: day, ...bits };
    const line: Row = { id: id(64), projectId: id(1), riskId: id(42), at: AT, actorId: "me", field: "status", from: "open", to: "mitigating", ...bits };
    for (const db of [mine, other]) {
      await db.table("projects").put(structuredClone(project));
      await db.table("projectRisks").put(structuredClone(risk));
    }
    await other.table("projects").put({ ...project, statusNote: { text: "on plan", at: "2026-12-01T00:00:00.000Z" } });
    await mine.table("projectWorkflowDrafts").put({ projectId: id(1), draft, ...bits });
    for (const row of [activity, moved, manual, milestone]) await mine.table("projectActivity").put(row);
    await mine.table("projectRiskHistory").put(line);

    await travels(adapter, adapter, mine, other, `PROJECT_NOTE/${id(1)}`);
    await travels(adapter, adapter, mine, other, `PROJECT_BOARD/${id(1)}`);
    for (const row of [activity, moved, manual, milestone]) await travels(adapter, adapter, mine, other, `PROJECT_ACTIVITY_LOCAL/${id(1)}/${String(row.id)}`);
    await travels(adapter, adapter, mine, other, `PROJECT_RISK_LOCAL/${id(42)}/${id(64)}`);

    expect(((await other.table("projects").get(id(1))) as Row).statusNote).toEqual(project.statusNote);
    // Columns a board has not published keep the ids the server gave them there.
    const arrived = ((await other.table("projectWorkflowDrafts").get(id(1))) as { draft: typeof draft }).draft;
    expect([arrived.version, arrived.basedOn, arrived.statuses.map((s) => [s.name, s.category])]).toEqual([2, 1, [["Todo", "todo"], ["Done", "done"]]]);
    expect(arrived.transitions).toEqual({ [arrived.statuses[0]!.id]: [arrived.statuses[1]!.id] });
    expect(arrived.approvals).toEqual({ [`${arrived.statuses[0]!.id}>${arrived.statuses[1]!.id}`]: ["me"] });
    const strip = (row: Row) => ({ ...row, rev: 0, updatedAt: 0 });
    for (const row of [activity, moved, manual, milestone]) expect(strip((await other.table("projectActivity").get(String(row.id))) as Row)).toEqual(strip(row));
    expect(strip((await other.table("projectRiskHistory").get(id(64))) as Row)).toEqual(strip(line));
    for (const field of ["at", "actorId", "kind", "health", "note", "task", "status", "from", "to", "title", "due", "projectId"]) proven.add(`projectActivity.${field}`);
    for (const field of ["projectId", "draft"]) proven.add(`projectWorkflowDrafts.${field}`);
    for (const field of ["statuses", "transitions", "approvals"]) proven.add(`projectWorkflowDrafts.draft.${field}`);
  });

  it("CLIENT_RECORD journal history snapshots, of a day and of a freeform record", async () => {
    const adapter = createClientRecordAdapter(historyKinds) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    const entry = (text: string) => ({ day, mood: 3, energy: null, checkedInAt: AT, wentWell: "", text, prompts: [], tags: [], updatedAt: AT });
    const free = (content: string) => ({ title: "t", content, localDate: day, timezone: "Asia/Tehran", deleted: false });
    for (const db of [mine, other]) {
      await db.table("notesJournal").put({ id: day, ...bits, entry: entry("now") });
      await db.table("notesJournalRecords").put({ id: id(28), day, createdAt: AT, recordedAt: AT, deleted: false, title: "t", content: "now", timezone: "Asia/Tehran", ...bits });
    }
    const rows: Row[] = [
      { id: `${day}:1`, ref: day, rev: 1, at: 1000, deleted: false, entry: entry("first") },
      { id: `${id(28)}:1`, ref: id(28), rev: 1, at: 1000, deleted: false, free: free("first") },
    ];
    for (const row of rows) await mine.table("notesJournalRevisions").put(row);
    for (const localId of await inside(mine, adapter, () => adapter.listLocal(createAdapterCtx(mine, Date.now)))) await travels(adapter, adapter, mine, other, localId);
    for (const row of rows) expect(await other.table("notesJournalRevisions").get(String(row.id))).toEqual(row);
    for (const field of ["ref", "rev", "at", "deleted", "entry", "free"]) proven.add(`notesJournalRevisions.${field}`);
  });

  // Histories: pull only, merged after the pull; what arrives on the other device is the proof.
  const versionRecord = (type: string, n: number, data: Row) => ({ key: `${type}|${id(n)}`, localKey: `${type}|${id(n)}`, type, id: id(n), localId: id(n), scope: "", rev: 1, base: {}, baseData: data, deleted: false, gen: 0, planned: 0 });
  const run = (db: LocalDb, type: string) => historyAdapters.find((a) => a.type === type)!.prepare!(createAdapterCtx(db, Date.now), async () => {});

  it("HABIT_ENTRY_VERSION builds the history once, in order", async () => {
    const other = await open();
    await other.table("habits").put({ id: id(23), title: "H", pinned: false, doneDays: [day], restWeekdays: [], rank: 0, reminderArmedAt: 0, ...bits });
    // The row the app itself added when the entry arrived: the latest version seen a second time.
    await other.table("habitEntryRevisions").put({ id: `${id(23)}|${day}|1`, habitId: id(23), localDate: day, rev: 1, kind: "QUANTITY", state: "RECORDED", value: "3", recordedAt: "2026-10-05T12:00:00.000Z" });
    const version = (value: string, at: string) => ({ entryId: id(90), habitId: id(23), kind: "QUANTITY", state: "RECORDED", localDate: day, value, recordedAt: at });
    await other.table("syncRecords").bulkPut([versionRecord("HABIT_ENTRY_VERSION", 91, version("1", "2026-10-05T08:00:00.000Z")), versionRecord("HABIT_ENTRY_VERSION", 92, version("3", "2026-10-05T09:00:00.000Z"))]);
    await run(other, "HABIT_ENTRY_VERSION");
    await run(other, "HABIT_ENTRY_VERSION");
    const rows = ((await other.table("habitEntryRevisions").toArray()) as Row[]).sort((a, b) => Number(a.rev) - Number(b.rev));
    expect(rows.map((r) => [r.habitId, r.localDate, r.rev, r.kind, r.state, r.value, r.recordedAt])).toEqual([
      [id(23), day, 1, "QUANTITY", "RECORDED", "1", "2026-10-05T08:00:00.000Z"],
      [id(23), day, 2, "QUANTITY", "RECORDED", "3", "2026-10-05T09:00:00.000Z"],
    ]);
    for (const field of ["habitId", "localDate", "kind", "state", "value", "recordedAt"]) proven.add(`habitEntryRevisions.${field}`);
  });

  it("NOTE_VERSION builds the history below the current note", async () => {
    const other = await open();
    const note = { id: id(27), title: "B", content: { format: "MARKDOWN", version: 1, content: "two" }, folderId: null, taskId: null, goalId: null, state: "ACTIVE", revision: 1, revisionId: `${id(27)}:1`, previousRevisionId: null, current: true, createdAt: AT, recordedAt: "2026-10-05T12:00:00.000Z" };
    await other.table("notesNotes").put({ id: id(27), rev: 1, updatedAt: 1, note });
    const version = (title: string, content: string, at: string) => ({ noteId: id(27), title, content, folderId: null, taskId: null, goalId: null, state: "ACTIVE", createdAt: AT, recordedAt: at });
    await other.table("syncRecords").bulkPut([versionRecord("NOTE_VERSION", 93, version("A", "one", "2026-10-05T08:00:00.000Z")), versionRecord("NOTE_VERSION", 94, version("B", "two", "2026-10-05T09:00:00.000Z"))]);
    await run(other, "NOTE_VERSION");
    await run(other, "NOTE_VERSION");
    const rows = (await other.table("notesRevisions").toArray()) as { id: string; noteId: string; note: Row }[];
    expect(rows.map((r) => [r.noteId, r.note.revision, r.note.title, r.note.current])).toEqual([[id(27), 1, "A", false]]);
    expect(((await other.table("notesNotes").get(id(27))) as { rev: number; note: Row }).note).toMatchObject({ revision: 2, title: "B", current: true });
    proven.add("notesRevisions.noteId");
    proven.add("notesRevisions.note");
  });

  it("CLIENT_RECORD finance history rows keep their own creation instant", async () => {
    const adapter = createClientRecordAdapter(financeKinds) as AnyAdapter;
    const [mine, other] = [await open(), await open()];
    const row: Row = { ...(txRows.financeTransactions[0] as Row), effect: "POSTED", state: "REVERSED", rootId: id(77) };
    await mine.table("financeTxHistory").put({ ...row, createdAt: at });
    await other.table("financeTxHistory").put(structuredClone(row));
    await travels(adapter, adapter, mine, other, `FINANCE/${String(row.id)}`);
    expect(((await other.table("financeTxHistory").get(String(row.id))) as Row).createdAt).toBe(at);
    proven.add("financeTxHistory.createdAt");
  });

  it("HABIT a changed target amount is sent and arrives", async () => {
    const habit: Row = { id: id(23), title: "H", pinned: false, doneDays: [], restWeekdays: [], startDay: "2026-10-01", rank: 0, reminderArmedAt: 0, target: { amount: 8, unit: "count", label: null }, ...bits };
    const [mine, other] = [await open(), await open()];
    await mine.table("habits").put({ ...habit, target: { amount: 10, unit: "count", label: null } });
    await other.table("habits").put(habit);
    const read = async (db: LocalDb) => (await inside(db, habitAdapter, () => habitAdapter.read(createAdapterCtx(db, Date.now), id(23))))!.fields!;
    const [old, next] = [await read(other), await read(mine)];
    const data = { schedules: [{ revision: 1, effectiveFrom: "2026-10-01", target: "8", status: "ACTIVE", schedule: { startDate: "2026-10-01", rule: { kind: "DAILY" } } }] };
    const command = await inside(mine, habitAdapter, () => habitAdapter.command(createAdapterCtx(mine, Date.now), { localId: id(23), id: id(23), desired: next, server: old, serverData: data, rev: 1, serverDeleted: false }));
    expect((command!.body as Row).target).toBe("10");
    await inside(other, habitAdapter, () => habitAdapter.write(createAdapterCtx(other, Date.now), { localId: id(23), fields: next, data: {}, scopeId: "" }));
    expect((await other.table("habits").get(id(23))) as Row).toMatchObject({ target: { amount: 10 } });
    proven.add("habits.target");
  });

  it("HABIT_ENTRY an amount logged in an earlier measure keeps it on the other device", async () => {
    const habit: Row = { id: id(23), title: "H", pinned: false, doneDays: [], restWeekdays: [], startDay: "2026-10-01", rank: 0, reminderArmedAt: 0, target: { amount: 2000, unit: "ml", label: null }, ...bits };
    const other = await open();
    await other.table("habits").put(habit);
    const fields = { habitId: id(23), day, family: "LOG", value: "3" };
    const data = { habitId: id(23), localDate: day, kind: "QUANTITY", value: "3", measure: { type: "QUANTITY", unit: "GLASSES", unitLabel: null, target: "8" } };
    await inside(other, habitEntryAdapter, () => habitEntryAdapter.write(createAdapterCtx(other, Date.now), { localId: `${id(23)}|${day}|LOG`, fields: fields as never, data, scopeId: "" }));
    expect((await other.table("habits").get(id(23))) as Row).toMatchObject({ amounts: { [day]: 3 }, doneDays: [], pastTargets: { [day]: { amount: 8, unit: "glasses" } } });
    proven.add("habits.pastTargets");
  });

  it("lists every synced field that has no proof", () => {
    const synced: string[] = [];
    for (const [name, value] of Object.entries(TABLE_COVERAGE))
      for (const [field, entry] of Object.entries(value.fields)) if (entry.status === "synced" && field !== "id") synced.push(`${name}.${field}`);
    for (const [path, map] of Object.entries(NESTED_COVERAGE))
      for (const [field, entry] of Object.entries(map)) if (entry.status === "synced" && field !== "id") synced.push(`${path}.${field}`);
    expect(synced.filter((field) => !proven.has(field)).sort()).toEqual([...UNPROVEN].sort());
  });
});

// Keep the file adapters referenced: their fields are proven in files.test.ts and listed in UNPROVEN here.
void fileAdapters;
