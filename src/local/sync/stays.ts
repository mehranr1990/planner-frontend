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

export const PROBES: Readonly<Record<string, Probe>> = {};

/** Gaps a person sees item by item, or for which this device can hold nothing. */
export const SHOWN_PER_ITEM: Readonly<Record<string, string>> = {
  "recurrence-master-edit": "refused: RECURRENCE_MASTER",
  "calendar-recurrence-edit": "waiting",
  "reminder-task-rule": "waiting",
  "capture-triage": "waiting",
  "habit-unit": "waiting",
  "file-project-link": "waiting",
  "file-versions": "waiting: versions-not-synced (Project files)",
  "file-target": "waiting: target-not-supported (downloads)",
  "project-delete-restore": "waiting",
  "project-allocation": "waiting",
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
