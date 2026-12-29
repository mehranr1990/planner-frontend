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
import { notesTable, revisionsTable, type NoteDto, type NoteRevisionRow } from "../../repos/notes/rows";
import { same } from "../merge";
import { recordsTable } from "../tables";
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

/** Adds `added` to `rows`, pairing each with an unstamped row of equal content (newest first). */
export function pair<T>(rows: readonly T[], added: readonly T[], time: (row: T) => number, content: (row: T) => string, server: ReadonlySet<number>, retime: (row: T, from: T) => T): T[] {
  const out = [...rows].sort((a, b) => time(a) - time(b));
  for (const next of [...added].sort((a, b) => time(b) - time(a))) {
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
  for (const row of [...rows].sort((a, b) => time(a) - time(b))) {
    const last = out.at(-1);
    if (last !== undefined && content(last) === content(row)) {
      if (!server.has(time(last)) && server.has(time(row))) out[out.length - 1] = row;
    } else out.push(row);
  }
  return out;
}

// ── habit entries ────────────────────────────────────────────────────────────────────────────────────────────

const valueText = (value: string | null) => (value === null ? "" : decimalText(Number(value)));
const habitContent = (row: Pick<EntryRevisionRow, "kind" | "state" | "value">) => `${row.kind}|${row.state}|${valueText(row.value)}`;
const dayRows = (ctx: AdapterCtx, habitId: string, day: string) => entryRevisionsTable(ctx.db).where("[habitId+localDate]").equals([habitId, day]).toArray();
type HabitAdded = Omit<EntryRevisionRow, "id" | "rev">;

/** Rewrites one habit day when `added` or folding changes it. `rows` = the day as stored, `server` = its server instants. */
async function mergeHabitDay(ctx: AdapterCtx, habitId: string, day: string, rows: EntryRevisionRow[], added: readonly HabitAdded[], server: ReadonlySet<number>): Promise<void> {
  const stored = [...rows].sort((a, b) => a.rev - b.rev);
  const time = (r: HabitAdded) => at(r.recordedAt);
  const fresh = added.map((r) => ({ ...r, id: "", rev: 0 }));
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
      const rows = new Map<string, EntryRevisionRow[]>();
      for (const row of await entryRevisionsTable(ctx.db).toArray()) {
        const key = `${row.habitId}|${row.localDate}`;
        rows.set(key, [...(rows.get(key) ?? []), row]);
      }
      const habits = new Set((await habitsTable(ctx.db).toCollection().primaryKeys()) as string[]);
      for (const [key, list] of days) {
        const [habitId, day] = key.split("|") as [string, string];
        if (!habits.has(habitId)) continue;
        const added = list.map((v) => ({ habitId, localDate: day, kind: v.kind, state: v.state, value: v.value === null ? null : valueText(v.value), recordedAt: v.recordedAt }));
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
  tables: ["habits", "habitEntryRevisions", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async keys(ctx) {
    const out: string[] = [];
    const known = await versions<HabitVersion>(ctx, HABIT_VERSION);
    const rows = await entryRevisionsTable(ctx.db).toArray();
    for (const habit of new Set(rows.map((r) => r.habitId))) {
      const serverHabit = await ctx.serverId("HABIT", habit);
      const times = new Set(known.filter((v) => v.habitId === serverHabit).map((v) => `${v.localDate}|${at(v.recordedAt)}`));
      const mine = rows.filter((r) => r.habitId === habit);
      for (const day of new Set(mine.map((r) => r.localDate))) {
        const list = mine.filter((r) => r.localDate === day).sort((a, b) => a.rev - b.rev);
        // Only once the day's current state is a server version can an earlier row be told from one still to be sent.
        if (!times.has(`${day}|${at(list.at(-1)!.recordedAt)}`)) continue;
        for (const row of list) if (!times.has(`${day}|${at(row.recordedAt)}`)) out.push(`${habit}/${habitSlot(row)}`);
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
  async write(ctx, { target }, fields) {
    if (!(await habitsTable(ctx.db).get(target))) return false;
    const v = fields as unknown as HabitVersion;
    const habit = await ctx.serverId("HABIT", target);
    const server = new Set((await versions<HabitVersion>(ctx, HABIT_VERSION)).filter((x) => x.habitId === habit && x.localDate === v.localDate).map((x) => at(x.recordedAt)));
    const rows = await entryRevisionsTable(ctx.db).where("[habitId+localDate]").equals([target, v.localDate]).toArray();
    await mergeHabitDay(ctx, target, v.localDate, rows, [{ habitId: target, localDate: v.localDate, kind: v.kind, state: v.state, value: v.value, recordedAt: v.recordedAt }], server);
  },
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
      const notes = new Map<string, NoteVersion[]>();
      for (const v of await versions<NoteVersion>(ctx, NOTE_VERSION)) notes.set(v.noteId, [...(notes.get(v.noteId) ?? []), v]);
      for (const [serverId, list] of notes) {
        const noteId = await ctx.localId("NOTE", serverId);
        const added: NoteDto[] = [];
        for (const v of list) {
          const note = await noteOf(ctx, noteId, v, linked(ctx));
          if (note) added.push(note);
        }
        await mergeNote(ctx, noteId, added, new Set(list.map((v) => at(v.recordedAt))));
      }
    });
  },
};

const noteRevisionKind: RecordKind = {
  kind: "NOTE_REVISION",
  tables: ["notesNotes", "notesRevisions", "tasks", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async keys(ctx) {
    const out: string[] = [];
    const known = await versions<NoteVersion>(ctx, NOTE_VERSION);
    for (const row of await notesTable(ctx.db).toArray()) {
      const serverNote = await ctx.serverId("NOTE", row.id);
      const times = new Set(known.filter((v) => v.noteId === serverNote).map((v) => at(v.recordedAt)));
      if (!times.has(at(row.note.recordedAt))) continue;
      for (const old of await revisionsTable(ctx.db).where("noteId").equals(row.id).toArray())
        if (!times.has(at(old.note.recordedAt))) out.push(`${row.id}/${noteSlot(old.note)}`);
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
  async write(ctx, { target }, fields) {
    const note = await noteOf(ctx, target, fields as unknown as NoteVersion, linked(ctx));
    if (!note) return false;
    await mergeNote(ctx, target, [note], await noteTimes(ctx, await ctx.serverId("NOTE", target)));
  },
  remove: async () => {},
};
export const historyAdapters = [habitHistoryAdapter, noteHistoryAdapter];
export const historyKinds: readonly RecordKind[] = [habitRevisionKind, noteRevisionKind];
