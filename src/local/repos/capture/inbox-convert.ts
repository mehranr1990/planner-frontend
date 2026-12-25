import type { RequestBody } from "@/api/client";
import type { InboxItem } from "@/data/domain";
import { RepositoryError } from "@/data/repositories";
import { diffDays, parseClockTime, parseDay } from "@/lib/dates/clock-time";
import type { EmitOp, LocalDb } from "../../db";
import { LocalUnavailableError } from "../errors";
import { journalTable, journalWriteTables, notesTable } from "../notes/rows";
import { appendJournalLineInTx, unwrapRepositoryError, validateJournalAppend } from "../notes";
import { nextOccurrence } from "../habits/reminder-schedule";
import { remindersTable, type ReminderRow } from "../habits/rows";
import { insertBlock } from "../plan/block-store";
import { scheduleInstants } from "../plan/calendar-expansion";
import { blockTombstones, blocksTable, type CalendarScheduleValue } from "../plan/rows";
import { isValidTimeZone } from "../../rules/wall-time";
import type { LocalRepoContext } from "../shared/context";
import { tasksTable } from "../shared/task-rows";
import { appendBrainDumpLineInTx } from "./brain-dump-repo";
import { loadInbox, saveInbox } from "./inbox-store";
import { atomic, brainDumpTable, inboxTable, toInboxItem, type InboxRow } from "./rows";

/*
 * Inbox triage (`inbox.convert`): the dialog's destinations other than Task / Note (those reuse the repository's
 * own atomicConvert / convertToNote). Every action is ONE transaction: the target write(s) and the capture's
 * processed marker (inbox update op) commit together, so a capture is never both converted and still in the Inbox.
 * A "link" action only points the capture at an existing record whose revision still equals `targetRevision`.
 */
export type TriageBody = RequestBody<"/api/v1/capture/{id}/triage", "post">;
type Action<A extends TriageBody["action"]> = Extract<TriageBody, { action: A }>;

const TITLE_MAX = 300;
const EVENT_DESCRIPTION_MAX = 20000;
const REMINDER_BODY_MAX = 2000;
const MAX_SPAN_DAYS = 366;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/;

const stale = () => new RepositoryError("conflict", "The target changed; reload before converting");

function title(value: string): string {
  const out = value.trim();
  if (!out || out.length > TITLE_MAX) throw new RepositoryError("invalid", "A conversion needs a title (up to 300 characters)");
  return out;
}

/** The capture, checked for a conversion to `kind`; `done` is set when an identical earlier conversion already happened. */
function open(view: InboxRow, sourceText: string | undefined, kind: NonNullable<InboxItem["processedTo"]>): { done: boolean } {
  if (sourceText !== undefined && view.text !== sourceText) throw new RepositoryError("conflict", "Capture changed; reload before converting");
  if (view.state === "processed") {
    if (view.processedTo === kind) return { done: true };
    throw new RepositoryError("invalid", "The capture has already been converted to another target");
  }
  if (view.state === "dropped") throw new RepositoryError("invalid", "Restore this capture before converting");
  return { done: false };
}

function mark(view: InboxRow, kind: NonNullable<InboxItem["processedTo"]>, target: { id?: string; day?: string }): void {
  view.state = "processed";
  view.processedTo = kind;
  if (target.id) view.destinationId = target.id;
  if (target.day) view.destinationDay = target.day;
  delete view.snoozedUntil;
  delete view.backFromSnooze;
}

function eventSchedule(input: Action<"CREATE_EVENT">["event"]["schedule"]): CalendarScheduleValue {
  if (!input || typeof input.timezone !== "string" || !isValidTimeZone(input.timezone)) throw new RepositoryError("invalid", "Bad event time zone");
  if (input.kind === "ALL_DAY") {
    if (parseDay(input.startDate) === null || parseDay(input.endDate) === null) throw new RepositoryError("invalid", "Bad event day");
    const days = diffDays(input.startDate, input.endDate);
    if (days < 1 || days > MAX_SPAN_DAYS) throw new RepositoryError("invalid", "Bad event span");
    return { kind: "ALL_DAY", timezone: input.timezone, startDate: input.startDate, endDate: input.endDate };
  }
  if (!LOCAL_TIME.test(input.localStart) || !LOCAL_TIME.test(input.localEnd)) throw new RepositoryError("invalid", "Bad event time");
  const schedule: CalendarScheduleValue = { kind: "TIMED", timezone: input.timezone, localStart: input.localStart, localEnd: input.localEnd };
  const at = scheduleInstants(schedule);
  // A DST-gap wall time does not exist; an end at or before the start is not an event.
  if (!at || at.endMs <= at.startMs || at.endMs - at.startMs > MAX_SPAN_DAYS * 86_400_000) throw new RepositoryError("invalid", "Bad event time");
  return schedule;
}

function reminderRow(ctx: LocalRepoContext, input: Action<"CREATE_REMINDER">["reminder"]): ReminderRow {
  const text = (input.title ?? "").trim();
  if (!text || text.length > TITLE_MAX) throw new RepositoryError("invalid", "A reminder needs a title (≤ 300)");
  if (input.body && input.body.length > REMINDER_BODY_MAX) throw new RepositoryError("invalid", "Note is too long");
  const channels = input.channels ?? ["IN_APP"];
  // Honest locally: nothing can send email or push without a server.
  if (channels.length === 0 || channels.some((channel) => channel !== "IN_APP")) throw new RepositoryError("invalid", "Only in-app reminders work offline");
  const rule = input.rule;
  let schedule: ReminderRow["schedule"];
  if (rule.kind === "LOCAL") {
    if (rule.recurrence) throw new LocalUnavailableError("repeating reminders from a capture");
    if (parseDay(rule.startDate) === null || parseClockTime(rule.time) === null) throw new RepositoryError("invalid", "Bad reminder day or time");
    schedule = { kind: "local", day: rule.startDate, time: rule.time, repeat: null };
  } else if (rule.kind === "ABSOLUTE") {
    if (Number.isNaN(Date.parse(rule.at))) throw new RepositoryError("invalid", "Bad reminder time");
    schedule = { kind: "at", at: rule.at };
  } else throw new LocalUnavailableError("task-relative reminders from a capture");
  const clock = ctx.clock();
  const row: ReminderRow = {
    id: ctx.newId(),
    rev: 1,
    updatedAt: clock,
    armedAt: clock,
    title: text,
    body: input.body?.trim() || null,
    taskId: null,
    schedule,
    channels: ["inApp"],
    urgent: input.urgent ?? false,
    state: "active",
    nextAt: null,
  };
  row.nextAt = nextOccurrence({ schedule: row.schedule, task: null }, Date.parse(ctx.now()));
  return row;
}

/** Everything except CREATE_TASK / CREATE_NOTE (the repository handles those through its own atomic paths). */
export async function convertInboxElsewhere(db: LocalDb, ctx: LocalRepoContext, id: string, body: TriageBody, sourceText: string | undefined): Promise<InboxItem> {
  const tables = [inboxTable(db), brainDumpTable(db), tasksTable(db), notesTable(db), blocksTable(db), blockTombstones(db), remindersTable(db), ...journalWriteTables(db)];
  return atomic(db, tables, async (emit: EmitOp) => {
    const [{ stored, view }] = await loadInbox(db, ctx, [id]);
    const finish = async (kind: NonNullable<InboxItem["processedTo"]>, target: { id?: string; day?: string }) => {
      mark(view, kind, target);
      return saveInbox(db, ctx, emit, stored, view);
    };
    switch (body.action) {
      case "CREATE_JOURNAL": {
        // One entry per day locally: the capture's text joins the day's entry (the API would create a second document).
        const day = body.journal.localDate ?? ctx.today();
        if (open(view, sourceText, "journal").done) return toInboxItem(view);
        validateJournalAppend(day, view.text);
        await appendJournalLineInTx(db, ctx, day, view.text, emit);
        return finish("journal", { day });
      }
      case "APPEND_JOURNAL": {
        if (open(view, sourceText, "journal").done) return toInboxItem(view);
        const entry = await journalTable(db).get(body.journalId);
        if (!entry) throw new RepositoryError("not-found", "No journal entry");
        if (entry.rev !== body.targetRevision) throw stale();
        const line = body.content.content;
        validateJournalAppend(entry.id, line);
        await appendJournalLineInTx(db, ctx, entry.id, line, emit);
        return finish("journal", { day: entry.id });
      }
      case "LINK_JOURNAL": {
        if (open(view, sourceText, "journal").done) return toInboxItem(view);
        const entry = await journalTable(db).get(body.targetId);
        if (!entry) throw new RepositoryError("not-found", "No journal entry");
        if (entry.rev !== body.targetRevision) throw stale();
        return finish("journal", { day: entry.id });
      }
      case "CREATE_BRAIN_DUMP":
      case "LINK_BRAIN_DUMP": {
        if (open(view, sourceText, "brain-dump").done) return toInboxItem(view);
        const page = await brainDumpTable(db).get(body.day);
        if ((page?.rev ?? 0) !== body.targetRevision) throw stale();
        if (body.action === "LINK_BRAIN_DUMP") {
          if (!page) throw new RepositoryError("not-found", "No Brain Dump page");
        } else await appendBrainDumpLineInTx(db, ctx, emit, body.day, view.text);
        return finish("brain-dump", { day: body.day });
      }
      case "LINK_TASK": {
        if (open(view, sourceText, "task").done) return toInboxItem(view);
        const task = await tasksTable(db).get(body.targetId);
        if (!task) throw new RepositoryError("not-found", "No task");
        if (task.scope !== "personal") throw new LocalUnavailableError("projects");
        if (task.rev !== body.targetRevision) throw stale();
        view.taskId = task.id;
        return finish("task", {});
      }
      case "LINK_NOTE": {
        if (open(view, sourceText, "note").done) return toInboxItem(view);
        const note = await notesTable(db).get(body.targetId);
        if (!note || note.note.state === "DELETED") throw new RepositoryError("not-found", "No note");
        if (note.rev !== body.targetRevision) throw stale();
        return finish("note", { id: note.id });
      }
      case "LINK_EVENT": {
        if (open(view, sourceText, "event").done) return toInboxItem(view);
        const block = await blocksTable(db).get(body.targetId);
        if (!block || block.kind !== "event" || block.calendarKind !== "EVENT") throw new RepositoryError("not-found", "No event");
        if (block.rev !== body.targetRevision) throw stale();
        return finish("event", { id: block.id });
      }
      case "LINK_REMINDER": {
        if (open(view, sourceText, "reminder").done) return toInboxItem(view);
        const reminder = await remindersTable(db).get(body.targetId);
        if (!reminder) throw new RepositoryError("not-found", "No reminder");
        if (reminder.rev !== body.targetRevision) throw stale();
        return finish("reminder", { id: reminder.id });
      }
      case "CREATE_EVENT": {
        if (open(view, sourceText, "event").done) return toInboxItem(view);
        const input = body.event;
        if (input.recurrence) throw new LocalUnavailableError("repeating events from a capture");
        if (input.description && input.description.length > EVENT_DESCRIPTION_MAX) throw new RepositoryError("invalid", "Description is too long");
        const text = title(input.title);
        const schedule = eventSchedule(input.schedule);
        const at = scheduleInstants(schedule)!;
        const blockId = ctx.newId();
        const block = await insertBlock(
          db,
          {
            id: blockId,
            calendarResourceId: blockId,
            title: text,
            start: at.start,
            end: at.end,
            ...(schedule.kind === "ALL_DAY" ? { allDay: true } : {}),
            scope: "personal",
            kind: "event",
            calendarKind: "EVENT",
            calendarSchedule: schedule,
          },
          ctx.clock(),
          emit,
          { description: input.description?.trim() || null, status: "ACTIVE", exceptions: {}, recurrence: null, createdAt: ctx.now() },
        );
        return finish("event", { id: block.id });
      }
      case "CREATE_REMINDER": {
        if (open(view, sourceText, "reminder").done) return toInboxItem(view);
        const row = reminderRow(ctx, body.reminder);
        await remindersTable(db).add(row);
        // Same payload the reminders repository emits (bookkeeping stripped).
        const { rev: _rev, updatedAt: _updatedAt, armedAt: _armedAt, ...payload } = row;
        emit({ entityType: "reminder", entityId: row.id, op: "create", payload });
        return finish("reminder", { id: row.id });
      }
      default:
        throw new RepositoryError("invalid", "This conversion is not offered for a Personal capture");
    }
  }).catch((error) => {
    throw unwrapRepositoryError(error);
  });
}
