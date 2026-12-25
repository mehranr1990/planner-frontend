import { isHiddenRecurrenceMaster } from "../tasks/recurrence-markers";
import { ApiHttpError } from "@/api/errors";
import type { Goal, Task } from "@/data/domain";
import type { Repositories } from "@/data/repositories";
import type { LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import type { GoalRow, InboxRow } from "../capture/rows";
import type { JournalRecordRow, JournalRow, NoteRow } from "../notes/rows";
import type { LocalRepoContext } from "../shared/context";
import { toTask, type TaskRow } from "../shared/task-rows";

/*
 * Local Personal search with the shape of GET /search/personal (what the command palette calls through
 * `personalGap.search.personal`): literal, case-insensitive text search over this device's records.
 * Notes, Tasks, Goals and untriaged Capture are searched by default; Journal and Mood only with the explicit
 * `includeJournal` / `includeMood` = "true" (a private type asked for without its flag is a 400), at most 100 hits per
 * page, bounded snippets, no counts. PRIVACY: the query, snippets and record text are never logged or put in an
 * error; failures are plain ApiHttpError statuses. A kind whose source refuses is listed in `unavailable` (not in
 * `sources`), so a missing source is never mistaken for "no matches".
 */

export type SearchKind = "NOTE" | "TASK" | "GOAL" | "CAPTURE" | "JOURNAL" | "MOOD";
const KINDS: readonly SearchKind[] = ["NOTE", "TASK", "GOAL", "CAPTURE", "JOURNAL", "MOOD"];
const DEFAULT_KINDS: readonly SearchKind[] = ["NOTE", "TASK", "GOAL", "CAPTURE"];
const MAX_QUERY = 200;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 25;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 100;

export interface PersonalSearchInit {
  query: { q: string; types?: string; includeJournal?: "true" | "false"; includeMood?: "true" | "false"; limit?: string; cursor?: string };
  signal?: AbortSignal;
}

export interface PersonalSearchHit {
  kind: SearchKind;
  id: string;
  revision: number;
  title: string | null;
  snippet: string;
  /** ISO instant. */
  createdAt: string;
  localDate?: string;
}

export interface PersonalSearchPage {
  items: PersonalSearchHit[];
  nextCursor: string | null;
  /** Kinds that were searched. */
  sources: SearchKind[];
  /** Extra (not in the API): requested kinds whose local source refused. */
  unavailable: SearchKind[];
}

const bad = () => new ApiHttpError(400, undefined, undefined);

/** Not a security hash: binds a cursor to its query and kinds so a stale one is rejected. */
function fingerprint(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

function snippetOf(text: string, needle: string): string | null {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(needle);
  if (at < 0) return null;
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(flat.length, at + needle.length + SNIPPET_AFTER);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** The first of `fields` containing the needle, as a snippet. */
function firstMatch(fields: readonly (string | null | undefined)[], needle: string): string | null {
  for (const field of fields) {
    if (!field) continue;
    const found = snippetOf(field, needle);
    if (found) return found;
  }
  return null;
}

const EPOCH = new Date(0).toISOString();
const iso = (ms: number) => new Date(ms).toISOString();

export function createLocalPersonalSearch(
  db: LocalDb,
  _ctx: LocalRepoContext,
  _repos?: Pick<Repositories, "tasks" | "goals" | "journal">,
): { personal(init: PersonalSearchInit): Promise<PersonalSearchPage> } {
  async function collect(kind: SearchKind, needle: string): Promise<PersonalSearchHit[]> {
    const hits: PersonalSearchHit[] = [];
    switch (kind) {
      case "TASK": {
        for (const row of await db.table<TaskRow, string>("tasks").toArray()) {
          if (isHiddenRecurrenceMaster(row)) continue; // the series master is not a task of its own
          const task: Task = toTask(row);
          const snippet = firstMatch([task.title, task.description, ...(task.labels ?? [])], needle);
          if (snippet) hits.push({ kind, id: task.id, revision: row.rev, title: task.title, snippet, createdAt: task.createdAt ?? EPOCH });
        }
        break;
      }
      case "NOTE": {
        for (const row of await db.table<NoteRow, string>("notesNotes").toArray()) {
          if (row.note.state !== "ACTIVE") continue;
          const snippet = firstMatch([row.note.title, row.note.content.content], needle);
          if (snippet) hits.push({ kind, id: row.note.id, revision: row.note.revision, title: row.note.title, snippet, createdAt: row.note.createdAt });
        }
        break;
      }
      case "GOAL": {
        for (const row of await db.table<GoalRow, string>("captureGoals").toArray()) {
          if (row.lifecycle !== "active") continue;
          const goal: Goal = row;
          const snippet = firstMatch([goal.title, goal.target, goal.nextStep, ...(goal.milestones ?? []).map((m) => m.title)], needle);
          if (snippet) hits.push({ kind, id: goal.id, revision: row.rev, title: goal.title, snippet, createdAt: iso(row.updatedAt) });
        }
        break;
      }
      case "CAPTURE": {
        for (const row of await db.table<InboxRow, string>("captureInbox").toArray()) {
          if (row.state !== "untriaged") continue;
          const snippet = firstMatch([row.text], needle);
          if (snippet) hits.push({ kind, id: row.id, revision: row.rev, title: null, snippet, createdAt: row.capturedAt });
        }
        break;
      }
      case "JOURNAL": {
        for (const row of await db.table<JournalRow, string>("notesJournal").toArray()) {
          const e = row.entry;
          const snippet = firstMatch([e.text, e.wentWell, ...e.tags.map((tag) => `#${tag}`), ...e.prompts.map((p) => p.answer)], needle);
          if (snippet) hits.push({ kind, id: row.id, revision: row.rev, title: null, snippet, createdAt: e.updatedAt, localDate: e.day });
        }
        // FREEFORM records (several per day, title + Markdown) share the JOURNAL opt-in; a removed record is not found.
        for (const row of await db.table<JournalRecordRow, string>("notesJournalRecords").toArray()) {
          if (row.deleted) continue;
          const snippet = firstMatch([row.title, row.content], needle);
          if (snippet) hits.push({ kind, id: row.id, revision: row.rev, title: row.title, snippet, createdAt: row.createdAt, localDate: row.day });
        }
        break;
      }
      case "MOOD": {
        // A mood check-in has no text of its own: its "reflection" is the optional note on the day's entry.
        for (const row of await db.table<JournalRow, string>("notesJournal").toArray()) {
          const e = row.entry;
          if (e.mood === null) continue;
          const snippet = firstMatch([e.wentWell], needle);
          if (snippet) hits.push({ kind, id: row.id, revision: row.rev, title: null, snippet, createdAt: e.checkedInAt ?? e.updatedAt, localDate: e.day });
        }
        break;
      }
    }
    return hits;
  }

  return {
    async personal({ query }) {
      const needle = (query.q ?? "").trim().toLowerCase();
      if (!needle || needle.length > MAX_QUERY) throw bad();
      const limit = query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw bad();
      const journalOn = query.includeJournal === "true";
      const moodOn = query.includeMood === "true";
      if (query.includeJournal && query.includeJournal !== "true" && query.includeJournal !== "false") throw bad();
      if (query.includeMood && query.includeMood !== "true" && query.includeMood !== "false") throw bad();
      let kinds: SearchKind[];
      if (query.types === undefined || query.types === "") {
        kinds = [...DEFAULT_KINDS, ...(journalOn ? (["JOURNAL"] as const) : []), ...(moodOn ? (["MOOD"] as const) : [])];
      } else {
        kinds = [];
        for (const part of query.types.split(",")) {
          const kind = part.trim().toUpperCase() as SearchKind;
          if (!KINDS.includes(kind)) throw bad();
          if (!kinds.includes(kind)) kinds.push(kind);
        }
        // A private type needs its own explicit opt-in.
        if ((kinds.includes("JOURNAL") && !journalOn) || (kinds.includes("MOOD") && !moodOn)) throw bad();
      }
      const bound = fingerprint(`${needle}|${[...kinds].sort().join(",")}`);
      let offset = 0;
      if (query.cursor) {
        const [tag, raw] = query.cursor.split(".");
        offset = Number(raw);
        if (tag !== bound || !Number.isInteger(offset) || offset < 0) throw bad();
      }

      const all: PersonalSearchHit[] = [];
      const searched: SearchKind[] = [];
      const unavailable: SearchKind[] = [];
      for (const kind of kinds) {
        try {
          all.push(...(await collect(kind, needle)));
          searched.push(kind);
        } catch (error) {
          if (error instanceof LocalUnavailableError) unavailable.push(kind);
          // A lane whose table is not installed: same as refusing.
          else if ((error as { name?: string } | null)?.name === "InvalidTableError") unavailable.push(kind);
          else throw error;
        }
      }
      // Newest first; kind and id break ties so a cursor stays stable.
      all.sort((a, b) => (a.createdAt === b.createdAt ? (a.kind === b.kind ? (a.id < b.id ? -1 : 1) : a.kind < b.kind ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1));
      const items = all.slice(offset, offset + limit);
      const next = offset + limit;
      return { items, nextCursor: next < all.length ? `${bound}.${next}` : null, sources: searched, unavailable };
    },
  };
}
