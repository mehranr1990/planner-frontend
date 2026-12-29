/*
 * What this device holds that sync does not carry yet: the open gaps of `coverage.ts`, looked up in the real data.
 * A probe runs only while its gap is still listed there, so the report shrinks by itself as gaps are closed. Gaps an
 * adapter already reports item by item (status().waiting / refused) are in `SHOWN_PER_ITEM`; stays.test.ts fails on a
 * gap that is in neither list.
 */
import type { LocalDb } from "../db";
import { joinKey } from "./ctx";
import { knownGaps } from "./coverage";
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
const list = (value: unknown) => (Array.isArray(value) ? (value as Row[]) : []);

const where =
  (name: string, test: (row: Row) => boolean): Probe =>
  async (db) =>
    (await rows(db, name)).filter(test).length;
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

/** The cloud's copy of one record, as this device last saw it. */
async function cloudCopy(db: LocalDb, type: string, id: unknown): Promise<Row | null> {
  const record = await recordsTable(db).where("localKey").equals(joinKey(type, String(id))).first();
  return record?.rev && !record.deleted ? ((record.baseData ?? {}) as Row) : null;
}

/** A review written here keeps its own time and figures; other devices show the server's. */
const reviewFigures: Probe = async (db) => {
  let count = 0;
  for (const row of await rows(db, "captureGoalLog")) {
    if (row.kind !== "REVIEW") continue;
    const theirs = await cloudCopy(db, "GOAL_REVIEW", row.id);
    if (!theirs) continue;
    const percentage = Number((theirs.snapshot as Row | undefined)?.percentage ?? 0);
    const revision = (theirs.snapshot as Row | undefined)?.goalRevision;
    if (!(Math.abs(instant(row.createdAt) - instant(theirs.createdAt)) < 1000) || Number(row.percentage) !== Number(percentage.toFixed(2)) || (revision !== undefined && row.goalRevision !== revision)) count += 1;
  }
  return count;
};

/** The cloud keeps a status note's text only: when it was written stays here. */
const noteInstants: Probe = async (db) => {
  let count = 0;
  for (const row of await rows(db, "projects")) if (row.statusNote && (await cloudCopy(db, "PROJECT", row.id))) count += 1;
  return count;
};

/** Links arrive in id order elsewhere (record-tasks.ts): a list in another order is this device's own. */
const linkOrder = where("tasks", (task) => {
  if (task.scope === "project") return false;
  const ids = list(task.links).map((link) => String(link.id));
  return ids.some((id, i) => i > 0 && id.localeCompare(ids[i - 1]!) < 0);
});

const nested = (key: string) => (row: Row) => (row[key] ?? {}) as Row;

export const PROBES: Readonly<Record<string, Probe>> = {
  "task-link-order": linkOrder,
  "goal-review-stamps": reviewFigures,
  "project-note-instant": noteInstants,
  // Note revisions are carried; journal and mood ones are not.
  "writing-history": extraRevisions("notesJournalRevisions", (row) => row.ref),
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
  // A risk's raised time has another name on the server: every risk written here counts.
  "project-risk-history": where("projectRiskHistory", (row) => !String(row.id).includes(":")),
};

/** Gaps a person sees item by item, or for which this device can hold nothing. */
export const SHOWN_PER_ITEM: Readonly<Record<string, string>> = {
  "task-project-copy": "waiting: not-synced:<field>",
  "recurrence-master-edit": "refused: RECURRENCE_MASTER",
  "calendar-recurrence-edit": "waiting",
  "reminder-task-rule": "waiting",
  "capture-triage": "waiting",
  "habit-unit": "waiting",
  "file-project-link": "waiting",
  "file-versions": "waiting: versions-not-synced (Project files)",
  "file-target": "waiting: target-not-supported (downloads)",
  "saved-filters": "no local store; nothing on this device",
  "settings-timezone": "no local setting; nothing on this device",
  "project-delete-restore": "waiting",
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
