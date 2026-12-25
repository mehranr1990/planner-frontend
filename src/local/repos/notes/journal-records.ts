import { ApiHttpError } from "@/api/errors";
import { decodeJournalContent, encodeJournalContent } from "@/data/api/api-journal-repository";
import { appendJournalLine, normalizeJournalTags, type EnergyLevel, type JournalEntry, type MoodLevel } from "@/data/domain";
import { blankEntry } from "@/data/mock/mock-journal";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay, parseDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { LocalStorageError, writeAtomic, type EmitOp, type LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { changeJournalInTx, removeJournalInTx } from "./journal-tx";
import {
  journalRecordsTable,
  journalRevisionsTable,
  journalTable,
  journalWriteTables,
  tombstoneTable,
  type JournalRecordRow,
  type JournalRevisionRow,
  type JournalRow,
} from "./rows";
import { validContent, validTitle } from "./writing-rules";

/*
 * Journal + mood RECORDS (the "Journal records" panel of the Journal screen): `personalGap.journal` / `.moods`
 * shaped like the API (`GET/POST /journal/entries`, `/journal/entries/{id}[/history]`, `/moods...`), served from the
 * local rows. How the online screen's data maps here (online adapter: src/data/api/api-journal-repository.ts):
 *  - the day's entry (composer, check-in, Inbox lines) is the API's daily CHECK_IN entry. Id = the day, content =
 *    the same Markdown the online adapter writes (encodeJournalContent: text + "## Went well" / prompts / "## Tags"),
 *    title null, revision = the row's rev. CHECK_IN records are viewable, removable and have history; the UI hides
 *    their edit button exactly as online (journal-records.tsx:50).
 *  - extra FREEFORM records (the panel's "New record": title + Markdown, several per day) live in
 *    `notesJournalRecords`, like POST /journal/entries; the day composer never shows them, same as online.
 *  - a mood record is the day's mood (id = the day, state RECORDED while the day has a mood; VOID once it is cleared,
 *    shown under "Removed records"). Energy folds 1/3/5 <-> low/medium/high exactly like the online adapter
 *    (api-journal-repository.ts:46,100-101); a mood `note` has no field of its own locally: like a check-in note it is
 *    appended to the day's text.
 * History = `notesJournalRevisions` snapshots written in the same transaction as every write (journal-tx.ts); a day
 * written before history existed shows its current revision only. Errors are ApiHttpError(400 | 404 | 409). PRIVACY:
 * outbox payloads are ids + revisions; no text in errors, logs or payloads.
 */

const LOCAL_ID = "local";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ENERGY_SCORE: Record<EnergyLevel, number> = { low: 1, medium: 3, high: 5 };

type Page<T> = { items: T[]; nextCursor: string | null };
type Header = Record<string, string> | undefined;
type Content = { format: "MARKDOWN"; version: 1; content: string };

export interface JournalRecordDto {
  id: string;
  revisionId: string;
  previousRevisionId: string | null;
  spaceId: string;
  createdByUserId: string;
  revision: number;
  current: boolean;
  createdAt: string;
  recordedAt: string;
  title: string | null;
  content: Content;
  localDate: string;
  timezone: string;
  kind: "FREEFORM" | "CHECK_IN";
  deleted: boolean;
}

export interface MoodRecordDto {
  id: string;
  revisionId: string;
  previousRevisionId: string | null;
  spaceId: string;
  createdByUserId: string;
  revision: number;
  current: boolean;
  createdAt: string;
  recordedAt: string;
  mood: number;
  energy: number | null;
  note: string | null;
  localDate: string;
  timezone: string;
  journalEntryId: string | null;
  state: "RECORDED" | "VOID";
}

const bad = () => new ApiHttpError(400, undefined, undefined);
const missing = () => new ApiHttpError(404, undefined, undefined);
const stale = () => new ApiHttpError(409, undefined, undefined);

function ifMatch(header: Header): number {
  const raw = header?.["If-Match"] ?? header?.["if-match"];
  const rev = Number(String(raw ?? "").replace(/^W\//, "").replace(/"/g, ""));
  if (!Number.isInteger(rev) || rev < 1) throw bad();
  return rev;
}

function page<T>(items: T[], query: { limit?: string; cursor?: string } | undefined): Page<T> {
  const limit = Math.min(Math.max(Number(query?.limit ?? 25) || 25, 1), 100);
  const start = Math.max(Number(query?.cursor ?? 0) || 0, 0);
  return { items: items.slice(start, start + limit), nextCursor: start + limit < items.length ? String(start + limit) : null };
}

function unwrap(error: unknown): unknown {
  if (error instanceof LocalStorageError && (error.cause instanceof ApiHttpError || error.cause instanceof RepositoryError)) return error.cause;
  return error;
}

const asHttp = (error: unknown): unknown => {
  const cause = unwrap(error);
  return cause instanceof RepositoryError ? (cause.code === "not-found" ? missing() : bad()) : cause;
};

/**
 * Backend writing.ts:127-140 (JournalQuerySchema / MoodQuerySchema): `from` and `to` come together, `to` (exclusive)
 * after `from`, at most 366 days apart.
 */
function range(query: { from?: string; to?: string } | undefined): { from: string; to: string } | null {
  const { from, to } = query ?? {};
  if (from === undefined && to === undefined) return null;
  if (from === undefined || to === undefined || parseDay(from) === null || parseDay(to) === null || to <= from || addDaysToDay(from, 366) < to) throw bad();
  return { from, to };
}

const energyOf = (score: number | null): EnergyLevel => (score === null || score === 3 ? "medium" : score < 3 ? "low" : "high");
const isoOf = (epoch: number) => new Date(epoch).toISOString();

function dayRecord(entry: JournalEntry, rev: number, current: boolean, deleted: boolean): JournalRecordDto {
  return {
    id: entry.day,
    revisionId: `${entry.day}:${rev}${deleted ? ":d" : ""}`,
    previousRevisionId: rev > 1 || deleted ? `${entry.day}:${deleted ? rev : rev - 1}` : null,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: rev,
    current,
    createdAt: entry.updatedAt,
    recordedAt: entry.updatedAt,
    title: null,
    content: { format: "MARKDOWN", version: 1, content: encodeJournalContent(entry) },
    localDate: entry.day,
    timezone: getPlannerTimeZone(),
    kind: "CHECK_IN",
    deleted,
  };
}

function freeRecord(row: JournalRecordRow): JournalRecordDto {
  return {
    id: row.id,
    revisionId: `${row.id}:${row.rev}`,
    previousRevisionId: row.rev > 1 ? `${row.id}:${row.rev - 1}` : null,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: row.rev,
    current: true,
    createdAt: row.createdAt,
    recordedAt: row.recordedAt,
    title: row.title,
    content: { format: "MARKDOWN", version: 1, content: row.content },
    localDate: row.day,
    timezone: row.timezone,
    kind: "FREEFORM",
    deleted: row.deleted,
  };
}

function snapshotRecord(snapshot: JournalRevisionRow, current: boolean, createdAt: string): JournalRecordDto {
  if (snapshot.entry) return dayRecord(snapshot.entry, snapshot.rev, current, snapshot.deleted);
  const free = snapshot.free!;
  return {
    id: snapshot.ref,
    revisionId: `${snapshot.ref}:${snapshot.rev}`,
    previousRevisionId: snapshot.rev > 1 ? `${snapshot.ref}:${snapshot.rev - 1}` : null,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: snapshot.rev,
    current,
    createdAt,
    recordedAt: isoOf(snapshot.at),
    title: free.title,
    content: { format: "MARKDOWN", version: 1, content: free.content },
    localDate: free.localDate,
    timezone: free.timezone,
    kind: "FREEFORM",
    deleted: free.deleted,
  };
}

function moodRecord(entry: JournalEntry, rev: number, state: "RECORDED" | "VOID", current: boolean): MoodRecordDto {
  const at = entry.checkedInAt ?? entry.updatedAt;
  return {
    id: entry.day,
    revisionId: `${entry.day}:${rev}:m`,
    previousRevisionId: rev > 1 ? `${entry.day}:${rev - 1}:m` : null,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: rev,
    current,
    createdAt: at,
    recordedAt: at,
    mood: entry.mood ?? 3,
    energy: entry.energy ? ENERGY_SCORE[entry.energy] : null,
    note: null,
    localDate: entry.day,
    timezone: getPlannerTimeZone(),
    journalEntryId: entry.day,
    state,
  };
}

const bySnapshot = (a: JournalRevisionRow, b: JournalRevisionRow) => a.rev - b.rev || Number(a.deleted) - Number(b.deleted);
const byDay = (a: { localDate: string; id: string }, b: { localDate: string; id: string }) => a.localDate.localeCompare(b.localDate) || (a.id < b.id ? -1 : 1);

export function createLocalJournalRecords(db: LocalDb, ctx: LocalRepoContext) {
  async function write<T>(work: (emit: EmitOp) => Promise<T>): Promise<T> {
    try {
      return await writeAtomic(db, [...journalWriteTables(db), journalRecordsTable(db)], (_tx, emit) => work(emit));
    } catch (error) {
      throw asHttp(error);
    }
  }

  /** The day's snapshots in order, with the current live revision synthesized when it was written before history existed. */
  async function daySnapshots(day: string): Promise<JournalRevisionRow[]> {
    const stored = (await journalRevisionsTable(db).where("ref").equals(day).toArray()).sort(bySnapshot);
    const row = await journalTable(db).get(day);
    if (row && !stored.some((item) => item.id === `${day}:${row.rev}`)) {
      stored.push({ id: `${day}:${row.rev}`, ref: day, rev: row.rev, at: row.updatedAt, deleted: false, entry: structuredClone(row.entry) });
      stored.sort(bySnapshot);
    }
    return stored;
  }

  /** The removed (tombstoned) day's last entry; null for a day removed before history existed. */
  async function removedDay(day: string): Promise<{ entry: JournalEntry; rev: number } | null> {
    if (await journalTable(db).get(day)) return null;
    const tombstone = await tombstoneTable(db).get(day);
    const snapshot = tombstone && (await journalRevisionsTable(db).get(`${day}:${tombstone.rev}:d`));
    return snapshot?.entry ? { entry: structuredClone(snapshot.entry), rev: tombstone!.rev } : null;
  }

  /** Mood state of a day: live mood, a voided one (some revision had a mood, the current one does not) or none. */
  async function dayMood(day: string): Promise<{ entry: JournalEntry; rev: number; state: "RECORDED" | "VOID" } | null> {
    const row = await journalTable(db).get(day);
    if (row?.entry.mood != null) return { entry: structuredClone(row.entry), rev: row.rev, state: "RECORDED" };
    const snapshots = (await daySnapshots(day)).filter((item) => item.entry && item.entry.mood !== null && !item.deleted);
    const last = snapshots.at(-1);
    if (!last?.entry) return null;
    const tombstone = row ? null : await tombstoneTable(db).get(day);
    return { entry: structuredClone(last.entry), rev: row?.rev ?? tombstone?.rev ?? last.rev, state: "VOID" };
  }

  /**
   * Backend journal.service.ts:144-167: If-Match revision (409), title / content / deleted. A CHECK_IN (day) record
   * takes content only (decoded back into the day's text, "went well", prompts and tags) and `deleted: true`; it has
   * no title field locally, so a non-null title is a 400.
   */
  async function updateJournal(init: { path: { id: string }; header?: Header; body: { title?: string | null; content?: Content; deleted?: boolean } }): Promise<JournalRecordDto> {
    const expected = ifMatch(init.header);
    const { body } = init;
    if (Object.keys(body).length === 0 || Object.keys(body).some((key) => !["title", "content", "deleted"].includes(key))) throw bad();
    if (body.content !== undefined && (body.content.format !== "MARKDOWN" || body.content.version !== 1 || !validContent(body.content.content))) throw bad();
    if (body.title != null && !validTitle(body.title)) throw bad();
    return write(async (emit) => {
      const free = await journalRecordsTable(db).get(init.path.id);
      if (free) {
        if (free.rev !== expected) throw stale();
        const rev = free.rev + 1;
        const next: JournalRecordRow = {
          ...free,
          rev,
          updatedAt: ctx.clock(),
          recordedAt: ctx.now() > free.recordedAt ? ctx.now() : free.recordedAt,
          title: body.title === undefined ? free.title : body.title === null ? null : body.title.trim(),
          content: body.content?.content ?? free.content,
          deleted: body.deleted ?? free.deleted,
        };
        await journalRecordsTable(db).put(next);
        await journalRevisionsTable(db).put({ id: `${free.id}:${rev}`, ref: free.id, rev, at: next.updatedAt, deleted: next.deleted, free: { title: next.title, content: next.content, localDate: next.day, timezone: next.timezone, deleted: next.deleted } });
        emit({ entityType: "journalRecord", entityId: free.id, op: next.deleted ? "delete" : "update", baseRev: free.rev, payload: { id: free.id, rev } });
        return structuredClone(freeRecord(next));
      }
      const row = DAY.test(init.path.id) ? await journalTable(db).get(init.path.id) : undefined;
      if (!row) throw missing();
      if (row.rev !== expected) throw stale();
      if ((body.title ?? null) !== null || body.deleted === false) throw bad();
      if (body.deleted === true) {
        const removed = await removeJournalInTx(db, ctx, row.id, emit);
        return structuredClone(dayRecord(removed!, row.rev, true, true));
      }
      if (!body.content) throw bad();
      const decoded = decodeJournalContent(body.content.content);
      const now = ctx.now();
      const { entry } = await changeJournalInTx(db, ctx, row.id, (before) => ({ ...(before ?? blankEntry(row.id, now)), ...decoded, tags: normalizeJournalTags(decoded.tags), updatedAt: now }), emit);
      const after = await journalTable(db).get(row.id);
      return structuredClone(after ? dayRecord(after.entry, after.rev, true, false) : dayRecord(entry, row.rev, true, true));
    });
  }

  const journal = {
    async getAll(init: { query?: { from?: string; to?: string; kind?: JournalRecordDto["kind"]; deleted?: string; limit?: string; cursor?: string } } = {}): Promise<Page<JournalRecordDto>> {
      const query = init.query;
      const window = range(query);
      if (query?.kind && query.kind !== "FREEFORM" && query.kind !== "CHECK_IN") throw bad();
      const removed = query?.deleted === "true";
      const items: JournalRecordDto[] = [];
      if (removed) {
        for (const tombstone of await tombstoneTable(db).toArray()) {
          if (tombstone.kind !== "journal") continue;
          const found = await removedDay(tombstone.id);
          if (found) items.push(dayRecord(found.entry, found.rev, true, true));
        }
      } else {
        for (const row of await journalTable(db).toArray()) items.push(dayRecord(row.entry, row.rev, true, false));
      }
      for (const row of await journalRecordsTable(db).toArray()) if (row.deleted === removed) items.push(freeRecord(row));
      const listed = items
        .filter((item) => !query?.kind || item.kind === query.kind)
        .filter((item) => !window || (window.from <= item.localDate && item.localDate < window.to))
        .sort(byDay);
      return structuredClone(page(listed, query));
    },

    /** Backend journal.service.ts:50-58 + 28-30: a record on today or an earlier day (a future date is a 400). */
    async create(init: { body: { title?: string | null; content: Content; localDate?: string; timezone?: string }; header?: Header }): Promise<JournalRecordDto> {
      const { body } = init;
      const day = body.localDate ?? ctx.today();
      const title = body.title ?? null;
      if (Object.keys(body).some((key) => !["title", "content", "localDate", "timezone"].includes(key)) || body.content?.format !== "MARKDOWN" || body.content.version !== 1 || !validContent(body.content.content)) throw bad();
      if (parseDay(day) === null || day > ctx.today() || (title !== null && !validTitle(title))) throw bad();
      return write(async (emit) => {
        const id = ctx.newId();
        const now = ctx.now();
        const row: JournalRecordRow = { id, day, rev: 1, updatedAt: ctx.clock(), createdAt: now, recordedAt: now, deleted: false, title: title === null ? null : title.trim(), content: body.content.content, timezone: body.timezone ?? getPlannerTimeZone() };
        await journalRecordsTable(db).add(row);
        await journalRevisionsTable(db).put({ id: `${id}:1`, ref: id, rev: 1, at: row.updatedAt, deleted: false, free: { title: row.title, content: row.content, localDate: day, timezone: row.timezone, deleted: false } });
        emit({ entityType: "journalRecord", entityId: id, op: "create", payload: { id, rev: 1 } });
        return structuredClone(freeRecord(row));
      });
    },

    /** Backend journal.service.ts:128-134: a removed record is a 404 unless `includeDeleted=true`. */
    async getById(init: { path: { id: string }; query?: { includeDeleted?: string } }): Promise<JournalRecordDto> {
      const includeDeleted = init.query?.includeDeleted === "true";
      const free = await journalRecordsTable(db).get(init.path.id);
      if (free) {
        if (free.deleted && !includeDeleted) throw missing();
        return structuredClone(freeRecord(free));
      }
      if (!DAY.test(init.path.id)) throw missing();
      const row = await journalTable(db).get(init.path.id);
      if (row) return structuredClone(dayRecord(row.entry, row.rev, true, false));
      const found = includeDeleted ? await removedDay(init.path.id) : null;
      if (!found) throw missing();
      return structuredClone(dayRecord(found.entry, found.rev, true, true));
    },

    updateById: updateJournal,

    /** DELETE removes the record (`deleted: true`), content and history stay readable (Backend journal.controller: DELETE is a patch with deleted: true). */
    async removeById(init: { path: { id: string }; header?: Header; body?: unknown }): Promise<JournalRecordDto> {
      return updateJournal({ path: init.path, header: init.header, body: { deleted: true } });
    },

    /** Backend journal.repository.ts:139-163: every revision ascending, the current one included. */
    async getByIdHistory(init: { path: { id: string }; query?: { limit?: string; cursor?: string } }): Promise<Page<JournalRecordDto>> {
      const id = init.path.id;
      const free = await journalRecordsTable(db).get(id);
      let items: JournalRecordDto[];
      if (free) {
        const snapshots = (await journalRevisionsTable(db).where("ref").equals(id).toArray()).sort(bySnapshot);
        items = snapshots.map((snapshot) => snapshotRecord(snapshot, snapshot.rev === free.rev, free.createdAt));
      } else {
        if (!DAY.test(id)) throw missing();
        const snapshots = await daySnapshots(id);
        if (snapshots.length === 0) throw missing();
        items = snapshots.map((snapshot, index) => snapshotRecord(snapshot, index === snapshots.length - 1, snapshot.entry?.updatedAt ?? ""));
      }
      return structuredClone(page(items, init.query));
    },
  };

  /**
   * Backend journal.service.ts:180-209: If-Match revision (409), mood 1-5, energy 1-5 or null, `void: true` clears
   * the day's mood. A VOID mood cannot be edited here (the screen disables it). `note` is appended to the day's text.
   */
  async function updateMood(init: { path: { id: string }; header?: Header; body: { mood?: number; energy?: number | null; note?: string | null; void?: boolean } }): Promise<MoodRecordDto> {
    const expected = ifMatch(init.header);
    const { body } = init;
    if (Object.keys(body).length === 0 || Object.keys(body).some((key) => !["mood", "energy", "note", "void"].includes(key))) throw bad();
    if (body.mood !== undefined && ![1, 2, 3, 4, 5].includes(body.mood)) throw bad();
    if (body.energy != null && ![1, 2, 3, 4, 5].includes(body.energy)) throw bad();
    if (body.note != null && !validContent(body.note)) throw bad();
    if (body.void === false) throw bad();
    return write(async (emit) => {
      const day = init.path.id;
      const row = DAY.test(day) ? await journalTable(db).get(day) : undefined;
      if (!row) {
        if (!DAY.test(day) || !(await dayMood(day))) throw missing();
        throw stale();
      }
      if (row.rev !== expected) throw stale();
      if (row.entry.mood === null) throw stale();
      const now = ctx.now();
      const note = body.note?.trim();
      await changeJournalInTx(
        db,
        ctx,
        day,
        (before) => {
          const base = before ?? row.entry;
          if (body.void) return { ...base, mood: null, energy: null, checkedInAt: null, updatedAt: now };
          const next: JournalEntry = { ...base, updatedAt: now };
          if (body.mood !== undefined && body.mood !== base.mood) {
            next.mood = body.mood as MoodLevel;
            next.checkedInAt = now;
          }
          if (body.energy !== undefined) next.energy = energyOf(body.energy);
          if (note) next.text = appendJournalLine(base.text, note);
          return next;
        },
        emit,
      );
      const found = await dayMood(day);
      if (!found) throw missing();
      return structuredClone(moodRecord(found.entry, found.rev, found.state, true));
    });
  }

  const moods = {
    /** Backend journal.repository.ts:221-252: RECORDED moods by default, `state: "VOID"` lists cleared ones; `to` is exclusive. */
    async getAll(init: { query?: { from?: string; to?: string; state?: "RECORDED" | "VOID"; mood?: string; energy?: string; limit?: string; cursor?: string } } = {}): Promise<Page<MoodRecordDto>> {
      const query = init.query;
      const window = range(query);
      const state = query?.state ?? "RECORDED";
      if (state !== "RECORDED" && state !== "VOID") throw bad();
      const days = new Set<string>();
      for (const row of await journalTable(db).toArray()) days.add(row.id);
      if (state === "VOID") for (const ref of await journalRevisionsTable(db).orderBy("ref").uniqueKeys()) if (DAY.test(String(ref))) days.add(String(ref));
      const items: MoodRecordDto[] = [];
      for (const day of days) {
        const found = await dayMood(day);
        if (found?.state === state) items.push(moodRecord(found.entry, found.rev, state, true));
      }
      const listed = items
        .filter((item) => !window || (window.from <= item.localDate && item.localDate < window.to))
        .filter((item) => !query?.mood || String(item.mood) === query.mood)
        .filter((item) => !query?.energy || String(item.energy) === query.energy)
        .sort(byDay);
      return structuredClone(page(listed, query));
    },

    async getById(init: { path: { id: string } }): Promise<MoodRecordDto> {
      const found = DAY.test(init.path.id) ? await dayMood(init.path.id) : null;
      if (!found) throw missing();
      return structuredClone(moodRecord(found.entry, found.rev, found.state, true));
    },

    updateById: updateMood,

    async removeById(init: { path: { id: string }; header?: Header; body?: unknown }): Promise<MoodRecordDto> {
      return updateMood({ path: init.path, header: init.header, body: { void: true } });
    },

    /** Backend journal.repository.ts:253-277: the mood's revisions ascending (only writes that changed mood / energy / state). */
    async getByIdHistory(init: { path: { id: string }; query?: { limit?: string; cursor?: string } }): Promise<Page<MoodRecordDto>> {
      const day = init.path.id;
      if (!DAY.test(day) || !(await dayMood(day))) throw missing();
      const items: MoodRecordDto[] = [];
      let last: string | undefined;
      let lastRecorded: JournalEntry | undefined;
      for (const snapshot of await daySnapshots(day)) {
        const entry = snapshot.entry;
        const recorded = !!entry && !snapshot.deleted && entry.mood !== null;
        const key = recorded ? `${entry!.mood}|${entry!.energy}` : "void";
        if (key === last || (key === "void" && last === undefined)) continue;
        last = key;
        // A voided mood keeps the values it had (the Backend appends a VOID revision of the same mood).
        if (recorded) lastRecorded = entry;
        items.push(moodRecord(recorded ? entry! : lastRecorded!, snapshot.rev, recorded ? "RECORDED" : "VOID", false));
      }
      if (items.length) items[items.length - 1] = { ...items[items.length - 1]!, current: true };
      return structuredClone(page(items, init.query));
    },
  };

  return { journal, moods };
}

export type LocalJournalRecords = ReturnType<typeof createLocalJournalRecords>;
export type { JournalRow };
