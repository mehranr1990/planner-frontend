/*
 * What this device holds that sync does not carry yet: the open gaps of `coverage.ts`, looked up in the real data.
 * A probe runs only while its gap is still listed there, so the report shrinks by itself as gaps are closed. Gaps an
 * adapter already reports item by item (status().waiting / refused) are in `SHOWN_PER_ITEM`; stays.test.ts fails on a
 * gap that is in neither list.
 */
import { PLANNER_KEY, PREFS_KEY } from "../boot/prefs";
import { DEFAULT_PLANNER_SETTINGS, parsePlannerSettings } from "@/features/planner-settings/planner-settings";
import { parsePreferences, preferencesForLocale } from "@/features/preferences/preferences-store";
import type { LocalDb } from "../db";
import { joinKey } from "./ctx";
import { knownGaps } from "./coverage";
import { same } from "./merge";
import { recordsTable } from "./tables";

export interface Stays {
  gap: string;
  /** How many local items it concerns. */
  count: number;
}

type Row = Record<string, unknown>;
type Storage = Pick<globalThis.Storage, "getItem"> | null;
type Probe = (db: LocalDb, storage: Storage) => Promise<number>;

const rows = async (db: LocalDb, name: string): Promise<Row[]> => (db.tables.some((t) => t.name === name) ? ((await db.table(name).toArray()) as Row[]) : []);
const filled = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== "" && value !== false && value !== 0);
const list = (value: unknown) => (Array.isArray(value) ? (value as Row[]) : []);

const where =
  (name: string, test: (row: Row) => boolean): Probe =>
  async (db) =>
    (await rows(db, name)).filter(test).length;
const has = (name: string, ...fields: string[]): Probe => where(name, (row) => fields.some((field) => filled(row[field])));
/** Order is data only once there are two items to put in order. */
const ordered =
  (...names: string[]): Probe =>
  async (db) => {
    let total = 0;
    for (const name of names) {
      const n = (await rows(db, name)).length;
      if (n > 1) total += n;
    }
    return total;
  };
const extraRevisions =
  (name: string, group: (row: Row) => unknown): Probe =>
  async (db) => {
    const seen = new Map<unknown, number>();
    for (const row of await rows(db, name)) seen.set(group(row), (seen.get(group(row)) ?? 0) + 1);
    return [...seen.values()].reduce((total, n) => total + n - 1, 0);
  };

/** The order a board is laid out in on a device that has none, and the server status a column's kind stands for. */
const COLUMN_ORDER = ["todo", "active", "review", "done", "blocked", "canceled"];
const serverStatus = (category: unknown) => (category === "review" || category === "blocked" ? "active" : category);

const instant = (value: unknown) => (typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN);

/**
 * Creation and similar instants: an item counts when the cloud holds it with another instant (or none). Items not sent
 * yet are pending on their own and are not counted here.
 */
type Stamp = [table: string, types: string[], read: (row: Row) => Row, ...fields: string[]];
const self = (row: Row) => row;
const stamps =
  (...specs: Stamp[]): Probe =>
  async (db) => {
    const counted = new Set<string>();
    for (const [name, types, read, ...fields] of specs) {
      for (const row of await rows(db, name)) {
        const value = read(row);
        for (const type of types) {
          const record = await recordsTable(db).where("localKey").equals(joinKey(type, String(row.id))).first();
          if (!record?.rev || record.deleted) continue;
          const theirs = (record.baseData ?? {}) as Row;
          if (fields.some((field) => filled(value[field]) && !(Math.abs(instant(value[field]) - instant(theirs[field])) < 1000))) counted.add(`${name}|${String(row.id)}`);
        }
      }
    }
    return counted.size;
  };

const nested = (key: string) => (row: Row) => (row[key] ?? {}) as Row;

function stored(storage: Storage, key: string): Row | null {
  try {
    const value = JSON.parse(storage?.getItem(key) ?? "null") as unknown;
    return value && typeof value === "object" ? (value as Row) : null;
  } catch {
    return null;
  }
}

/** Settings changed away from what a device starts with. */
const appSettings: Probe = async (_db, storage) => {
  let count = 0;
  const prefs = stored(storage, PREFS_KEY);
  if (prefs) {
    const mine = parsePreferences(prefs);
    const usual = { ...preferencesForLocale(mine.locale), currency: "toman" };
    for (const key of ["digits", "currency"] as const) if (mine[key] !== usual[key]) count += 1;
  }
  const planner = stored(storage, PLANNER_KEY);
  if (planner) {
    const mine = parsePlannerSettings(planner) as unknown as Row;
    const usual = DEFAULT_PLANNER_SETTINGS as unknown as Row;
    // `focus` has a sync type of its own.
    for (const key of Object.keys(usual)) if (key !== "version" && key !== "focus" && !same(mine[key], usual[key])) count += 1;
  }
  return count;
};

export const PROBES: Readonly<Record<string, Probe>> = {
  "task-order": ordered("tasks"),
  "task-notes": has("tasks", "notes"),
  "task-activity": has("tasks", "activity"),
  "task-links": has("tasks", "links"),
  "task-area": has("tasks", "area", "project"),
  "task-stamps": stamps(["tasks", ["TASK"], self, "createdAt", "completedAt"]),
  "task-goal-link": where("tasks", (task) => filled(task.goalId) && (filled(task.recurrenceSeriesId) || filled(task.projectTaskId))),
  "block-energy": has("planBlocks", "energy"),
  "block-done": where("planBlocks", (block) => block.done === true && !block.taskId),
  "block-routine-break": where("planBlocks", (block) => block.kind === "routine" || block.kind === "break"),
  "capture-details": async (db) =>
    (await rows(db, "captureInbox")).filter((row) => filled(row.audioSeconds)).length + (await stamps(["captureInbox", ["CAPTURE", "VOICE_CAPTURE"], self, "capturedAt"])(db, null)),
  "goal-history": where("captureGoalLog", (row) => row.kind !== "review" || filled(row.targetText)),
  "goal-order": ordered("captureGoals"),
  "goal-metric-primary": where("captureGoals", (goal) => list(goal.metrics).some((metric) => metric.primary === true)),
  "goal-next-action": where("captureGoals", (goal) => list(goal.milestones).some((milestone) => filled(milestone.nextAction))),
  "goal-stamps": where("captureGoals", (goal) => filled(goal.completedDay) || list(goal.milestones).some((milestone) => filled(milestone.doneDay))),
  "habit-pinned": has("habits", "pinned"),
  "habit-order": ordered("habits", "habitRoutines"),
  "habit-history": has("habitEntryRevisions", "id"),
  "routine-times": async (db) =>
    (await has("habitRoutineDays", "scheduledAt", "startedAt", "completedAt")(db, null)) + (await stamps(["habitRoutines", ["ROUTINE"], self, "createdAt"])(db, null)),
  "writing-history": async (db) =>
    (await extraRevisions("notesRevisions", (row) => row.noteId)(db, null)) + (await extraRevisions("notesJournalRevisions", (row) => row.ref)(db, null)),
  "writing-stamps": stamps(
    ["notesNotes", ["NOTE"], nested("note"), "createdAt"],
    ["notesJournalRecords", ["JOURNAL"], self, "createdAt"],
    ["notesJournal", ["MOOD"], nested("entry"), "checkedInAt"],
  ),
  "finance-savings-history": extraRevisions("financeSavingsVersions", (row) => row.goalId),
  "finance-stamps": stamps(
    ...["financeTransactions", "financeTxHistory", "financeLedger"].map((name): Stamp => [name, ["FINANCE_TRANSACTION"], self, "createdAt"]),
    ["financeAccounts", ["FINANCE_ACCOUNT"], self, "createdAt"],
    ["financeBudgetDefs", ["FINANCE_BUDGET"], self, "createdAt"],
    ["financeSavings", ["FINANCE_SAVINGS_GOAL"], self, "createdAt"],
  ),
  "focus-count-only": async (db) => (await has("focusDay", "extra")(db, null)) + (await has("timeEntry", "cycle")(db, null)),
  "settings-app": appSettings,
  "file-version-notes": where("localFiles", (file) => list(file.versions).some((v) => filled(v.note) || filled(v.restoredFrom))),
  "file-stamps": stamps(
    ["localFiles", ["FILE", "PROJECT_FILE"], self, "createdAt"],
    ["localFileFolders", ["PROJECT_FILE_FOLDER"], self, "createdAt"],
    ["localTaskFileLinks", ["FILE_LINK"], self, "attachedAt"],
  ),
  // Drafts, a task in a column that is not the first of its server status, and a board laid out in another order.
  "project-workflow": async (db) => {
    let count = (await rows(db, "projectWorkflowDrafts")).length;
    const boards = new Map((await rows(db, "projectWorkflows")).map((row) => [row.projectId, list(nested("workflow")(row).statuses)]));
    for (const statuses of boards.values()) {
      const order = statuses.map((s) => COLUMN_ORDER.indexOf(String(s.category)));
      if (order.some((position, i) => i > 0 && position < order[i - 1]!)) count += 1;
    }
    for (const task of await rows(db, "projectTasks")) {
      const statuses = boards.get(task.projectId) ?? [];
      const column = statuses.find((s) => s.id === task.statusId);
      // In review and blocked are listed task by task (waiting).
      if (!column || column.category === "review" || column.category === "blocked") continue;
      if (statuses.find((s) => serverStatus(s.category) === serverStatus(column.category)) !== column) count += 1;
    }
    return count;
  },
  "project-workflow-extras": where("projectWorkflows", (row) => filled(Object.keys(nested("workflow")(row).wipLimits ?? {})) || filled(Object.keys(nested("workflow")(row).transitionRoles ?? {}))),
  "project-settings": has("projects", "health", "capacityHours", "initials", "template"),
  "project-task-restore": has("projectTaskTombstones", "row"),
  "project-task-extras": has("projectTasks", "startedAt"),
  "project-order": ordered("projectFields"),
  "project-comment-history": has("projectTaskComments", "versions"),
  "project-stamps": stamps(
    ["projects", ["PROJECT"], self, "createdAt"],
    ["projectTasks", ["PROJECT_TASK"], self, "createdAt", "completedAt"],
    ["projectTaskComments", ["PROJECT_COMMENT"], self, "at"],
    ["projectRiskComments", ["PROJECT_COMMENT"], self, "at"],
    ["projectGoals", ["PROJECT_GOAL"], self, "createdAt"],
    ["projectDocuments", ["PROJECT_DOCUMENT"], self, "createdAt"],
  ),
  // A risk's raised time has another name on the server: every risk written here counts.
  "project-risk-history": where("projectRiskHistory", (row) => !String(row.id).includes(":")),
};

/** Gaps a person sees item by item, or for which this device can hold nothing. */
export const SHOWN_PER_ITEM: Readonly<Record<string, string>> = {
  "task-project-copy": "waiting: not-synced:<field>",
  "recurrence-master-edit": "refused: RECURRENCE_MASTER",
  "project-task-planning": "waiting",
  "calendar-recurrence-edit": "waiting",
  "capture-triage": "waiting",
  "habit-unit": "waiting",
  "finance-bill-backdate": "refused",
  "focus-task-link": "waiting",
  "file-project-link": "waiting",
  "file-versions": "waiting: versions-not-synced (Project files)",
  "file-target": "waiting: target-not-supported (downloads)",
  "saved-filters": "no local store; nothing on this device",
  "settings-timezone": "no local setting; nothing on this device",
  "milestone-other-phase": "waiting",
  "routine-time-zone": "waiting",
  "reminder-deleted-task": "waiting",
  "project-delete-restore": "waiting",
  "project-task-milestone": "waiting",
  "project-field-extras": "waiting",
  "project-dependency-type": "waiting",
  "project-risk-extras": "waiting",
  "project-activity": "waiting",
  "project-allocation": "waiting",
  "project-goal-delete": "differs",
  "project-document-versions": "waiting",
};

export const openGaps = (): string[] => [...new Set(knownGaps().map((entry) => entry.slice(entry.lastIndexOf(":") + 1)))];

/** Read only; no transaction, a count taken while the person types is corrected by the next cycle. */
export async function scanStays(db: LocalDb, storage: Storage): Promise<Stays[]> {
  const out: Stays[] = [];
  for (const gap of openGaps()) {
    const count = PROBES[gap] ? await PROBES[gap](db, storage) : 0;
    if (count) out.push({ gap, count });
  }
  // A file whose owning task is unknown is left alone by every adapter.
  let orphans = 0;
  for (const file of await rows(db, "localFiles")) {
    if (file.ownerType !== "task") continue;
    const id = String(file.ownerId);
    const known = async (name: string) => db.tables.some((t) => t.name === name) && (await db.table(name).get(id));
    if (!(await known("tasks")) && !(await known("projectTasks")) && !(await known("projectTaskTombstones")) && !(await known("tombstones"))) orphans += 1;
  }
  if (orphans) out.push({ gap: "file-owner-unknown", count: orphans });
  return out;
}
