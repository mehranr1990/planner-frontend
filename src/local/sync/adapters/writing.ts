/*
 * NOTE_FOLDER, NOTE, JOURNAL (day entries = CHECK_IN, records = FREEFORM) and MOOD.
 * Journal and mood text is private: nothing here logs.
 * Creation and check-in instants and a note's Project-task link travel as CLIENT_RECORD (kinds below).
 * Not carried: revision histories (each device keeps its own), a mood's `note` (kept on the server, the app has no
 * field), and further moods of a day made online.
 */
import { decodeJournalContent, encodeJournalContent } from "@/data/api/api-journal-repository";
import { normalizeJournalTags, type EnergyLevel, type JournalEntry, type MoodLevel } from "@/data/domain";
import { blankEntry, isBlankEntry } from "@/data/mock/mock-journal";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import {
  foldersTable,
  journalRecordsTable,
  journalRevisionsTable,
  journalTable,
  notesTable,
  revisionsTable,
  tombstoneTable,
  type FolderDto,
  type JournalRecordRow,
  type NoteDto,
} from "../../repos/notes/rows";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { idsTable, opsTable, recordsTable } from "../tables";
import type { AdapterCtx, Command, EntityAdapter, Fields, Ref } from "../types";
import { changed } from "./goals";
import type { RecordKind } from "./client-record";
import { agreedOnly, clientValue, known, ownStamp, say, spoken } from "./client-record-b";

const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();
const markdown = (content: string) => ({ format: "MARKDOWN" as const, version: 1 as const, content });
const LOCAL_ID = "local";

// ── NOTE_FOLDER ──────────────────────────────────────────────────────────────────────────────────────────────

type FolderFields = { title: string; parentId: string | null; position: number; state: FolderDto["state"] };

export const noteFolderAdapter: EntityAdapter<FolderFields> = {
  type: "NOTE_FOLDER",
  order: 58,
  space: "personal",
  tables: ["notesFolders", "notesNotes", "syncRecords"],
  important: ["title", "parentId", "state"],
  text: [],
  outbox: { noteFolder: (op) => [op.entityId] },
  async listLocal(ctx) {
    const rows = await foldersTable(ctx.db).toArray();
    const parents = new Map(rows.map((r) => [r.id, r.folder.parentId]));
    const depth = (id: string, seen = 0): number => (seen < 10 && parents.get(id) ? 1 + depth(parents.get(id)!, seen + 1) : 0);
    return rows.map((r) => r.id).sort((a, b) => depth(a) - depth(b));
  },
  async read(ctx, localId) {
    const row = await foldersTable(ctx.db).get(localId);
    if (!row) return null;
    const { title, parentId, position, state } = row.folder;
    const requires: Ref[] = parentId ? [{ type: "NOTE_FOLDER", localId: parentId }] : [];
    const record = await recordOf(ctx, "NOTE_FOLDER", localId);
    // An archived folder takes nothing new: the archiving waits until what belongs in it is there on the server.
    if (state === "ARCHIVED" && record?.rev && (record.base as FolderFields | null)?.state === "ACTIVE") {
      const inside = [
        ...(await foldersTable(ctx.db).toArray()).filter((f) => f.folder.parentId === localId).map((f) => ({ type: "NOTE_FOLDER", id: f.id, key: "parentId" })),
        ...(await notesTable(ctx.db).toArray()).filter((n) => n.note.folderId === localId && n.note.state !== "DELETED").map((n) => ({ type: "NOTE", id: n.id, key: "folderId" })),
      ];
      for (const item of inside) {
        const child = await recordOf(ctx, item.type, item.id);
        if (child?.blocked || child?.keptLocal || child?.waiting) continue;
        // "HOLD" never has a revision: the record stays planned and pending.
        if ((child?.base as Record<string, unknown> | null | undefined)?.[item.key] !== record.id) requires.push({ type: "HOLD", localId });
      }
    }
    return { fields: { title: title.trim(), parentId: parentId ? await ctx.serverId("NOTE_FOLDER", parentId) : null, position, state }, requires };
  },
  toFields(_ctx, data) {
    const f = data as FolderDto;
    return { title: f.title, parentId: f.parentId, position: f.position, state: f.state };
  },
  command(_ctx, { desired, server }): Command | null {
    if (!desired) return null; // folders are archived, never deleted
    if (!server) return { operation: "NOTE_FOLDER_CREATE", baseRevision: 0, body: { title: desired.title, parentId: desired.parentId, position: desired.position } };
    const body = changed(desired, server);
    return body ? { operation: "NOTE_FOLDER_PATCH", body } : null;
  },
  async write(ctx, { localId, fields, data }) {
    const server = data as FolderDto;
    const stored = await foldersTable(ctx.db).get(localId);
    const rev = (stored?.rev ?? 0) + 1;
    const folder: FolderDto = {
      ...(stored?.folder ?? { id: localId, spaceId: LOCAL_ID, createdByUserId: LOCAL_ID, createdAt: server.createdAt }),
      id: localId,
      revision: rev,
      updatedAt: server.updatedAt,
      title: fields.title,
      parentId: fields.parentId ? await ctx.localId("NOTE_FOLDER", fields.parentId) : null,
      position: fields.position,
      state: fields.state,
    };
    await foldersTable(ctx.db).put({ id: localId, rev, updatedAt: ctx.now(), folder });
  },
  async remove(ctx, localId) {
    await foldersTable(ctx.db).delete(localId);
  },
};

// ── NOTE ─────────────────────────────────────────────────────────────────────────────────────────────────────

type NoteFields = { title: string; content: string; folderId: string | null; taskId: string | null; goalId: string | null; state: "ACTIVE" | "ARCHIVED" };
const REFS = [
  ["folderId", "NOTE_FOLDER"],
  ["taskId", "TASK"],
  ["goalId", "GOAL"],
] as const;

async function putNote(ctx: AdapterCtx, localId: string, next: Partial<NoteDto>, createdAt: string): Promise<void> {
  const stored = await notesTable(ctx.db).get(localId);
  const rev = (stored?.rev ?? 0) + 1;
  const now = new Date(ctx.now()).toISOString();
  if (stored) await revisionsTable(ctx.db).put({ id: stored.note.revisionId, noteId: localId, note: { ...stored.note, current: false } });
  const note = {
    ...(stored?.note ?? { id: localId, spaceId: LOCAL_ID, createdByUserId: LOCAL_ID, createdAt }),
    ...next,
    revision: rev,
    revisionId: `${localId}:${rev}`,
    previousRevisionId: stored?.note.revisionId ?? null,
    current: true,
    recordedAt: now,
  } as NoteDto;
  await notesTable(ctx.db).put({ id: localId, rev, updatedAt: ctx.now(), note });
}

export const noteAdapter: EntityAdapter<NoteFields> = {
  type: "NOTE",
  order: 60,
  space: "personal",
  tables: ["notesNotes", "notesRevisions", "tasks", "projectTasks", "syncRecords"],
  important: ["title", "state", "folderId"],
  text: ["content"],
  outbox: { note: (op) => [op.entityId] },
  async listLocal(ctx) {
    return (await notesTable(ctx.db).toArray()).filter((r) => r.note.state !== "DELETED").map((r) => r.id);
  },
  async read(ctx, localId) {
    const row = await notesTable(ctx.db).get(localId);
    if (!row) return null;
    const note = row.note;
    if (note.state === "DELETED") {
      // Already agreed as deleted: null, so a restore made elsewhere simply applies.
      const record = await recordOf(ctx, "NOTE", localId);
      return record?.deleted && !record.base ? null : { fields: null };
    }
    const fields: NoteFields = { title: note.title.trim(), content: note.content.content, folderId: null, taskId: null, goalId: null, state: note.state };
    const requires: Ref[] = [];
    for (const [key, type] of REFS) {
      const id = note[key];
      // A Project task is not the server note's task: the link travels beside it (NOTE kind).
      if (id && key === "taskId" && (await ctx.db.table("projectTasks").get(id))) continue;
      // A link to a task that was deleted stays on this device; what the server already has is left.
      if (id && key === "taskId" && !(await ctx.db.table("tasks").get(id))) {
        const agreed = ((await recordOf(ctx, "NOTE", localId))?.base as NoteFields | null | undefined)?.taskId;
        fields.taskId = agreed ?? null;
        continue;
      }
      if (!id) continue;
      fields[key] = await ctx.serverId(type, id);
      requires.push({ type, localId: id });
    }
    return { fields, requires };
  },
  toFields(_ctx, data) {
    const n = data as NoteDto;
    return { title: n.title, content: n.content.content, folderId: n.folderId, taskId: n.taskId, goalId: n.goalId, state: n.state === "ARCHIVED" ? "ARCHIVED" : "ACTIVE" };
  },
  command(_ctx, { desired, server, serverDeleted }): Command | null {
    if (!desired) return server ? { operation: "NOTE_DELETE", body: {} } : null;
    if (serverDeleted) return { operation: "NOTE_RESTORE", body: {} };
    if (!server) {
      const { state: _state, content, ...rest } = desired;
      return { operation: "NOTE_CREATE", baseRevision: 0, body: { ...rest, content: markdown(content) } };
    }
    const diff = changed(desired, server) as Record<string, unknown> | null;
    if (!diff) return null;
    return { operation: "NOTE_PATCH", body: "content" in diff ? { ...diff, content: markdown(desired.content) } : diff };
  },
  async write(ctx, { localId, fields, data }) {
    const next: Partial<NoteDto> = { title: fields.title, content: markdown(fields.content), state: fields.state };
    for (const [key, type] of REFS) next[key] = fields[key] ? await ctx.localId(type, fields[key]!) : null;
    const linked = (await notesTable(ctx.db).get(localId))?.note.taskId;
    if (!next.taskId && linked && !(await ctx.db.table("tasks").get(linked))) next.taskId = linked;
    await putNote(ctx, localId, next, (data as NoteDto).createdAt);
  },
  async remove(ctx, localId) {
    const row = await notesTable(ctx.db).get(localId);
    // The note is kept as DELETED, like the app's own delete (it stays restorable).
    if (row && row.note.state !== "DELETED") await putNote(ctx, localId, { state: "DELETED" }, row.note.createdAt);
  },
};

// ── JOURNAL ──────────────────────────────────────────────────────────────────────────────────────────────────

type JournalFields = {
  kind: "CHECK_IN" | "FREEFORM";
  day: string;
  title: string | null;
  text: string;
  wentWell: string;
  prompts: JournalEntry["prompts"];
  tags: string[];
};
type ServerJournal = {
  kind: "CHECK_IN" | "FREEFORM";
  localDate: string;
  timezone: string;
  title: string | null;
  content: { content: string };
  tags?: string[];
  prompts?: JournalEntry["prompts"];
  createdAt: string;
  recordedAt: string;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day entry as the server's one Markdown text reads back. */
const dayFields = (day: string, entry: JournalEntry): JournalFields => ({
  kind: "CHECK_IN",
  day,
  title: null,
  ...decodeJournalContent(encodeJournalContent(entry)),
});

const textless = (entry: JournalEntry) => isBlankEntry({ ...entry, mood: null, energy: null });

/**
 * The server replaced a record of this day with another one: the old bookkeeping goes, the new one takes its place.
 * The caller first clears what on this device is only a copy of the old one.
 */
async function forget(ctx: AdapterCtx, type: string, localId: string, key: string): Promise<void> {
  await opsTable(ctx.db).where("recordKey").equals(key).delete();
  await recordsTable(ctx.db).delete(key);
  await idsTable(ctx.db).delete(joinKey(type, localId));
}

async function snapshotDay(ctx: AdapterCtx, day: string, rev: number, entry: JournalEntry, deleted = false, arrived = true): Promise<void> {
  await journalRevisionsTable(ctx.db).put({ id: deleted ? `${day}:${rev}:d` : `${day}:${rev}`, ref: day, rev, at: ctx.now(), deleted, entry: structuredClone(entry), ...(arrived ? { arrived } : {}) });
}

/** Writes the day with its history, as the repository does. */
async function putDay(ctx: AdapterCtx, day: string, next: JournalEntry): Promise<void> {
  const row = await journalTable(ctx.db).get(day);
  if (row && !(await journalRevisionsTable(ctx.db).get(`${day}:${row.rev}`))) await snapshotDay(ctx, day, row.rev, row.entry, false, false);
  const history = await journalRevisionsTable(ctx.db).where("ref").equals(day).toArray();
  const rev = Math.max(row?.rev ?? 0, (await tombstoneTable(ctx.db).get(day))?.rev ?? 0, ...history.map((h) => h.rev)) + 1;
  await journalTable(ctx.db).put({ id: day, rev, updatedAt: ctx.now(), entry: next });
  await snapshotDay(ctx, day, rev, next);
  await tombstoneTable(ctx.db).delete(day);
}

async function dropDay(ctx: AdapterCtx, day: string): Promise<void> {
  const row = await journalTable(ctx.db).get(day);
  if (!row) return;
  await snapshotDay(ctx, day, row.rev, row.entry);
  await snapshotDay(ctx, day, row.rev, row.entry, true);
  await journalTable(ctx.db).delete(day);
  await tombstoneTable(ctx.db).put({ id: day, kind: "journal", rev: row.rev, deletedAt: ctx.now() });
}

async function putRecord(ctx: AdapterCtx, row: JournalRecordRow): Promise<void> {
  await journalRecordsTable(ctx.db).put(row);
  await journalRevisionsTable(ctx.db).put({
    id: `${row.id}:${row.rev}`,
    ref: row.id,
    rev: row.rev,
    at: row.updatedAt,
    deleted: row.deleted,
    free: { title: row.title, content: row.content, localDate: row.day, timezone: row.timezone, deleted: row.deleted },
    arrived: true,
  });
}

const JOURNAL_TABLES = ["notesJournal", "notesJournalRecords", "notesJournalRevisions", "notesTombstones", "syncRecords", "syncOps", "syncIds"];

export const journalAdapter: EntityAdapter<JournalFields> = {
  type: "JOURNAL",
  order: 62,
  space: "personal",
  tables: JOURNAL_TABLES,
  important: ["title", "prompts", "tags"],
  text: ["text", "wentWell"],
  outbox: { journal: (op) => [op.entityId], journalRecord: (op) => [op.entityId] },
  async listLocal(ctx) {
    const days = (await journalTable(ctx.db).toCollection().primaryKeys()) as string[];
    const free = (await journalRecordsTable(ctx.db).toArray()).filter((r) => !r.deleted).map((r) => r.id);
    return [...days, ...free];
  },
  /** A day holding only a mood takes the server's text: nothing written here can be lost. */
  async pristine(ctx, localId) {
    const row = DAY.test(localId) ? await journalTable(ctx.db).get(localId) : undefined;
    return !!row && textless(row.entry);
  },
  async read(ctx, localId) {
    if (!DAY.test(localId)) {
      const row = await journalRecordsTable(ctx.db).get(localId);
      if (!row) return null;
      if (row.deleted) {
        const record = await recordOf(ctx, "JOURNAL", localId);
        return record?.deleted && !record.base ? null : { fields: null };
      }
      return { fields: { kind: "FREEFORM", day: row.day, title: row.title, text: row.content, wentWell: "", prompts: [], tags: [] } };
    }
    const row = await journalTable(ctx.db).get(localId);
    const record = await recordOf(ctx, "JOURNAL", localId);
    // Agreed as deleted and nothing written since: null, so an entry made elsewhere simply applies.
    const agreedGone = record?.deleted && !record.base;
    if (row) return agreedGone && textless(row.entry) ? null : { fields: dayFields(localId, row.entry) };
    if (agreedGone) return null;
    return (await tombstoneTable(ctx.db).get(localId)) || record?.base ? { fields: null } : null;
  },
  toFields(_ctx, data) {
    const j = data as ServerJournal;
    if (j.kind === "FREEFORM") return { kind: j.kind, day: j.localDate, title: j.title, text: j.content.content, wentWell: "", prompts: [], tags: [] };
    // Two forms: sections inside the text (the online app) or the tags / prompts columns.
    const decoded = decodeJournalContent(j.content.content);
    return {
      kind: j.kind,
      day: j.localDate,
      title: j.title,
      ...decoded,
      tags: decoded.tags.length ? decoded.tags : normalizeJournalTags(j.tags ?? []),
      prompts: decoded.prompts.length ? decoded.prompts : (j.prompts ?? []).map(({ id, answer }) => ({ id, answer })),
    };
  },
  async localIdOf(ctx, serverId, data) {
    const j = data as ServerJournal | null;
    if (j?.kind !== "CHECK_IN") return null;
    const old = await recordOf(ctx, "JOURNAL", j.localDate);
    // The server holds one live entry per day, so a different live one replaces the one known here.
    if (old && old.rev && old.id !== serverId) {
      const row = await journalTable(ctx.db).get(j.localDate);
      const agreed = old.base as JournalFields | null;
      // Agreed as deleted: the tombstone is no local intent. Unedited since: the new one simply replaces it.
      if (!row && old.deleted) await tombstoneTable(ctx.db).delete(j.localDate);
      else if (row && agreed && same(dayFields(j.localDate, row.entry), agreed))
        await putDay(ctx, j.localDate, { ...row.entry, text: "", wentWell: "", prompts: [], tags: [] });
      await forget(ctx, "JOURNAL", j.localDate, old.key);
    }
    return j.localDate;
  },
  async command(ctx, { localId, desired, server, serverData, serverDeleted }): Promise<Command | null> {
    if (!desired) return server ? { operation: "JOURNAL_PATCH", body: { deleted: true } } : null;
    const content = markdown(desired.kind === "FREEFORM" ? desired.text : encodeJournalContent(desired));
    if (serverDeleted) return { operation: "JOURNAL_PATCH", body: { deleted: false, content, title: desired.title } };
    if (!server) {
      // A freeform record keeps the zone it was written in; a day entry has none of its own.
      const own = desired.kind === "FREEFORM" ? (await journalRecordsTable(ctx.db).get(localId))?.timezone : undefined;
      return { operation: "JOURNAL_CREATE", baseRevision: 0, body: { kind: desired.kind, title: desired.title, content, localDate: desired.day, timezone: own ?? getPlannerTimeZone() } };
    }
    const diff = changed(desired, server, ["kind", "day"]) as Partial<JournalFields> | null;
    if (!diff) return null;
    const columns = serverData as ServerJournal;
    return {
      operation: "JOURNAL_PATCH",
      body: {
        ...("title" in diff ? { title: desired.title } : {}),
        content,
        // The sections now hold them: stale columns would bring removed values back.
        ...(columns.tags?.length ? { tags: [] } : {}),
        ...(columns.prompts?.length ? { prompts: [] } : {}),
      },
    };
  },
  async write(ctx, { localId, fields, data }) {
    const server = data as ServerJournal;
    if (fields.kind === "FREEFORM") {
      const stored = await journalRecordsTable(ctx.db).get(localId);
      await putRecord(ctx, {
        createdAt: server.createdAt,
        timezone: server.timezone,
        ...stored,
        id: localId,
        day: fields.day,
        title: fields.title,
        content: fields.text,
        deleted: false,
        recordedAt: server.recordedAt,
        rev: (stored?.rev ?? 0) + 1,
        updatedAt: ctx.now(),
      });
      return;
    }
    const row = await journalTable(ctx.db).get(localId);
    if (row && same(dayFields(localId, row.entry), fields)) return;
    const before = row?.entry ?? blankEntry(localId, server.recordedAt);
    await putDay(ctx, localId, { ...before, text: fields.text, wentWell: fields.wentWell, prompts: fields.prompts, tags: fields.tags, updatedAt: server.recordedAt });
  },
  async remove(ctx, localId) {
    if (!DAY.test(localId)) {
      const row = await journalRecordsTable(ctx.db).get(localId);
      if (row && !row.deleted) await putRecord(ctx, { ...row, deleted: true, rev: row.rev + 1, updatedAt: ctx.now() });
      return;
    }
    const row = await journalTable(ctx.db).get(localId);
    if (!row) return;
    // The mood is its own record: it stays until it is voided itself.
    if (row.entry.mood !== null) await putDay(ctx, localId, { ...row.entry, text: "", wentWell: "", prompts: [], tags: [] });
    else await dropDay(ctx, localId);
  },
};

// ── MOOD ─────────────────────────────────────────────────────────────────────────────────────────────────────

/* Local id = the day. "day|serverId" = a further mood of that day made online: kept in the cloud, not shown. */
type MoodFields = { day: string; mood: number; energy: EnergyLevel | null };
type ServerMood = { localDate: string; mood: number; energy: number | null; recordedAt: string };

const SCORE: Record<EnergyLevel, number> = { low: 1, medium: 3, high: 5 };
const levelOf = (n: number | null): EnergyLevel | null => (n === null ? null : n === 3 ? "medium" : n < 3 ? "low" : "high");

export const moodAdapter: EntityAdapter<MoodFields> = {
  type: "MOOD",
  order: 64,
  space: "personal",
  tables: JOURNAL_TABLES,
  important: ["mood", "energy"],
  text: [],
  outbox: { journal: (op) => [op.entityId] },
  async listLocal(ctx) {
    return (await journalTable(ctx.db).toArray()).filter((r) => r.entry.mood !== null).map((r) => r.id);
  },
  async read(ctx, localId) {
    const record = await recordOf(ctx, "MOOD", localId);
    if (!DAY.test(localId)) return record?.base ? { fields: record.base as MoodFields } : null;
    const entry = (await journalTable(ctx.db).get(localId))?.entry;
    if (entry?.mood != null) return { fields: { day: localId, mood: entry.mood, energy: entry.energy }, requires: [{ type: "JOURNAL", localId }] };
    return record?.base ? { fields: null } : null;
  },
  toFields(_ctx, data) {
    const m = data as ServerMood;
    return { day: m.localDate, mood: m.mood, energy: levelOf(m.energy) };
  },
  async localIdOf(ctx, serverId, data) {
    const m = data as ServerMood | null;
    if (!m) return null;
    const old = await recordOf(ctx, "MOOD", m.localDate);
    if (!old || !(old.rev || old.shadow) || old.id === serverId) return m.localDate;
    const known = (old.shadow?.data ?? old.baseData) as ServerMood | null;
    // The newest one is the day's mood (as the online app picks it).
    if (!old.deleted && known && known.recordedAt > m.recordedAt) return `${m.localDate}|${serverId}`;
    const row = await journalTable(ctx.db).get(m.localDate);
    const agreed = old.base as MoodFields | null;
    if (row && agreed && row.entry.mood === agreed.mood && row.entry.energy === agreed.energy)
      await putDay(ctx, m.localDate, { ...row.entry, mood: null, energy: null, checkedInAt: null });
    await forget(ctx, "MOOD", m.localDate, old.key);
    return m.localDate;
  },
  async command(ctx, { localId, desired, server, serverDeleted }): Promise<Command | null> {
    if (!DAY.test(localId)) return null;
    if (!desired) return server ? { operation: "MOOD_PATCH", body: { void: true } } : null;
    const levels = { mood: desired.mood, energy: desired.energy ? SCORE[desired.energy] : null };
    if (serverDeleted) return { operation: "MOOD_PATCH", body: { void: false, ...levels } };
    if (!server) {
      // Linked to the day's entry only while that entry lives on the server.
      const entry = await recordOf(ctx, "JOURNAL", localId);
      const link = entry?.rev && !entry.deleted ? { journalEntryId: entry.id } : { localDate: localId, timezone: getPlannerTimeZone() };
      return { operation: "MOOD_CREATE", baseRevision: 0, body: { ...levels, ...link } };
    }
    const diff = changed(desired, server, ["day"]);
    if (!diff) return null;
    return { operation: "MOOD_PATCH", body: { ...("mood" in diff ? { mood: levels.mood } : {}), ...("energy" in diff ? { energy: levels.energy } : {}) } };
  },
  async write(ctx, { localId, fields, data }) {
    if (!DAY.test(localId)) return;
    const at = (data as ServerMood).recordedAt;
    const row = await journalTable(ctx.db).get(localId);
    if (row && row.entry.mood === fields.mood && row.entry.energy === fields.energy) return;
    const before = row?.entry ?? blankEntry(localId, at);
    const checkedInAt = ((await clientValue(ctx, "JOURNAL", localId))?.checkedInAt as string | undefined) ?? at;
    await putDay(ctx, localId, { ...before, mood: fields.mood as MoodLevel, energy: fields.energy, checkedInAt, updatedAt: at });
  },
  async remove(ctx, localId) {
    if (!DAY.test(localId)) return;
    const row = await journalTable(ctx.db).get(localId);
    if (!row) return;
    const next = { ...row.entry, mood: null, energy: null, checkedInAt: null };
    const entry = await recordOf(ctx, "JOURNAL", localId);
    if (textless(next) && (!entry || entry.deleted)) await dropDay(ctx, localId);
    else await putDay(ctx, localId, next);
  },
};

export const writingAdapters = [noteFolderAdapter, noteAdapter, journalAdapter, moodAdapter];

// ── CLIENT_RECORD kinds ──────────────────────────────────────────────────────────────────────────────────────

const NOTE_SHAPE = ["createdAt", "projectTask"] as const;

const noteKind: RecordKind = {
  kind: "NOTE",
  tables: ["notesNotes", "projectTasks", "syncRecords"],
  shape: NOTE_SHAPE,
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, noteKind, (await notesTable(ctx.db).toCollection().primaryKeys()) as string[]),
  key: (ctx, target) => ctx.serverId("NOTE", target),
  target: (ctx, key) => ctx.localId("NOTE", key),
  async read(ctx, { target, base }) {
    const row = await notesTable(ctx.db).get(target);
    if (!row || row.note.state === "DELETED") return agreedOnly(base);
    const value: Fields = { projectTask: null };
    const requires: Ref[] = [{ type: "NOTE", localId: target }];
    const createdAt = ownStamp(row.note.createdAt, (await known<{ createdAt?: string }>(ctx, "NOTE", target))?.createdAt);
    if (createdAt) value.createdAt = createdAt;
    const task = row.note.taskId ? await ctx.db.table("projectTasks").get(row.note.taskId) : undefined;
    if (task) {
      value.projectTask = { projectId: await ctx.serverId("PROJECT", (task as { projectId: string }).projectId), taskId: await ctx.serverId("PROJECT_TASK", row.note.taskId!) };
      requires.push({ type: "PROJECT_TASK", localId: row.note.taskId! });
    }
    return say(NOTE_SHAPE, base, value, requires);
  },
  async write(ctx, { target }, value) {
    const row = await notesTable(ctx.db).get(target);
    if (!row) return false;
    const note = { ...row.note };
    if (typeof value.createdAt === "string") note.createdAt = value.createdAt;
    const link = value.projectTask as { taskId: string } | null | undefined;
    if (link) {
      const taskId = await ctx.localId("PROJECT_TASK", link.taskId);
      if (!(await ctx.db.table("projectTasks").get(taskId))) return false;
      note.taskId = taskId;
    } else if (note.taskId && (await ctx.db.table("projectTasks").get(note.taskId))) note.taskId = null;
    if (!same(note, row.note)) await notesTable(ctx.db).put({ ...row, note });
  },
};

/** Target: the day of a day entry, or the id of a freeform record. */
const JOURNAL_SHAPE = ["createdAt", "checkedInAt"] as const;

const journalKind: RecordKind = {
  kind: "JOURNAL",
  tables: ["notesJournal", "notesJournalRecords", "syncRecords"],
  shape: JOURNAL_SHAPE,
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) =>
    spoken(ctx, journalKind, [...((await journalTable(ctx.db).toCollection().primaryKeys()) as string[]), ...((await journalRecordsTable(ctx.db).toCollection().primaryKeys()) as string[])]),
  key: async (ctx, target) => (DAY.test(target) ? target : ctx.serverId("JOURNAL", target)),
  target: async (ctx, key) => (DAY.test(key) ? key : ctx.localId("JOURNAL", key)),
  async read(ctx, { target, base }) {
    const value: Fields = {};
    if (DAY.test(target)) {
      const entry = (await journalTable(ctx.db).get(target))?.entry;
      if (!entry) return agreedOnly(base);
      const at = ownStamp(entry.checkedInAt, (await known<{ recordedAt?: string }>(ctx, "MOOD", target))?.recordedAt);
      if (at) value.checkedInAt = at;
      return say(JOURNAL_SHAPE, base, value, [{ type: entry.mood === null ? "JOURNAL" : "MOOD", localId: target }]);
    }
    const row = await journalRecordsTable(ctx.db).get(target);
    if (!row || row.deleted) return agreedOnly(base);
    const createdAt = ownStamp(row.createdAt, (await known<{ createdAt?: string }>(ctx, "JOURNAL", target))?.createdAt);
    if (createdAt) value.createdAt = createdAt;
    return say(JOURNAL_SHAPE, base, value, [{ type: "JOURNAL", localId: target }]);
  },
  async write(ctx, { target }, value) {
    if (DAY.test(target)) {
      const row = await journalTable(ctx.db).get(target);
      if (!row) return false;
      if (typeof value.checkedInAt === "string" && row.entry.checkedInAt !== value.checkedInAt) await journalTable(ctx.db).put({ ...row, entry: { ...row.entry, checkedInAt: value.checkedInAt } });
      return;
    }
    const row = await journalRecordsTable(ctx.db).get(target);
    if (!row) return false;
    if (typeof value.createdAt === "string" && row.createdAt !== value.createdAt) await journalRecordsTable(ctx.db).put({ ...row, createdAt: value.createdAt });
  },
};

export const writingKinds: readonly RecordKind[] = [noteKind, journalKind];
