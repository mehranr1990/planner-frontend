/*
 * CAPTURE (text Inbox items), VOICE_CAPTURE (captures with a recording; the bytes are the FILE adapter's) and
 * BRAIN_DUMP. Capture time, recording length and the local destination are the item's private record
 * (record-capture.ts). Sorting is CAPTURE_TRIAGE once the destination is on the server; un-sorting has no command.
 */
import type { BrainDumpLine, InboxItem, InboxSource, InboxState } from "@/data/domain";
import { brainDumpTable, inboxTable, type BrainDumpRow, type InboxRow } from "../../repos/capture/rows";
import { tasksTable } from "../../repos/shared/task-rows";
import { joinKey } from "../ctx";
import { same } from "../merge";
import { recordsTable } from "../tables";
import { EXPENSE_TABLES, linkingExpense } from "./capture-expense";
import type { AdapterCtx, Command, EntityAdapter, Ref } from "../types";

type ServerState = "INBOX" | "SNOOZED" | "ARCHIVED" | "DROPPED" | "TRIAGED";
/** `target` of a sorted item: "<CAPTURE_TRIAGE to>:<server id>" (the day for a Brain Dump page). */
type CaptureFields = { text: string; origin: string | null; state: ServerState; snoozedUntil: string | null; target: string | null; voiceFileId?: string | null };

type ServerCapture = {
  text: string;
  origin?: string | null;
  state: ServerState;
  snoozedUntil?: string | null;
  voiceFileId: string | null;
  createdAt: string;
  targetTaskId?: string | null;
  targetNoteId?: string | null;
  targetJournalId?: string | null;
  targetEventId?: string | null;
  targetReminderId?: string | null;
  targetBrainDumpDay?: string | null;
};

const TO_SERVER: Record<InboxState, ServerState> = { untriaged: "INBOX", snoozed: "SNOOZED", archived: "ARCHIVED", dropped: "DROPPED", processed: "TRIAGED" };
const TO_LOCAL: Record<ServerState, InboxState> = { INBOX: "untriaged", SNOOZED: "snoozed", ARCHIVED: "archived", DROPPED: "dropped", TRIAGED: "processed" };

/** Destination kind -> [CAPTURE_TRIAGE `to`, sync type, local table]. */
const DESTINATIONS = {
  task: ["TASK", "TASK", "tasks"],
  note: ["NOTE", "NOTE", "notesNotes"],
  journal: ["JOURNAL", "JOURNAL", "notesJournal"],
  event: ["EVENT", "CALENDAR_EVENT", "planBlocks"],
  reminder: ["REMINDER", "REMINDER", "habitReminders"],
  "brain-dump": ["BRAIN_DUMP", "BRAIN_DUMP", "captureBrainDump"],
} as const;

/** The local id of what an item was sorted into, when that was recorded. */
const recordedDestination = (row: InboxRow): string | undefined =>
  row.processedTo === "task" ? row.taskId : row.processedTo === "brain-dump" ? row.destinationDay : row.processedTo === "journal" ? (row.destinationDay ?? row.destinationId) : row.destinationId;

/** Where a sorted item went, and what must be on the server first. null = nowhere the server can name. */
async function destinationOf(ctx: AdapterCtx, row: InboxRow): Promise<{ target: string; ref: Ref } | null> {
  if (row.state !== "processed" || !row.processedTo) return null;
  const [to, type, table] = DESTINATIONS[row.processedTo];
  const localId = recordedDestination(row);
  if (!localId || (!(await ctx.db.table(table).get(localId)) && !(await ctx.rev(type, localId)))) return null;
  return { target: `${to}:${to === "BRAIN_DUMP" ? localId : await ctx.serverId(type, localId)}`, ref: { type, localId } };
}

/** A recording detached after the upload leaves the server's item a voice capture. */
const isVoice = async (ctx: AdapterCtx, row: InboxRow) => !!row.voiceFileId || (await ctx.rev("VOICE_CAPTURE", row.id)) > 0;

function targetOf(capture: ServerCapture): string | null {
  const found = (
    [
      ["TASK", capture.targetTaskId],
      ["NOTE", capture.targetNoteId],
      ["JOURNAL", capture.targetJournalId],
      ["EVENT", capture.targetEventId],
      ["REMINDER", capture.targetReminderId],
      ["BRAIN_DUMP", capture.targetBrainDumpDay],
    ] as const
  ).find(([, id]) => !!id);
  return found ? `${found[0]}:${found[1]}` : null;
}

function captureAdapter(type: "CAPTURE" | "VOICE_CAPTURE", order: number): EntityAdapter<CaptureFields> {
  const voice = type === "VOICE_CAPTURE";
  return {
    type,
    version: 2,
    order,
    space: "personal",
    tables: [...new Set([...EXPENSE_TABLES, "syncRecords", ...Object.values(DESTINATIONS).map(([, , table]) => table)])],
    important: voice ? ["state", "snoozedUntil", "target", "voiceFileId"] : ["state", "snoozedUntil", "target"],
    text: ["text"],
    // The other class reads as absent, so no record or command comes of it.
    outbox: { inboxItem: (op) => [op.entityId] },
    async listLocal(ctx) {
      const ids: string[] = [];
      for (const row of await inboxTable(ctx.db).orderBy("seq").toArray()) if ((await isVoice(ctx, row)) === voice) ids.push(row.id);
      return ids;
    },
    async read(ctx, localId) {
      const row = await inboxTable(ctx.db).get(localId);
      if (!row || (await isVoice(ctx, row)) !== voice) return null;
      const record = await recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();
      const base = record?.base as CaptureFields | null | undefined;
      let state = TO_SERVER[row.state];
      let snoozedUntil = state === "SNOOZED" ? (row.snoozedUntil ?? null) : null;
      // A snooze that ran out before the server ever had it is simply an Inbox item.
      if (snoozedUntil && Date.parse(snoozedUntil) <= ctx.now() && base?.snoozedUntil !== snoozedUntil) {
        state = "INBOX";
        snoozedUntil = null;
      }
      // Once the server has it sorted, its destination stands.
      const settled = state === "TRIAGED" && base?.state === "TRIAGED";
      const destination = state === "TRIAGED" && !settled ? await destinationOf(ctx, row) : null;
      const fields: CaptureFields = { text: row.text, origin: row.origin !== undefined ? row.origin : row.source, state, snoozedUntil, target: settled ? (base.target ?? null) : (destination?.target ?? null) };
      const requires: Ref[] = [];
      // The create never waits for the destination; the sorting does.
      if (destination && record?.rev) requires.push(destination.ref);
      if (voice) {
        fields.voiceFileId = row.voiceFileId ? await ctx.serverId("FILE", row.voiceFileId) : null;
        if (row.voiceFileId && !base?.voiceFileId) requires.push({ type: "FILE", localId: row.voiceFileId });
      }
      // Sorted into something deleted before it could be sent: the cloud cannot name it, so the item leaves the Inbox
      // as archived. An expense made from it sorts the cloud copy itself (see `fromCapture`).
      const shadow = record?.shadow ? (record.shadow.data as ServerCapture | null)?.state : undefined;
      // Sorted before the destination was recorded at all: not gone, only unnamed (it shows as differing).
      if (state === "TRIAGED" && recordedDestination(row) && !destination && base?.state !== "TRIAGED" && shadow !== "TRIAGED" && !(await linkingExpense(ctx, localId))) fields.state = "ARCHIVED";
      return { fields, requires };
    },
    toFields(_ctx, data) {
      const capture = data as ServerCapture;
      return {
        text: capture.text,
        origin: capture.origin ?? null,
        state: capture.state,
        snoozedUntil: capture.state === "SNOOZED" ? (capture.snoozedUntil ?? null) : null,
        target: capture.state === "TRIAGED" ? targetOf(capture) : null,
        ...(voice ? { voiceFileId: capture.voiceFileId } : {}),
      };
    },
    async command(ctx, { localId, desired, server, serverData }): Promise<Command | null> {
      if (!desired) return null; // captures are dropped, never deleted
      const expense = desired.state === "TRIAGED" && (await linkingExpense(ctx, localId));
      if (!server) {
        const content = { text: desired.text, origin: desired.origin };
        return voice
          ? { operation: "VOICE_CAPTURE_CREATE", baseRevision: 0, body: { ...content, voiceFileId: desired.voiceFileId } }
          : { operation: "CAPTURE_CREATE", baseRevision: 0, body: { ...content, type: expense && desired.text.trim() ? "EXPENSE" : "DRAFT" } };
      }
      const patch = (body: Record<string, unknown>): Command => ({ operation: voice ? "VOICE_CAPTURE_PATCH" : "CAPTURE_PATCH", body });
      if (voice && server.voiceFileId && !desired.voiceFileId) return patch({ voiceFileId: null });
      if (expense && server.state === "INBOX" && (serverData as { type?: string } | null)?.type !== "EXPENSE") return patch({ type: "EXPENSE" });
      // Sorting undone here: back to the Inbox first; what it was sorted into stays.
      if (server.state === "TRIAGED") return desired.state === "TRIAGED" ? null : { operation: "CAPTURE_TRIAGE", body: { to: "INBOX", targetId: null } };
      const textDiffers = desired.text !== server.text;
      // Archived and dropped items take no edit: bring them back first, then apply.
      if (server.state === "ARCHIVED" && (desired.state !== "ARCHIVED" || textDiffers)) return patch({ archive: false });
      if (server.state === "DROPPED" && (desired.state !== "DROPPED" || textDiffers)) return patch({ dropped: false });
      if (textDiffers) return patch({ text: desired.text });
      if (desired.state === "TRIAGED") {
        // An expense sorts the cloud copy itself (finance).
        if (expense || !desired.target) return null;
        const at = desired.target.indexOf(":");
        const to = desired.target.slice(0, at);
        const id = desired.target.slice(at + 1);
        return { operation: "CAPTURE_TRIAGE", body: { to, targetId: to === "BRAIN_DUMP" ? await ctx.serverId("BRAIN_DUMP", id) : id } };
      }
      if (desired.state === server.state && desired.snoozedUntil === server.snoozedUntil) return null;
      if (desired.state === "ARCHIVED") return patch({ archive: true });
      if (desired.state === "DROPPED") return patch({ dropped: true });
      // The server refuses a snooze that is already over.
      if (desired.state === "SNOOZED" && Date.parse(desired.snoozedUntil!) > ctx.now()) return patch({ snoozedUntil: desired.snoozedUntil });
      return server.state === "SNOOZED" ? patch({ snoozedUntil: null }) : null;
    },
    async write(ctx, { localId, fields, data }) {
      const capture = data as ServerCapture;
      const stored = await inboxTable(ctx.db).get(localId);
      const row: InboxRow = stored
        ? structuredClone(stored)
        : {
            id: localId,
            text: fields.text,
            source: (fields.origin ?? "quick-add") as InboxSource,
            ...(fields.origin === null ? { origin: null } : {}),
            capturedAt: capture.createdAt,
            state: "untriaged",
            seq: ((await inboxTable(ctx.db).orderBy("seq").last())?.seq ?? 0) + 1,
            rev: 0,
            updatedAt: 0,
          };
      row.text = fields.text;
      const state = TO_LOCAL[fields.state];
      if (state !== row.state) delete row.backFromSnooze;
      if (state === "processed" && row.state !== "processed") {
        const targets: [NonNullable<InboxItem["processedTo"]>, string | null | undefined][] = [
          ["task", capture.targetTaskId],
          ["note", capture.targetNoteId],
          ["journal", capture.targetJournalId],
          ["event", capture.targetEventId],
          ["reminder", capture.targetReminderId],
          ["brain-dump", capture.targetBrainDumpDay],
        ];
        const found = targets.find(([, value]) => !!value);
        if (found) {
          const [kind, target] = found;
          row.processedTo = kind;
          const [, type] = DESTINATIONS[kind];
          if (kind === "task") row.taskId = await ctx.localId("TASK", target!);
          else if (kind === "brain-dump") row.destinationDay = target!;
          // A journal entry is named by its day here; the private record of the item carries that day.
          else if (kind !== "journal") row.destinationId = await ctx.localId(type, target!);
        }
      } else if (state !== "processed") {
        delete row.processedTo;
        delete row.taskId;
        delete row.destinationId;
        delete row.destinationDay;
      }
      row.state = state;
      if (fields.snoozedUntil) row.snoozedUntil = fields.snoozedUntil;
      else delete row.snoozedUntil;
      if (voice) {
        if (fields.voiceFileId) row.voiceFileId = await ctx.localId("FILE", fields.voiceFileId);
        else {
          delete row.voiceFileId;
          delete row.audioSeconds;
        }
      }
      row.rev = (stored?.rev ?? 0) + 1;
      row.updatedAt = ctx.now();
      await inboxTable(ctx.db).put(row);
    },
    async remove(ctx, localId) {
      await inboxTable(ctx.db).delete(localId);
    },
  };
}

export const textCaptureAdapter = captureAdapter("CAPTURE", 21);
export const voiceCaptureAdapter = captureAdapter("VOICE_CAPTURE", 22);

type Destination = "TASK" | "NOTE" | "JOURNAL" | "EVENT" | "INBOX";
type LineFields = { id: string; text: string; sortedTo: Destination | null; sortedDay: string | null; targetId: string | null; struck: boolean };
type PageFields = { day: string; lines: LineFields[] };

const captureType = async (ctx: AdapterCtx, localId: string) => ((await ctx.rev("VOICE_CAPTURE", localId)) > 0 ? "VOICE_CAPTURE" : "CAPTURE");
const tagOf = ({ sortedTo, sortedDay, targetId, struck }: LineFields) => ({ sortedTo, sortedDay, targetId, struck });
const textOf = (lines: LineFields[]) => lines.map(({ id, text }) => ({ id, text }));

export const brainDumpAdapter: EntityAdapter<PageFields> = {
  type: "BRAIN_DUMP",
  order: 23,
  space: "personal",
  tables: ["captureBrainDump", "captureInbox", "tasks"],
  // Saving a page drops the lines it does not name: a two-sided change is always the person's decision.
  important: ["lines"],
  text: [],
  outbox: { brainDumpPage: (op) => [op.entityId] },
  localIdOf: (_ctx, _serverId, data) => (data as { day?: string } | null)?.day ?? null,
  listLocal: async (ctx) => (await brainDumpTable(ctx.db).toCollection().primaryKeys()) as string[],
  async read(ctx, localId) {
    const row = await brainDumpTable(ctx.db).get(localId);
    if (!row) return null;
    const written = [...row.lines];
    while (written.length && !written[written.length - 1]!.text.trim()) written.pop();
    const lines: LineFields[] = [];
    const requires: Ref[] = [];
    for (const line of written) {
      const sortedTo = (line.sortedTo?.toUpperCase() ?? null) as Destination | null;
      let targetId: string | null = null;
      if (sortedTo === "TASK" && line.taskId) {
        const here = !!(await tasksTable(ctx.db).get(line.taskId));
        if (here) requires.push({ type: "TASK", localId: line.taskId });
        if (here || (await ctx.rev("TASK", line.taskId))) targetId = await ctx.serverId("TASK", line.taskId);
      }
      if (sortedTo === "INBOX" && line.inboxItemId) {
        const type = await captureType(ctx, line.inboxItemId);
        if (await inboxTable(ctx.db).get(line.inboxItemId)) requires.push({ type, localId: line.inboxItemId });
        targetId = await ctx.serverId(type, line.inboxItemId);
      }
      lines.push({ id: await ctx.serverId("BRAIN_DUMP_LINE", line.id), text: line.text, sortedTo, sortedDay: line.sortedDay ?? null, targetId, struck: !!line.struck });
    }
    return { fields: { day: row.day, lines }, requires };
  },
  toFields(_ctx, data) {
    const page = data as { day: string; lines: LineFields[] };
    return {
      day: page.day,
      // Local lines only keep the target of a task or Inbox item; other targets stay as the server has them.
      lines: page.lines.map((l) => ({ id: l.id, text: l.text, sortedTo: l.sortedTo, sortedDay: l.sortedDay, targetId: l.sortedTo === "TASK" || l.sortedTo === "INBOX" ? l.targetId : null, struck: l.struck })),
    };
  },
  command(_ctx, { desired, server }): Command | null {
    if (!desired) return null; // pages are never deleted
    if (!server) return { operation: "BRAIN_DUMP_CREATE", baseRevision: 0, body: { day: desired.day, lines: textOf(desired.lines) } };
    if (!same(textOf(desired.lines), textOf(server.lines))) return { operation: "BRAIN_DUMP_SAVE", body: { lines: textOf(desired.lines) } };
    const theirs = new Map(server.lines.map((l) => [l.id, l]));
    const differing = desired.lines.filter((l) => !same(tagOf(l), tagOf(theirs.get(l.id)!)));
    const first = differing[0];
    if (!first) return null;
    // One command per kind of tag, for every line that needs it.
    const ids = (match: (line: LineFields) => boolean) => differing.filter((l) => same(tagOf(l), tagOf(first)) && match(l)).map((l) => l.id);
    const all = () => true;
    if (first.struck) return { operation: "BRAIN_DUMP_STRIKE", body: { ids: ids(all), struck: true } };
    if (first.sortedTo) return { operation: "BRAIN_DUMP_SORT", body: { ids: ids(all), to: first.sortedTo, day: first.sortedDay, targetId: first.targetId } };
    if (theirs.get(first.id)!.struck) return { operation: "BRAIN_DUMP_STRIKE", body: { ids: ids((l) => theirs.get(l.id)!.struck), struck: false } };
    return { operation: "BRAIN_DUMP_UNSORT", body: { ids: ids((l) => !theirs.get(l.id)!.struck) } };
  },
  async write(ctx, { localId, fields, data }) {
    const stored = await brainDumpTable(ctx.db).get(localId);
    const lines: BrainDumpLine[] = [];
    for (const incoming of fields.lines) {
      const id = await ctx.localId("BRAIN_DUMP_LINE", incoming.id);
      const before = stored?.lines.find((l) => l.id === id);
      const line: BrainDumpLine = { id, text: incoming.text };
      if (incoming.sortedTo) line.sortedTo = incoming.sortedTo.toLowerCase() as NonNullable<BrainDumpLine["sortedTo"]>;
      if (incoming.sortedDay) line.sortedDay = incoming.sortedDay;
      if (incoming.sortedTo === "TASK") {
        const taskId = incoming.targetId ? await ctx.localId("TASK", incoming.targetId) : before?.taskId;
        if (taskId) line.taskId = taskId;
      }
      if (incoming.sortedTo === "INBOX" && incoming.targetId) {
        const voice = await ctx.localId("VOICE_CAPTURE", incoming.targetId);
        line.inboxItemId = (await ctx.rev("VOICE_CAPTURE", voice)) ? voice : await ctx.localId("CAPTURE", incoming.targetId);
      }
      if (incoming.struck) line.struck = true;
      lines.push(line);
    }
    const row: BrainDumpRow = {
      day: localId,
      lines,
      savedAt: (data as { savedAt?: string } | null)?.savedAt ?? stored?.savedAt ?? null,
      rev: (stored?.rev ?? 0) + 1,
      updatedAt: ctx.now(),
    };
    await brainDumpTable(ctx.db).put(row);
  },
  async remove(ctx, localId) {
    await brainDumpTable(ctx.db).delete(localId);
  },
};
