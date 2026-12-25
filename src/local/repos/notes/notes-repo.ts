import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "@/data/repositories";
import { LocalStorageError, writeAtomic, type EmitOp, type LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import {
  foldersTable,
  notesTable,
  notesWriteTables,
  revisionsTable,
  type FolderDto,
  type FolderRow,
  type NoteDto,
  type NoteRow,
} from "./rows";
import { validContent, validTitle } from "./writing-rules";

/*
 * Local Notes + folders, shaped like the API client the Notes screen calls (`personalGap.notes` / `.folders`,
 * see src/data/api/api-personal-gap-services.ts): the same method names, `{ path, query, header, body }` inits and
 * DTOs, so the screen is reused unchanged. The RULES mirror the Backend (planner-backend/apps/api/src/modules/notes,
 * cited per rule below): same status for the same mistake (404 missing, 409 stale / state conflict, 400 invalid).
 * Local differences (INTERFACE.md): `If-Match` is checked against the local rev, `Idempotency-Key` is ignored,
 * spaceId / createdByUserId / revisionId have no honest local value. PRIVACY: note text never enters an error
 * message; outbox payloads carry ids and revisions only.
 *
 * Content search: the notes list declares NO text parameter (openapi GET /api/v1/notes: cursor, limit, state, folderId,
 * taskId, goalId; Backend writing.ts:90-95). The screen filters the loaded pages itself (notes-screen.tsx:41) and says
 * so (:61), so local and online behave the same; server-side text search is /search/personal (search lane).
 */

const LOCAL_ID = "local";
const FOLDER_MAX = 1000;
const FOLDER_DEPTH = 5;
const POSITION_MAX = 9999;
const NOTE_STATES = ["ACTIVE", "ARCHIVED", "DELETED"] as const;
const NOTE_PATCH_KEYS = ["title", "content", "folderId", "taskId", "goalId", "state"];
const FOLDER_PATCH_KEYS = ["title", "parentId", "position", "state"];

export interface NewNoteInput {
  title: string;
  content: { format: "MARKDOWN"; version: 1; content: string };
  folderId?: string | null;
  taskId?: string | null;
  goalId?: string | null;
}

export interface NotePatchInput {
  title?: string;
  content?: { format: "MARKDOWN"; version: 1; content: string };
  folderId?: string | null;
  taskId?: string | null;
  goalId?: string | null;
  state?: NoteDto["state"];
}

export interface NewFolderInput {
  title: string;
  parentId?: string | null;
  position?: number;
}

export interface FolderPatchInput {
  title?: string;
  parentId?: string | null;
  position?: number;
  state?: FolderDto["state"];
}

type Page<T> = { items: T[]; nextCursor: string | null };
type Header = Record<string, string> | undefined;

const bad = () => new ApiHttpError(400, undefined, undefined);
const missing = () => new ApiHttpError(404, undefined, undefined);
const stale = () => new ApiHttpError(409, undefined, undefined);

/** `If-Match: "3"` -> 3; a missing or malformed header is a 400 (Backend notes.controller.ts:419-423). */
function ifMatch(header: Header): number {
  const raw = header?.["If-Match"] ?? header?.["if-match"];
  const rev = Number(String(raw ?? "").replace(/^W\//, "").replace(/"/g, ""));
  if (!Number.isInteger(rev) || rev < 1) throw bad();
  return rev;
}

function page<T>(items: T[], query: { limit?: string; cursor?: string } | undefined): Page<T> {
  const limit = Math.min(Math.max(Number(query?.limit ?? 25) || 25, 1), 100);
  const start = Math.max(Number(query?.cursor ?? 0) || 0, 0);
  const slice = items.slice(start, start + limit);
  return { items: slice, nextCursor: start + limit < items.length ? String(start + limit) : null };
}

/** The error a transaction threw, with the rule errors (ApiHttpError / RepositoryError) unwrapped from LocalStorageError. */
function unwrap(error: unknown): unknown {
  if (error instanceof LocalStorageError && (error.cause instanceof ApiHttpError || error.cause instanceof RepositoryError)) return error.cause;
  return error;
}

/** HTTP face of a rule error: not-found -> 404, any other RepositoryError -> 400 (the caller's mistake). */
function asHttp(error: unknown): unknown {
  const cause = unwrap(error);
  if (cause instanceof RepositoryError) return cause.code === "not-found" ? missing() : bad();
  return cause;
}

const outboxPayload = (id: string, rev: number) => ({ id, rev });
const byCreated = <T extends { id: string }>(created: (item: T) => string) => (a: T, b: T) => created(a).localeCompare(created(b)) || (a.id < b.id ? -1 : 1);

/** Validates a new note's fields (no I/O); lane C calls it before its own transaction. */
export function validateNewNote(input: NewNoteInput): { title: string; content: string } {
  if (!validTitle(input.title)) throw new RepositoryError("invalid", "A note needs a title of up to 300 characters");
  if (!validContent(input.content.content)) throw new RepositoryError("invalid", "A note is limited to 50,000 characters of plain Markdown");
  return { title: input.title.trim(), content: input.content.content };
}

/**
 * Backend notes.service.ts:24-39 (`refs`), only for references that CHANGE: a folder must exist (404) and be ACTIVE
 * (400); a task / goal must exist (404; a removed task has no row, its tombstone is not a live target; goals are
 * not lifecycle-checked, personal-goals.repository.ts:13-25). Runs inside the writing transaction.
 */
async function requireRefs(db: LocalDb, next: { folderId: string | null; taskId: string | null; goalId: string | null }, before: NoteDto | null): Promise<void> {
  if (next.folderId && next.folderId !== before?.folderId) {
    const folder = await foldersTable(db).get(next.folderId);
    if (!folder) throw new RepositoryError("not-found", "Unknown folder");
    if (folder.folder.state !== "ACTIVE") throw new RepositoryError("invalid", "The folder is archived");
  }
  if (next.taskId && next.taskId !== before?.taskId && !(await db.table("tasks").get(next.taskId))) throw new RepositoryError("not-found", "Unknown task");
  if (next.goalId && next.goalId !== before?.goalId && !(await db.table("captureGoals").get(next.goalId))) throw new RepositoryError("not-found", "Unknown goal");
}

/**
 * Lane C hook (Inbox / Brain Dump -> Note): creates a note inside the caller's transaction. The transaction must
 * declare `notesWriteTables(db)`. Throws RepositoryError("invalid" | "not-found") before writing anything.
 */
export async function createNoteInTx(db: LocalDb, ctx: LocalRepoContext, input: NewNoteInput, emit: EmitOp): Promise<NoteDto> {
  const { title, content } = validateNewNote(input);
  const refs = { folderId: input.folderId ?? null, taskId: input.taskId ?? null, goalId: input.goalId ?? null };
  await requireRefs(db, refs, null);
  const now = ctx.now();
  const id = ctx.newId();
  const note: NoteDto = {
    id,
    revisionId: `${id}:1`,
    previousRevisionId: null,
    spaceId: LOCAL_ID,
    createdByUserId: LOCAL_ID,
    revision: 1,
    current: true,
    createdAt: now,
    recordedAt: now,
    title,
    content: { format: "MARKDOWN", version: 1, content },
    ...refs,
    state: "ACTIVE",
  };
  const row: NoteRow = { id, rev: 1, updatedAt: ctx.clock(), note };
  await notesTable(db).add(row);
  emit({ entityType: "note", entityId: id, op: "create", payload: outboxPayload(id, 1) });
  return structuredClone(note);
}

/** Backend domain/folders.ts:2-18: every folder's chain ends at a root within `maxDepth`, without cycles or unknown parents. */
function validFolders(nodes: Array<{ id: string; parentId: string | null }>, maxDepth: number): boolean {
  const parents = new Map(nodes.map((node) => [node.id, node.parentId]));
  for (const node of nodes) {
    let id: string | null = node.id;
    const path = new Set<string>();
    while (id !== null) {
      if (path.has(id) || !parents.has(id)) return false;
      path.add(id);
      if (path.size > maxDepth) return false;
      id = parents.get(id) ?? null;
    }
  }
  return true;
}

const onlyKeys = (value: object, allowed: string[]) => Object.keys(value).every((key) => allowed.includes(key));
const isId = (value: unknown): value is string | null => value === null || (typeof value === "string" && value.length > 0);

export function createLocalNotesRepository(db: LocalDb, ctx: LocalRepoContext) {
  async function write<T>(tables: ReturnType<typeof notesWriteTables>, work: (emit: EmitOp) => Promise<T>): Promise<T> {
    try {
      return await writeAtomic(db, tables, (_tx, emit) => work(emit));
    } catch (error) {
      throw asHttp(error);
    }
  }

  /** Stores the next version of a note (revision + 1) and keeps the previous one in the history table. */
  async function putNoteVersion(row: NoteRow, next: Partial<NoteDto>, emit: EmitOp, op: "update" | "delete"): Promise<NoteDto> {
    const previous = row.note;
    const revision = row.rev + 1;
    const note: NoteDto = {
      ...previous,
      ...next,
      revision,
      revisionId: `${row.id}:${revision}`,
      previousRevisionId: previous.revisionId,
      // Backend notes.repository.ts:250-252: recordedAt never moves backwards.
      recordedAt: ctx.now() > previous.recordedAt ? ctx.now() : previous.recordedAt,
      current: true,
    };
    await revisionsTable(db).put({ id: previous.revisionId, noteId: row.id, note: { ...previous, current: false } });
    await notesTable(db).put({ id: row.id, rev: revision, updatedAt: ctx.clock(), note });
    emit({ entityType: "note", entityId: row.id, op, baseRev: row.rev, payload: outboxPayload(row.id, revision) });
    return structuredClone(note);
  }

  const notes = {
    /**
     * Backend notes.repository.ts:169-192: current notes of ONE state (ACTIVE by default), optional folder / task /
     * goal filter (an unknown id is a 404, a removed task is still a valid filter), oldest first. No text parameter.
     */
    async getAll(init: { query?: { limit?: string; cursor?: string; state?: NoteDto["state"]; folderId?: string; taskId?: string; goalId?: string } } = {}): Promise<Page<NoteDto>> {
      const query = init.query;
      if (query?.state && !NOTE_STATES.includes(query.state)) throw bad();
      if (query?.folderId && !(await foldersTable(db).get(query.folderId))) throw missing();
      if (query?.taskId && !(await db.table("tasks").get(query.taskId)) && !(await db.table("tombstones").get(query.taskId))) throw missing();
      if (query?.goalId && !(await db.table("captureGoals").get(query.goalId))) throw missing();
      const state = query?.state ?? "ACTIVE";
      const rows = await notesTable(db).toArray();
      const items = rows
        .map((row) => row.note)
        .filter((note) => note.state === state)
        .filter((note) => !query?.folderId || note.folderId === query.folderId)
        .filter((note) => !query?.taskId || note.taskId === query.taskId)
        .filter((note) => !query?.goalId || note.goalId === query.goalId)
        .sort(byCreated((note) => note.createdAt));
      return structuredClone(page(items, query));
    },
    async create(init: { body: NewNoteInput; header?: Header }): Promise<NoteDto> {
      const { body } = init;
      if (!onlyKeys(body, ["title", "content", "folderId", "taskId", "goalId"]) || !isId(body.folderId ?? null) || !isId(body.taskId ?? null) || !isId(body.goalId ?? null)) throw bad();
      try {
        validateNewNote(body);
      } catch {
        throw bad();
      }
      return write(notesWriteTables(db), (emit) => createNoteInTx(db, ctx, body, emit));
    },
    /** Backend notes.service.ts:51-57: a DELETED note is a 404 unless `includeDeleted=true`. */
    async getById(init: { path: { id: string }; query?: { includeDeleted?: string } }): Promise<NoteDto> {
      const row = await notesTable(db).get(init.path.id);
      if (!row || (row.note.state === "DELETED" && init.query?.includeDeleted !== "true")) throw missing();
      return structuredClone(row.note);
    },
    /** Backend notes.service.ts:62-86 (patch): revision 409, DELETED only revivable with state ACTIVE, refs checked when they change. */
    async updateById(init: { path: { id: string }; header?: Header; body: NotePatchInput }): Promise<NoteDto> {
      const expected = ifMatch(init.header);
      const { body } = init;
      if (!onlyKeys(body, NOTE_PATCH_KEYS) || Object.keys(body).length === 0) throw bad();
      if (body.title !== undefined && !validTitle(body.title)) throw bad();
      if (body.content !== undefined && (body.content?.format !== "MARKDOWN" || body.content.version !== 1 || !validContent(body.content.content))) throw bad();
      if (body.state !== undefined && !NOTE_STATES.includes(body.state)) throw bad();
      for (const key of ["folderId", "taskId", "goalId"] as const) if (body[key] !== undefined && !isId(body[key])) throw bad();
      return write(notesWriteTables(db), async (emit) => {
        const row = await notesTable(db).get(init.path.id);
        if (!row) throw missing();
        if (row.rev !== expected) throw stale();
        if (row.note.state === "DELETED" && body.state !== "ACTIVE") throw stale();
        const next: Partial<NoteDto> = {};
        if (body.title !== undefined) next.title = body.title.trim();
        if (body.content) next.content = { format: "MARKDOWN", version: 1, content: body.content.content };
        if (body.folderId !== undefined) next.folderId = body.folderId;
        if (body.taskId !== undefined) next.taskId = body.taskId;
        if (body.goalId !== undefined) next.goalId = body.goalId;
        if (body.state !== undefined) next.state = body.state;
        await requireRefs(db, { folderId: next.folderId ?? row.note.folderId, taskId: next.taskId ?? row.note.taskId, goalId: next.goalId ?? row.note.goalId }, row.note);
        return putNoteVersion(row, next, emit, next.state === "DELETED" ? "delete" : "update");
      });
    },
    /**
     * DELETE appends a DELETED revision (Backend notes.controller.ts:494-511 sends `{ state: "DELETED" }`): the note
     * leaves every default list, stays readable with `includeDeleted=true`, history is kept. The screen's "Archive".
     */
    async removeById(init: { path: { id: string }; header?: Header; body?: unknown }): Promise<NoteDto> {
      const expected = ifMatch(init.header);
      return write(notesWriteTables(db), async (emit) => {
        const row = await notesTable(db).get(init.path.id);
        if (!row) throw missing();
        if (row.rev !== expected || row.note.state === "DELETED") throw stale();
        return putNoteVersion(row, { state: "DELETED" }, emit, "delete");
      });
    },
    /** Backend notes.repository.ts:193-217: EVERY revision ascending, the current one included (`current: true`). */
    async getByIdHistory(init: { path: { id: string }; query?: { limit?: string; cursor?: string } }): Promise<Page<NoteDto>> {
      const row = await notesTable(db).get(init.path.id);
      if (!row) throw missing();
      const previous = await revisionsTable(db).where("noteId").equals(init.path.id).toArray();
      const items = [...previous.map((item) => item.note), row.note].sort((a, b) => a.revision - b.revision);
      return structuredClone(page(items, init.query));
    },
  };

  const folders = {
    /** Backend notes.repository.ts:110-122: every folder (archived ones too), oldest first. */
    async getAll(init: { query?: { limit?: string; cursor?: string } } = {}): Promise<Page<FolderDto>> {
      const rows = await foldersTable(db).toArray();
      const items = rows.map((row) => row.folder).sort(byCreated((folder) => folder.createdAt));
      return structuredClone(page(items, init.query));
    },
    /** Backend notes.service.ts:99-126: parent exists (404) and ACTIVE (400), at most 1000 folders, depth 5. */
    async create(init: { body: NewFolderInput; header?: Header }): Promise<FolderDto> {
      const { body } = init;
      const position = body.position ?? 0;
      if (!onlyKeys(body, ["title", "parentId", "position"]) || !validTitle(body.title) || !Number.isInteger(position) || position < 0 || position > POSITION_MAX || !isId(body.parentId ?? null)) throw bad();
      return write(notesWriteTables(db), async (emit) => {
        const all = await foldersTable(db).toArray();
        if (all.length >= FOLDER_MAX) throw bad();
        const parentId = body.parentId ?? null;
        if (parentId) {
          const parent = all.find((row) => row.id === parentId);
          if (!parent) throw missing();
          if (parent.folder.state !== "ACTIVE") throw bad();
        }
        const id = ctx.newId();
        if (!validFolders([...all.map((row) => ({ id: row.id, parentId: row.folder.parentId })), { id, parentId }], FOLDER_DEPTH)) throw bad();
        const now = ctx.now();
        const folder: FolderDto = { id, spaceId: LOCAL_ID, createdByUserId: LOCAL_ID, revision: 1, createdAt: now, updatedAt: now, title: body.title.trim(), parentId, position, state: "ACTIVE" };
        await foldersTable(db).add({ id, rev: 1, updatedAt: ctx.clock(), folder });
        emit({ entityType: "noteFolder", entityId: id, op: "create", payload: outboxPayload(id, 1) });
        return structuredClone(folder);
      });
    },
    async getById(init: { path: { id: string } }): Promise<FolderDto> {
      const row = await foldersTable(db).get(init.path.id);
      if (!row) throw missing();
      return structuredClone(row.folder);
    },
    /**
     * Backend notes.service.ts:127-152: any folder can be edited (an archived one too), `state: "ACTIVE"` restores it,
     * a NEW parent must exist (404) and be ACTIVE (400), the resulting tree must stay valid (depth 5, no cycle).
     */
    async updateById(init: { path: { id: string }; header?: Header; body: FolderPatchInput }): Promise<FolderDto> {
      const expected = ifMatch(init.header);
      return patchFolder(init.path.id, expected, init.body, "update");
    },
    /**
     * DELETE archives the folder (Backend notes.controller.ts:584-601 patches `{ state: "ARCHIVED" }`), nothing
     * cascades: its notes keep their folderId and stay ACTIVE, child folders stay ACTIVE, and the folder stays in
     * the list (archived) so it can be restored with a PATCH `state: "ACTIVE"`. Archiving twice is allowed.
     */
    async removeById(init: { path: { id: string }; header?: Header; body?: unknown }): Promise<FolderDto> {
      return patchFolder(init.path.id, ifMatch(init.header), { state: "ARCHIVED" }, "delete");
    },
  };

  async function patchFolder(id: string, expected: number, body: FolderPatchInput, op: "update" | "delete"): Promise<FolderDto> {
    if (!onlyKeys(body, FOLDER_PATCH_KEYS) || Object.keys(body).length === 0) throw bad();
    if (body.title !== undefined && !validTitle(body.title)) throw bad();
    if (body.position !== undefined && (!Number.isInteger(body.position) || body.position < 0 || body.position > POSITION_MAX)) throw bad();
    if (body.state !== undefined && body.state !== "ACTIVE" && body.state !== "ARCHIVED") throw bad();
    if (body.parentId !== undefined && !isId(body.parentId)) throw bad();
    return write(notesWriteTables(db), async (emit) => {
      const all: FolderRow[] = await foldersTable(db).toArray();
      const row = all.find((item) => item.id === id);
      if (!row) throw missing();
      if (row.rev !== expected) throw stale();
      const parentId = body.parentId === undefined ? row.folder.parentId : body.parentId;
      if (parentId && parentId !== row.folder.parentId) {
        const parent = all.find((item) => item.id === parentId);
        if (!parent) throw missing();
        if (parent.folder.state !== "ACTIVE") throw bad();
      }
      if (!validFolders(all.map((item) => ({ id: item.id, parentId: item.id === id ? parentId : item.folder.parentId })), FOLDER_DEPTH)) throw bad();
      const folder: FolderDto = {
        ...row.folder,
        revision: row.rev + 1,
        updatedAt: ctx.now(),
        title: body.title === undefined ? row.folder.title : body.title.trim(),
        parentId,
        position: body.position ?? row.folder.position,
        state: body.state ?? row.folder.state,
      };
      await foldersTable(db).put({ id: row.id, rev: row.rev + 1, updatedAt: ctx.clock(), folder });
      emit({
        entityType: "noteFolder",
        entityId: row.id,
        op,
        baseRev: row.rev,
        payload: op === "delete" ? { ...outboxPayload(row.id, row.rev + 1), state: "ARCHIVED" } : outboxPayload(row.id, row.rev + 1),
      });
      return structuredClone(folder);
    });
  }

  return { notes, folders };
}

export type LocalNotesRepository = ReturnType<typeof createLocalNotesRepository>;
