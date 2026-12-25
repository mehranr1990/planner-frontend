import type { RequestInitFor } from "@/api/client";
import type { InboxItem } from "@/data/domain";
import type { LocalDb } from "../../db";
import { journalTable } from "../notes/rows";
import { createLocalRemindersRepository } from "../habits/reminders-repo";
import { guarded, missing, page, type ListQuery } from "../plan/calendar-gap";
import type { LocalRepoContext } from "../shared/context";
import { brainDumpTable, inboxTable, type InboxRow } from "./rows";

/*
 * The HTTP-shaped `personalGap` members the Inbox screen's conversion dialog and "processed captures" panel call
 * (src/features/inbox/*): the capture list (TRIAGED history), the journal / reminder target lists, a Brain Dump page's
 * revision. Same style as repos/plan/calendar-gap.ts: the screens' own method names and `{ path, query }` inits, DTOs
 * carrying the fields those screens read. Task records come from planning-gap, events from calendar-gap, notes from
 * the notes seam (merged per namespace in routes/screens/capture-personal-gap.ts).
 *
 * Local differences: spaceId / createdByUserId have no honest value ("local"); `voiceFileId` is the local file id of a
 * recording made on this device (P16, repos/capture/voice-link.ts), null when the capture has none.
 */

const LOCAL = "local";
const STATE = { untriaged: "INBOX", snoozed: "SNOOZED", archived: "ARCHIVED", processed: "TRIAGED", dropped: "DROPPED" } as const;
type CaptureState = (typeof STATE)[keyof typeof STATE];

const isoOf = (ms: number) => new Date(ms).toISOString();

export function createLocalCaptureGap(db: LocalDb, ctx: LocalRepoContext) {
  const reminders = createLocalRemindersRepository(db, ctx);

  function captureDto(row: InboxRow) {
    const item: InboxItem = row;
    const day = item.destinationDay ?? null;
    return {
      id: row.id,
      spaceId: LOCAL,
      createdByUserId: LOCAL,
      revision: row.rev,
      type: item.source === "voice" ? ("VOICE_MEMO" as const) : ("DRAFT" as const),
      text: row.text,
      voiceFileId: row.voiceFileId ?? null,
      state: STATE[row.state] as CaptureState,
      origin: row.source,
      snoozedUntil: row.snoozedUntil ?? null,
      targetEventId: item.processedTo === "event" ? (item.destinationId ?? null) : null,
      targetReminderId: item.processedTo === "reminder" ? (item.destinationId ?? null) : null,
      targetBrainDumpPageId: item.processedTo === "brain-dump" ? day : null,
      targetBrainDumpDay: item.processedTo === "brain-dump" ? day : null,
      targetTaskId: item.processedTo === "task" ? (item.taskId ?? null) : null,
      targetNoteId: item.processedTo === "note" ? (item.destinationId ?? null) : null,
      // A local journal entry's id is its day.
      targetJournalId: item.processedTo === "journal" ? (day ?? item.destinationId ?? null) : null,
      targetHabitEntryId: null,
      targetHabitId: null,
      createdAt: row.capturedAt,
      updatedAt: isoOf(row.updatedAt),
    };
  }

  const captures = {
    getAll: guarded(async (init: RequestInitFor<"/api/v1/capture", "get"> = {}) => {
      const wanted = init.query?.state;
      const rows = (await inboxTable(db).toArray())
        .filter((row) => !wanted || STATE[row.state] === wanted)
        .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || b.seq - a.seq);
      return page(rows.map(captureDto), init.query as ListQuery);
    }),
    // Local removal purges the recording in the same transaction that detaches it (voice-link.ts): there is never a pending cleanup to show.
    getByIdVoiceCleanup: guarded(async (init: RequestInitFor<"/api/v1/capture/{id}/voice-cleanup", "get">) => {
      if (!(await inboxTable(db).get(init.path.id))) throw missing();
      return { items: [] as never[], truncated: false };
    }),
  };

  const journal = {
    getAll: guarded(async (init: RequestInitFor<"/api/v1/journal/entries", "get"> = {}) => {
      const rows = (await journalTable(db).toArray()).sort((a, b) => (a.id < b.id ? 1 : -1));
      return page(
        rows.map((row) => ({ id: row.id, localDate: row.id, title: null as string | null, deleted: false, revision: row.rev })),
        init.query as ListQuery,
      );
    }),
  };

  const reminderDto = (reminder: Awaited<ReturnType<typeof reminders.list>>[number]) => ({
    id: reminder.id,
    revision: reminder.revision,
    title: reminder.title,
    body: reminder.body,
    nextAt: reminder.nextAt,
    state: reminder.state === "paused" ? ("PAUSED" as const) : ("ACTIVE" as const),
  });

  const remindersGap = {
    getAll: guarded(async (init: RequestInitFor<"/api/v1/reminders", "get"> = {}) => page((await reminders.list()).map(reminderDto), init.query as ListQuery)),
    getById: guarded(async (init: RequestInitFor<"/api/v1/reminders/{id}", "get">) => {
      const found = (await reminders.list()).find((reminder) => reminder.id === init.path.id);
      if (!found) throw missing();
      return reminderDto(found);
    }),
  };

  const brainDump = {
    getPagesByPeriod: guarded(async (init: RequestInitFor<"/api/v1/brain-dump/pages/{period}", "get">) => {
      const row = await brainDumpTable(db).get(init.path.period);
      if (!row) throw missing();
      return { period: row.day, revision: row.rev, lines: structuredClone(row.lines) };
    }),
  };

  return { captures, journal, reminders: remindersGap, brainDump };
}
