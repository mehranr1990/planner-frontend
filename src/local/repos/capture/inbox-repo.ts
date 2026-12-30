import type { InboxItem, InboxState, TaskPriority } from "@/data/domain";
import { RepositoryError, type InboxRepository } from "@/data/repositories";
import type { LocalDb } from "../../db";
import { pageDayOf } from "@/features/brain-dump/domain/brain-dump";
import { LocalUnavailableError } from "../errors";
import { appendJournalLineInTx, createNoteInTx, journalWriteTables, notesWriteTables, unwrapRepositoryError, validateJournalAppend, validateNewNote } from "../notes";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { convertInboxElsewhere, type TriageBody } from "./inbox-convert";
import { effective, insertInbox, loadInbox, saveInbox } from "./inbox-store";
import { atomic, inboxTable, toInboxItem, unique, type InboxRow } from "./rows";
import { createConvertedTask, requirePersonalTask, validateConversionTask } from "./task-build";

/*
 * Local Inbox (P07). Mirrors the mock: untriaged / snoozed / archived / processed / dropped, snooze wake-ups at read
 * time, restore as the one Undo. Deviations are honest refusals: destinations that have no local store yet
 * (notes, events, reminders) and everything that would target a Project.
 */

export function createLocalInboxRepository(db: LocalDb, ctx: LocalRepoContext): InboxRepository {
  const tables = () => [inboxTable(db), tasksTable(db), ...notesWriteTables(db), ...journalWriteTables(db)];

  async function visible(): Promise<InboxItem[]> {
    const nowMs = Date.parse(ctx.now());
    const rows = (await inboxTable(db).toArray()).map((row) => effective(row, nowMs));
    return rows
      .sort((a, b) => Number(Boolean(b.backFromSnooze)) - Number(Boolean(a.backFromSnooze)) || Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || b.seq - a.seq)
      .map(toInboxItem);
  }

  /** Loads the items, applies `change` to copies and stores them, all in one transaction. */
  async function change(ids: readonly string[], apply: (view: InboxRow) => void): Promise<InboxItem[]> {
    const wanted = unique(ids);
    return atomic(db, tables(), async (emit) => {
      const loaded = await loadInbox(db, ctx, wanted);
      const out: InboxItem[] = [];
      for (const { stored, view } of loaded) {
        apply(view);
        out.push(await saveInbox(db, ctx, emit, stored, view));
      }
      return ids.map((id) => out[wanted.indexOf(id)]!);
    });
  }

  /** Inbox -> Note: the note (create op) and the processed marker (update op) commit together. */
  async function convertToNote(id: string, title: string | undefined, sourceText: string | undefined): Promise<InboxItem> {
    return atomic(db, tables(), async (emit) => {
      const [{ stored, view }] = await loadInbox(db, ctx, [id]);
      if (sourceText !== undefined && view.text !== sourceText) throw new RepositoryError("conflict", "Capture changed; reload before converting");
      if (view.state === "processed") {
        if (view.processedTo === "note" && view.destinationId) return toInboxItem(view);
        throw new RepositoryError("invalid", "The capture has already been converted to another target");
      }
      if (view.state === "dropped") throw new RepositoryError("invalid", "Restore this capture before converting");
      const input = { title: (title ?? view.text.split("\n")[0]!).trim().slice(0, 300), content: { format: "MARKDOWN" as const, version: 1 as const, content: view.text } };
      validateNewNote(input);
      const note = await createNoteInTx(db, ctx, input, emit);
      view.state = "processed";
      view.processedTo = "note";
      view.destinationId = note.id;
      delete view.snoozedUntil;
      delete view.backFromSnooze;
      return saveInbox(db, ctx, emit, stored, view);
    }).catch((error) => {
      throw unwrapRepositoryError(error);
    });
  }

  return {
    async list(state?: InboxState) {
      const items = await visible();
      return items.filter((item) => (state ? item.state === state : item.state !== "processed" && item.state !== "dropped"));
    },

    async count() {
      return (await visible()).filter((item) => item.state === "untriaged").length;
    },

    async capture({ text, source = "quick-add" }) {
      if (text.trim() === "") throw new RepositoryError("invalid", "A capture needs text");
      return atomic(db, tables(), (emit) => insertInbox(db, ctx, emit, text, source));
    },

    async snooze(ids, until) {
      if (Number.isNaN(Date.parse(until))) throw new RepositoryError("invalid", `Not an instant: "${until}"`);
      return change(ids, (item) => {
        item.state = "snoozed";
        item.snoozedUntil = until;
        delete item.backFromSnooze;
      });
    },

    async archive(ids) {
      return change(ids, (item) => {
        item.state = "archived";
        delete item.snoozedUntil;
      });
    },

    async process(id, { to, taskId }) {
      // No local store behind these yet: marking the item processed would lose it without creating anything.
      if (to === "event" || to === "reminder") throw new LocalUnavailableError(to === "event" ? "calendar events" : "reminders");
      // A note destination creates the note itself (title = first line), in the same transaction as the marker.
      if (to === "note") return convertToNote(id, undefined, undefined);
      if (to === "task" && !taskId) throw new RepositoryError("invalid", "A task destination needs the created task");
      return atomic(db, tables(), async (emit) => {
        // The task (when given) is verified inside the same transaction that marks the item.
        if (taskId) await requirePersonalTask(db, taskId);
        const [{ stored, view }] = await loadInbox(db, ctx, [id]);
        view.state = "processed";
        view.processedTo = to;
        if (taskId) view.taskId = taskId;
        // The screen wrote the line first; which day's entry or page it went to is what Sync names.
        if (to === "journal") view.destinationDay = ctx.today();
        if (to === "brain-dump") view.destinationDay = pageDayOf(ctx.now());
        delete view.snoozedUntil;
        return saveInbox(db, ctx, emit, stored, view);
      });
    },

    async drop(id) {
      return (await change([id], (item) => void (item.state = "dropped")))[0]!;
    },

    async restore(ids) {
      return change(ids, (item) => {
        item.state = "untriaged";
        delete item.snoozedUntil;
        delete item.processedTo;
        delete item.taskId;
        delete item.destinationId;
        delete item.destinationDay;
        delete item.backFromSnooze;
      });
    },

    /** The online dialog's triage (inbox.convert): Task / Note reuse the atomic paths, the rest is one transaction in inbox-convert.ts. */
    async convert(id, body: TriageBody, sourceText) {
      if (body.action === "CREATE_NOTE") return convertToNote(id, body.note.title, sourceText);
      if (body.action === "CREATE_TASK") {
        const priority = body.task.priority && body.task.priority !== "NONE" ? (body.task.priority.toLowerCase() as TaskPriority) : null;
        return convertToTask(id, { title: body.task.title, sourceText, date: body.task.scheduledDate ?? null, priority });
      }
      return convertInboxElsewhere(db, ctx, id, body, sourceText);
    },

    /** The new task and the processed marker commit together (one transaction, two ops: task create + inbox update). */
    async atomicConvert(id, input) {
      if (input.to === "note") return convertToNote(id, input.title, input.sourceText);
      return convertToTask(id, input);
    },
  };

  async function convertToTask(id: string, input: { title: string; sourceText?: string; date?: string | null; time?: string | null; priority?: TaskPriority | null }): Promise<InboxItem> {
    const title = input.title.trim();
    if (!title) throw new RepositoryError("invalid", "A conversion needs a title");
    const fields = { title, date: input.date ?? null, time: input.time ?? null, priority: input.priority ?? null };
    validateConversionTask(fields);
    return atomic(db, tables(), async (emit) => {
      const [{ stored, view }] = await loadInbox(db, ctx, [id]);
      if (input.sourceText !== undefined && view.text !== input.sourceText) {
        throw new RepositoryError("conflict", "Capture changed; reload before converting");
      }
      if (view.state === "processed") {
        // Same destination again is a no-op (idempotent retry); another destination is refused.
        if (view.processedTo === "task" && view.taskId) return toInboxItem(view);
        throw new RepositoryError("invalid", "The capture has already been converted to another target");
      }
      if (view.state === "dropped") throw new RepositoryError("invalid", "Restore this capture before converting");
      const task = await createConvertedTask(db, ctx, emit, fields, view.source === "voice" ? "inbox-voice" : "inbox", {
        // The original capture stays readable on the task when the title is only a part of it.
        description: view.text !== title ? view.text : undefined,
      });
      view.state = "processed";
      view.processedTo = "task";
      view.taskId = task.id;
      delete view.snoozedUntil;
      delete view.backFromSnooze;
      return saveInbox(db, ctx, emit, stored, view);
    });
  }
}

/**
 * Inbox -> Journal as ONE transaction: the line is appended to the day's entry (journal op) and the item is marked
 * processed (inbox op). The Inbox screen still appends through the journal repo then calls `process` (two calls);
 * a screen wired to this cannot leave a captured line both in the journal and still in the Inbox.
 */
export async function convertInboxToJournal(db: LocalDb, ctx: LocalRepoContext, id: string, day: string): Promise<{ item: InboxItem; entry: import("@/data/domain").JournalEntry; previous: import("@/data/domain").JournalEntry | null }> {
  return atomic(db, [inboxTable(db), ...journalWriteTables(db)], async (emit) => {
    const [{ stored, view }] = await loadInbox(db, ctx, [id]);
    if (view.state === "processed" || view.state === "dropped") throw new RepositoryError("invalid", "Only a capture still in the Inbox can be sent to the Journal");
    validateJournalAppend(day, view.text);
    const { entry, previous } = await appendJournalLineInTx(db, ctx, day, view.text, emit);
    view.state = "processed";
    view.processedTo = "journal";
    view.destinationDay = day;
    delete view.snoozedUntil;
    delete view.backFromSnooze;
    return { item: await saveInbox(db, ctx, emit, stored, view), entry, previous };
  }).catch((error) => {
    throw unwrapRepositoryError(error);
  });
}
