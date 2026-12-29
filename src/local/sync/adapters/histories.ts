/*
 * Histories of habit entries and notes. HABIT_ENTRY_VERSION / NOTE_VERSION (pull only) are every version the server
 * keeps; HABIT_REVISION / NOTE_REVISION (CLIENT_RECORD) are versions made on a device that never reached it (several
 * offline edits are sent as one).
 *
 * The local history is one list per habit day (or note), ordered by when it was recorded. A version not seen yet is
 * first paired with the latest row of the same content this device recorded (the same version, stamped here with this
 * device's clock), else added. Then neighbours that say the same thing are folded: the history never records "no
 * change", so two equal neighbours are one version seen twice.
 */
import { decimalText } from "../../repos/habits/entries";
import { revisionId } from "../../repos/habits/entry-revisions";
import { entryRevisionsTable, habitsTable, type EntryRevisionRow } from "../../repos/habits/rows";
import { journalRecordsTable, journalRevisionsTable, journalTable, notesTable, revisionsTable, tombstoneTable, type JournalRevisionRow, type NoteDto, type NoteRevisionRow } from "../../repos/notes/rows";
import { same } from "../merge";
import { readLink, recordsTable } from "../tables";
import type { AdapterCtx, EntityAdapter, Fields } from "../types";
import type { RecordKind } from "./client-record";
import { agreedOnly, recordOf } from "./client-record-b";

type HabitVersion = { entryId: string; habitId: string; kind: EntryRevisionRow["kind"]; state: EntryRevisionRow["state"]; localDate: string; value: string | null; recordedAt: string };
type NoteVersion = { noteId: string; title: string; content: string; state: NoteDto["state"]; folderId: string | null; taskId: string | null; goalId: string | null; createdAt: string; recordedAt: string };

const HABIT_VERSION = "HABIT_ENTRY_VERSION";
const NOTE_VERSION = "NOTE_VERSION";

/** The server versions of one type as last seen. */
async function versions<T>(ctx: AdapterCtx, type: string): Promise<T[]> {
  const records = await recordsTable(ctx.db).where("type").equals(type).toArray();
  return records.map((r) => (r.shadow ? r.shadow.data : r.baseData) as T | null).filter((data): data is T => !!data);
}
const at = (iso: string) => Date.parse(iso);
/** Two versions recorded in the same instant keep the order their revision numbers gave them. */
const number = (row: unknown) => (row as { revision?: number; rev?: number }).revision ?? (row as { rev?: number }).rev ?? 0;
const byTime = <T,>(time: (row: T) => number) => (a: T, b: T) => time(a) - time(b) || number(a) - number(b);
/** The versions devices recorded that the server never saw, as last pulled. */
async function revisions<T>(ctx: AdapterCtx, kind: string): Promise<{ key: string; value: T }[]> {
  const records = await recordsTable(ctx.db).where("localKey").startsWith(`CLIENT_RECORD|${kind}/`).toArray();
  return records.map((r) => (r.shadow ? r.shadow.data : r.baseData) as { key: string; value: T } | null).filter((data): data is { key: string; value: T } => !!data);
}

/** Adds `added` to `rows`, pairing each with an unstamped row of equal content (newest first). */
export function pair<T>(rows: readonly T[], added: readonly T[], time: (row: T) => number, content: (row: T) => string, server: ReadonlySet<number>, retime: (row: T, from: T) => T): T[] {
  const out = [...rows].sort(byTime(time));
  for (const next of [...added].sort(byTime(time)).reverse()) {
    if (out.some((row) => time(row) === time(next) && content(row) === content(next))) continue;
    const twin = out.findLastIndex((row) => content(row) === content(next) && !server.has(time(row)));
    if (twin >= 0) out[twin] = retime(out[twin]!, next);
    else out.push(next);
  }
  return out;
}

/** Orders by time and folds equal neighbours, keeping the one the server stamped. */
export function fold<T>(rows: readonly T[], time: (row: T) => number, content: (row: T) => string, server: ReadonlySet<number>): T[] {
  const out: T[] = [];
  for (const row of [...rows].sort(byTime(time))) {
    const last = out.at(-1);
    if (last !== undefined && content(last) === content(row)) {
      if (!server.has(time(last)) && server.has(time(row))) out[out.length - 1] = row;
    } else out.push(row);
  }
  return out;
}

/** Records with local changes still on their way: their newest rows are not "never sent" yet. */
async function unsent(ctx: AdapterCtx): Promise<Set<string>> {
  const link = await readLink(ctx.db);
  return new Set((await ctx.db.outbox.where(":id").above(link?.watermark ?? 0).toArray()).map((row) => row.entityId));
}

/** Of rows the server did not stamp, those beyond what its versions of the same content account for (earliest first). */
export function neverSent<T>(rows: readonly T[], server: readonly { at: number; content: string }[], time: (row: T) => number, content: (row: T) => string): T[] {
  const stamped = new Set(server.map((v) => v.at));
  const loose = rows.filter((row) => !stamped.has(time(row))).sort(byTime(time));
  const covered = new Map<string, number>();
  for (const v of server) covered.set(v.content, (covered.get(v.content) ?? 0) + 1);
  for (const row of rows) if (stamped.has(time(row))) covered.set(content(row), (covered.get(content(row)) ?? 0) - 1);
  const out: T[] = [];
  // The latest rows of a content are the ones the server's versions stand for.
  for (const row of [...loose].reverse()) {
    const left = covered.get(content(row)) ?? 0;
    if (left > 0) covered.set(content(row), left - 1);
    else out.push(row);
  }
  return out.reverse();
}

// ── habit entries ────────────────────────────────────────────────────────────────────────────────────────────

const valueText = (value: string | null) => (value === null ? "" : decimalText(Number(value)));
const habitContent = (row: Pick<EntryRevisionRow, "kind" | "state" | "value">) => `${row.kind}|${row.state}|${valueText(row.value)}`;
const dayRows = (ctx: AdapterCtx, habitId: string, day: string) => entryRevisionsTable(ctx.db).where("[habitId+localDate]").equals([habitId, day]).toArray();
type HabitAdded = Omit<EntryRevisionRow, "id" | "rev"> & { rev?: number };

/** Rewrites one habit day when `added` or folding changes it. `rows` = the day as stored, `server` = its server instants. */
async function mergeHabitDay(ctx: AdapterCtx, habitId: string, day: string, rows: EntryRevisionRow[], added: readonly HabitAdded[], server: ReadonlySet<number>): Promise<void> {
  const stored = [...rows].sort((a, b) => a.rev - b.rev);
  const time = (r: HabitAdded) => at(r.recordedAt);
  const fresh = added.map((r) => ({ ...r, id: "", rev: r.rev ?? 0 }));
  const paired = pair(stored, fresh, time, habitContent, server, (row, from) => ({ ...row, recordedAt: from.recordedAt }));
  const next = fold(paired, time, habitContent, server).map((row, index) => ({ ...row, id: revisionId(habitId, day, index + 1), rev: index + 1 }));
  if (same(next, stored)) return;
  const table = entryRevisionsTable(ctx.db);
  await table.bulkDelete(stored.map((r) => r.id));
  await table.bulkAdd(next);
}

/** Pull only. The versions are merged in one pass after the pull, not one at a time. */
const habitHistoryAdapter: EntityAdapter<Record<string, never>> = {
  type: HABIT_VERSION,
  order: 16,
  space: "personal",
  tables: ["habits", "habitEntryRevisions", "syncRecords", "syncIds"],
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  read: async (ctx, localId) => ((await recordOf(ctx, HABIT_VERSION, localId))?.base ? { fields: {} } : null),
  toFields: () => ({}),
  command: () => null,
  write: async () => {},
  async remove() {},
  async prepare(ctx) {
    await ctx.db.transaction("rw", this.tables.map((name) => ctx.db.table(name)), async () => {
      const days = new Map<string, HabitVersion[]>();
      for (const v of await versions<HabitVersion>(ctx, HABIT_VERSION)) {
        const key = `${await ctx.localId("HABIT", v.habitId)}|${v.localDate}`;
        days.set(key, [...(days.get(key) ?? []), v]);
      }
      const sent = new Map<string, HabitVersion[]>();
      for (const { key: serverId, value } of await revisions<HabitVersion & { rev: number }>(ctx, "HABIT_REVISION")) {
        const key = `${await ctx.localId("HABIT", serverId)}|${value.localDate}`;
        sent.set(key, [...(sent.get(key) ?? []), value]);
        if (!days.has(key)) days.set(key, []);
      }
      const rows = new Map<string, EntryRevisionRow[]>();
      for (const row of await entryRevisionsTable(ctx.db).toArray()) {
        const key = `${row.habitId}|${row.localDate}`;
        rows.set(key, [...(rows.get(key) ?? []), row]);
      }
      const habits = new Set((await habitsTable(ctx.db).toCollection().primaryKeys()) as string[]);
      for (const [key, list] of days) {
        const [habitId, day] = key.split("|") as [string, string];
        if (!habits.has(habitId)) continue;
        const added = [...list.map((v) => ({ ...v, rev: 0 })), ...((sent.get(key) ?? []) as (HabitVersion & { rev: number })[])].map((v) => ({
          habitId, localDate: day, kind: v.kind, state: v.state, value: v.value === null ? null : valueText(v.value), recordedAt: v.recordedAt, rev: v.rev,
        }));
        await mergeHabitDay(ctx, habitId, day, rows.get(key) ?? [], added, new Set(list.map((v) => at(v.recordedAt))));
      }
    });
  },
};

const safe = (text: string) => text.replace(/[^A-Za-z0-9:_.-]/g, "_").slice(0, 100);
/* The slot names a version by when and what: two recorded in the same instant stay two. */
const habitSlot = (r: Pick<EntryRevisionRow, "localDate" | "recordedAt" | "kind" | "state" | "value">) => safe(`${r.localDate}:${r.recordedAt}:${habitContent(r)}`);
const digest = (text: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
};
const noteSlot = (n: NoteDto) => safe(`${n.recordedAt}:${digest(noteContent(n))}`);

const habitRevisionKind: RecordKind = {
  kind: "HABIT_REVISION",
  tables: ["habits", "habitEntryRevisions", "outbox", "syncState", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async keys(ctx) {
    const out: string[] = [];
    const known = await versions<HabitVersion>(ctx, HABIT_VERSION);
    const rows = await entryRevisionsTable(ctx.db).toArray();
    const pending = await unsent(ctx);
    for (const habit of new Set(rows.map((r) => r.habitId))) {
      if (pending.has(habit)) continue;
      const serverHabit = await ctx.serverId("HABIT", habit);
      const mine = rows.filter((r) => r.habitId === habit);
      for (const day of new Set(mine.map((r) => r.localDate))) {
        const server = known.filter((v) => v.habitId === serverHabit && v.localDate === day).map((v) => ({ at: at(v.recordedAt), content: habitContent(v) }));
        // Only once the server's versions of the day are here can an earlier row be told from one of them.
        if (!server.length) continue;
        const list = mine.filter((r) => r.localDate === day);
        for (const row of neverSent(list, server, (r) => at(r.recordedAt), habitContent)) out.push(`${habit}/${habitSlot(row)}`);
      }
    }
    return out;
  },
  key: (ctx, target) => ctx.serverId("HABIT", target),
  target: (ctx, key) => ctx.localId("HABIT", key),
  async read(ctx, { target, slot, base }) {
    // A version never changes once told.
    if (base) return { fields: base };
    const row = (await entryRevisionsTable(ctx.db).where("habitId").equals(target).toArray()).find((r) => habitSlot(r) === slot);
    if (!row) return agreedOnly(base);
    return {
      fields: { localDate: row.localDate, rev: row.rev, kind: row.kind, state: row.state, value: row.value, recordedAt: row.recordedAt },
      requires: [{ type: "HABIT", localId: target }],
    };
  },
  value: (fields) => ({ localDate: fields.localDate, rev: fields.rev, kind: fields.kind, state: fields.state, value: fields.value ?? null, recordedAt: fields.recordedAt }),
  /** Merged with the server's versions in one pass (habit history adapter). */
  write: async () => {},
  remove: async () => {},
};

// ── notes ────────────────────────────────────────────────────────────────────────────────────────────────────

const noteContent = (n: Pick<NoteDto, "title" | "content" | "folderId" | "taskId" | "goalId" | "state">) =>
  JSON.stringify([n.title.trim(), n.content.content, n.folderId, n.goalId, n.state]);
const noteTimes = async (ctx: AdapterCtx, serverNoteId: string) => new Set((await versions<NoteVersion>(ctx, NOTE_VERSION)).filter((v) => v.noteId === serverNoteId).map((v) => at(v.recordedAt)));

/**
 * Rebuilds a note's earlier revisions with `incoming` in place. The current note keeps its revision number (screens
 * hold it) unless the history needs more numbers than lie below it.
 */
async function mergeNote(ctx: AdapterCtx, noteId: string, added: readonly NoteDto[], server: ReadonlySet<number>): Promise<void> {
  const row = await notesTable(ctx.db).get(noteId);
  if (!row) return;
  const table = revisionsTable(ctx.db);
  const stored = (await table.where("noteId").equals(noteId).toArray()).sort((a, b) => a.note.revision - b.note.revision);
  const old = stored.map((r) => r.note);
  const time = (n: NoteDto) => at(n.recordedAt);
  const all = pair([...old, row.note], added, time, noteContent, server, (note, from) => ({ ...note, recordedAt: from.recordedAt }));
  // The current note stays the current one, whatever instant it now carries.
  let current = all.find((n) => n.current)!;
  const folded = fold(all.filter((n) => !n.current), time, noteContent, server);
  // The newest earlier row may be the current note itself, seen from the server.
  const last = folded.at(-1);
  if (last && noteContent(last) === noteContent(current)) {
    folded.pop();
    if (server.has(at(last.recordedAt))) current = { ...current, recordedAt: last.recordedAt };
  }
  const revision = Math.max(current.revision, folded.length + 1);
  const next: NoteRevisionRow[] = folded.map((note, index) => {
    const n = revision - folded.length + index;
    return { id: `${noteId}:${n}`, noteId, note: { ...note, revision: n, revisionId: `${noteId}:${n}`, previousRevisionId: index ? `${noteId}:${n - 1}` : null, current: false } };
  });
  current = { ...current, revision, revisionId: `${noteId}:${revision}`, previousRevisionId: next.at(-1)?.id ?? null };
  if (same(next, stored) && same(current, row.note)) return;
  await table.bulkDelete(stored.map((r) => r.id));
  await table.bulkPut(next);
  await notesTable(ctx.db).put({ ...row, rev: revision, note: current });
}

async function noteOf(ctx: AdapterCtx, noteId: string, v: Omit<NoteVersion, "noteId">, link: (type: string, id: string | null) => Promise<string | null>): Promise<NoteDto | null> {
  const row = await notesTable(ctx.db).get(noteId);
  if (!row) return null;
  return {
    ...row.note,
    title: v.title,
    content: { format: "MARKDOWN", version: 1, content: v.content },
    state: v.state,
    folderId: await link("NOTE_FOLDER", v.folderId),
    taskId: await link("TASK", v.taskId),
    goalId: await link("GOAL", v.goalId),
    createdAt: row.note.createdAt,
    recordedAt: v.recordedAt,
    revision: (v as { revision?: number }).revision ?? 0,
    current: false,
  };
}
const linked = (ctx: AdapterCtx) => async (type: string, id: string | null) => (id ? ctx.localId(type, id) : null);

const noteHistoryAdapter: EntityAdapter<Record<string, never>> = {
  type: NOTE_VERSION,
  order: 61,
  space: "personal",
  tables: ["notesNotes", "notesRevisions", "syncRecords", "syncIds"],
  important: [],
  text: [],
  outbox: {},
  listLocal: async () => [],
  read: async (ctx, localId) => ((await recordOf(ctx, NOTE_VERSION, localId))?.base ? { fields: {} } : null),
  toFields: () => ({}),
  command: () => null,
  write: async () => {},
  async remove() {},
  async prepare(ctx) {
    await ctx.db.transaction("rw", this.tables.map((name) => ctx.db.table(name)), async () => {
      type Sent = Omit<NoteVersion, "noteId"> & { revision?: number };
      const notes = new Map<string, { server: NoteVersion[]; sent: Sent[] }>();
      const of = (id: string) => notes.get(id) ?? notes.set(id, { server: [], sent: [] }).get(id)!;
      for (const v of await versions<NoteVersion>(ctx, NOTE_VERSION)) of(v.noteId).server.push(v);
      for (const { key, value } of await revisions<Sent>(ctx, "NOTE_REVISION")) of(key).sent.push(value);
      for (const [serverId, { server, sent }] of notes) {
        const noteId = await ctx.localId("NOTE", serverId);
        const added: NoteDto[] = [];
        for (const v of [...server, ...sent]) {
          const note = await noteOf(ctx, noteId, v, linked(ctx));
          if (note) added.push(note);
        }
        await mergeNote(ctx, noteId, added, new Set(server.map((v) => at(v.recordedAt))));
      }
    });
  },
};

const noteRevisionKind: RecordKind = {
  kind: "NOTE_REVISION",
  tables: ["notesNotes", "notesRevisions", "tasks", "outbox", "syncState", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async keys(ctx) {
    const out: string[] = [];
    const known = await versions<NoteVersion>(ctx, NOTE_VERSION);
    const pending = await unsent(ctx);
    for (const row of await notesTable(ctx.db).toArray()) {
      if (pending.has(row.id)) continue;
      const serverNote = await ctx.serverId("NOTE", row.id);
      const server: { at: number; content: string }[] = [];
      for (const v of known.filter((x) => x.noteId === serverNote)) {
        const note = await noteOf(ctx, row.id, v, linked(ctx));
        if (note) server.push({ at: at(v.recordedAt), content: noteContent(note) });
      }
      if (!server.length) continue;
      const all = [...(await revisionsTable(ctx.db).where("noteId").equals(row.id).toArray()).map((r) => r.note), row.note];
      for (const note of neverSent(all, server, (n) => at(n.recordedAt), noteContent)) if (!note.current) out.push(`${row.id}/${noteSlot(note)}`);
    }
    return out;
  },
  key: (ctx, target) => ctx.serverId("NOTE", target),
  target: (ctx, key) => ctx.localId("NOTE", key),
  async read(ctx, { target, slot, base }) {
    if (base) return { fields: base };
    const note = (await revisionsTable(ctx.db).where("noteId").equals(target).toArray()).find((r) => noteSlot(r.note) === slot)?.note;
    if (!note) return agreedOnly(base);
    const server = async (type: string, id: string | null) => (id ? ctx.serverId(type, id) : null);
    return {
      fields: {
        revision: note.revision, title: note.title, content: note.content.content, folderId: await server("NOTE_FOLDER", note.folderId),
        // A Project task is no task of the server's.
        taskId: note.taskId && (await ctx.db.table("tasks").get(note.taskId)) ? await server("TASK", note.taskId) : null,
        goalId: await server("GOAL", note.goalId), state: note.state, createdAt: note.createdAt, recordedAt: note.recordedAt,
      },
      requires: [{ type: "NOTE", localId: target }],
    };
  },
  value: (fields: Fields) => ({
    revision: fields.revision, title: fields.title, content: fields.content, folderId: fields.folderId ?? null, taskId: fields.taskId ?? null,
    goalId: fields.goalId ?? null, state: fields.state, createdAt: fields.createdAt, recordedAt: fields.recordedAt,
  }),
  write: async () => {},
  remove: async () => {},
};
// ── journal and mood ─────────────────────────────────────────────────────────────────────────────────────────

/*
 * The local journal history is one list per day (or freeform record) of whole snapshots, mood included. The server's
 * version lists are split in two and carry only what each online edit changed, so the devices' own snapshots travel:
 * JOURNAL_REVISION (CLIENT_RECORD), one per snapshot.
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const snapshotContent = (row: Pick<JournalRevisionRow, "deleted" | "entry" | "free">) =>
  JSON.stringify(
    row.entry
      ? [row.deleted, row.entry.mood, row.entry.energy, row.entry.wentWell, row.entry.text, row.entry.prompts, row.entry.tags]
      : [row.deleted, row.free?.title, row.free?.content, row.free?.localDate],
  );
const snapshotSlot = (row: JournalRevisionRow) => safe(`${row.at}:${digest(snapshotContent(row))}`);
const ofRef = (ctx: AdapterCtx, ref: string) => journalRevisionsTable(ctx.db).where("ref").equals(ref).toArray();

/** Puts another device's snapshot into the list: by time, equal neighbours folded, what is current now stays last. */
async function mergeSnapshot(ctx: AdapterCtx, ref: string, incoming: Omit<JournalRevisionRow, "id">): Promise<void> {
  const table = journalRevisionsTable(ctx.db);
  const stored = await ofRef(ctx, ref);
  if (stored.some((row) => row.at === incoming.at && snapshotContent(row) === snapshotContent(incoming))) return;
  // What sync itself wrote with the same words is this edit's echo here (or the step before its mood arrived).
  const words = (row: Pick<JournalRevisionRow, "deleted" | "entry" | "free">) => JSON.stringify(row.entry ? [row.deleted, row.entry.wentWell, row.entry.text] : [row.deleted, row.free?.content]);
  const day = DAY.test(ref) ? await journalTable(ctx.db).get(ref) : undefined;
  const free = DAY.test(ref) ? undefined : await journalRecordsTable(ctx.db).get(ref);
  const tombstone = DAY.test(ref) && !day ? await tombstoneTable(ctx.db).get(ref) : undefined;
  const current = day
    ? { deleted: false, entry: day.entry, at: day.updatedAt }
    : free
      ? { deleted: free.deleted, free: { title: free.title, content: free.content, localDate: free.day, timezone: free.timezone, deleted: free.deleted }, at: free.updatedAt }
      : null;
  // What is current now is part of the list even where no snapshot of it was taken.
  const known = current && [...stored, incoming].some((row) => snapshotContent(row) === snapshotContent(current));
  const extra = current && !known ? [{ ...current, ref, id: "", rev: 0, arrived: true }] : [];
  const sorted = [...extra, ...stored.filter((row) => !row.arrived || words(row) !== words(incoming)), { ...incoming, id: "" }].sort((a, b) => a.at - b.at || a.rev - b.rev);
  const list: JournalRevisionRow[] = [];
  for (const row of sorted) if (!list.length || snapshotContent(list.at(-1)!) !== snapshotContent(row)) list.push(row);
  const at = current ? list.findLastIndex((row) => snapshotContent(row) === snapshotContent(current)) : -1;
  if (at >= 0) list.push(...list.splice(at, 1));
  // Screens hold the current number: it is never lowered.
  const numbered = list.filter((row) => !(row.entry && row.deleted)).length;
  let rev = Math.max(0, (day?.rev ?? free?.rev ?? tombstone?.rev ?? 0) - numbered);
  const next = list.map((row) => {
    // A day's removal keeps the number of the snapshot it removed.
    const removal = !!row.entry && row.deleted;
    if (!removal || !rev) rev += 1;
    return { ...row, rev, id: removal ? `${ref}:${rev}:d` : `${ref}:${rev}` };
  });
  await table.bulkDelete(stored.map((row) => row.id));
  await table.bulkPut(next);
  if (day) await journalTable(ctx.db).put({ ...day, rev });
  if (free) await journalRecordsTable(ctx.db).put({ ...free, rev });
  if (tombstone) await tombstoneTable(ctx.db).put({ ...tombstone, rev });
}

const journalRevisionKind: RecordKind = {
  kind: "JOURNAL_REVISION",
  tables: ["notesJournal", "notesJournalRecords", "notesJournalRevisions", "notesTombstones", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {
    journal: async (op, db) => (await journalRevisionsTable(db).where("ref").equals(op.entityId).toArray()).filter((row) => !row.arrived).map((row) => `${row.ref}/${snapshotSlot(row)}`),
    journalRecord: async (op, db) => (await journalRevisionsTable(db).where("ref").equals(op.entityId).toArray()).filter((row) => !row.arrived).map((row) => `${row.ref}/${snapshotSlot(row)}`),
  },
  pristine: async () => true,
  keys: async (ctx) => (await journalRevisionsTable(ctx.db).toArray()).filter((row) => !row.arrived).map((row) => `${row.ref}/${snapshotSlot(row)}`),
  key: async (ctx, target) => (DAY.test(target) ? target : ctx.serverId("JOURNAL", target)),
  target: async (ctx, key) => (DAY.test(key) ? key : ctx.localId("JOURNAL", key)),
  async read(ctx, { target, slot, base }) {
    if (base) return { fields: base };
    const row = (await ofRef(ctx, target)).find((item) => snapshotSlot(item) === slot);
    if (!row) return null;
    const entry = row.entry
      ? {
          day: row.entry.day, mood: row.entry.mood, energy: row.entry.energy, checkedInAt: row.entry.checkedInAt, wentWell: row.entry.wentWell,
          text: row.entry.text, prompts: row.entry.prompts, tags: row.entry.tags, updatedAt: row.entry.updatedAt,
        }
      : undefined;
    return {
      fields: { rev: row.rev, at: new Date(row.at).toISOString(), deleted: row.deleted, ...(entry ? { entry } : { free: row.free }) },
      // A day with a mood only has no journal record: nothing to wait for then.
      ...(DAY.test(target) ? {} : { requires: [{ type: "JOURNAL", localId: target }] }),
    };
  },
  value: (fields) => ({ rev: fields.rev, at: fields.at, deleted: fields.deleted, ...(fields.entry ? { entry: fields.entry } : { free: fields.free }) }),
  async write(ctx, { target }, fields) {
    const here = DAY.test(target)
      ? (await journalTable(ctx.db).get(target)) ?? (await tombstoneTable(ctx.db).get(target))
      : await journalRecordsTable(ctx.db).get(target);
    // The entry itself is still on its way.
    if (!here) return false;
    await mergeSnapshot(ctx, target, {
      // Saves of one instant keep the order their numbers gave them.
      ref: target, at: Date.parse(fields.at as string), rev: fields.rev as number, deleted: fields.deleted as boolean,
      ...(fields.entry ? { entry: fields.entry as JournalRevisionRow["entry"] } : { free: fields.free as JournalRevisionRow["free"] }),
    });
  },
  remove: async () => {},
};

export const historyAdapters = [habitHistoryAdapter, noteHistoryAdapter];
export const historyKinds: readonly RecordKind[] = [habitRevisionKind, noteRevisionKind, journalRevisionKind];
