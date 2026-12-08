import type { ApiClient, ResponseData, RequestBody } from "@/api/client";
import { newIdempotencyKey } from "@/api/client";
import type { InboxDestination, InboxItem, InboxState } from "../domain";
import type { InboxRepository } from "../repositories";
import { RepositoryError } from "../repositories";
import { invalid, mapErrors, pageAll, revisionTag, unsupported } from "./api-shared";
import { instantAtTime } from "@/lib/dates/clock-time";
import { ApiHttpError } from "@/api/errors";

type ApiCapture = ResponseData<"/api/v1/capture/{id}", "get">;
type Conversion = RequestBody<"/api/v1/capture/{id}/triage", "post">;
const PAGE = "100";
const SUGGESTED: Partial<Record<ApiCapture["type"], InboxDestination>> = { TASK: "task", NOTE: "note", JOURNAL: "journal" };

/** Durable B03 capture lifecycle. No transient archive markers or implicit conflict retries. */
export function createApiInboxRepository(client: ApiClient): InboxRepository {
  const known = new Map<string, ApiCapture>();
  const commands = new Map<string, { key: string; revision: number }>();
  const captureCommands = new Map<string, string>();
  const remember = (dto: ApiCapture) => { known.set(dto.id, dto); return dto; };
  function toItem(dto: ApiCapture): InboxItem {
    const state: InboxState = dto.state === "INBOX" ? "untriaged" : dto.state === "TRIAGED" ? "processed" : dto.state === "SNOOZED" ? "snoozed" : dto.state === "DROPPED" ? "dropped" : "archived";
    const item: InboxItem = { id: dto.id, text: dto.text, source: dto.origin ?? (dto.type === "VOICE_MEMO" ? "voice" : dto.type === "NOTE" ? "note" : "quick-add"), origin: dto.origin ?? null, capturedAt: dto.createdAt, state };
    if (dto.voiceFileId) item.voiceFileId = dto.voiceFileId;
    if (dto.snoozedUntil) { item.snoozedUntil = dto.snoozedUntil; item.backFromSnooze = state === "untriaged"; }
    if (state === "untriaged" && SUGGESTED[dto.type]) item.suggested = SUGGESTED[dto.type];
    if (state === "processed") {
      item.processedTo = dto.targetTaskId ? "task" : dto.targetNoteId ? "note" : dto.targetJournalId ? "journal" : dto.targetEventId ? "event" : dto.targetReminderId ? "reminder" : dto.targetBrainDumpPageId ? "brain-dump" : undefined;
      item.destinationId = dto.targetTaskId ?? dto.targetNoteId ?? dto.targetJournalId ?? dto.targetEventId ?? dto.targetReminderId ?? dto.targetBrainDumpPageId ?? undefined;
      if (dto.targetTaskId) item.taskId = dto.targetTaskId;
      if (dto.targetBrainDumpDay) item.destinationDay = dto.targetBrainDumpDay;
    }
    return item;
  }
  const reload = async (id: string) => remember((await client.request("get", "/api/v1/capture/{id}", { path: { id } })).data);
  async function fetchState(state: ApiCapture["state"]) {
    return (await pageAll(cursor => client.request("get", "/api/v1/capture", { query: { state, limit: PAGE, cursor } }).then(r => r.data))).map(remember).map(toItem);
  }
  const patch = (id: string, body: RequestBody<"/api/v1/capture/{id}", "patch">) => mapErrors(async () => {
    const dto = known.get(id) ?? await reload(id);
    if (dto.state === "TRIAGED") unsupported("Converted captures are immutable");
    if ((body.archive === true && dto.state === "ARCHIVED") || (body.dropped === true && dto.state === "DROPPED")) return dto;
    return remember((await client.request("patch", "/api/v1/capture/{id}", { path: { id }, header: { "If-Match": revisionTag(dto.revision) }, body })).data);
  });
  const convert: NonNullable<InboxRepository["convert"]> = (id, body, sourceText) => mapErrors(async () => {
    const dto = known.get(id) ?? await reload(id);
    if (sourceText !== undefined && dto.text !== sourceText) throw new RepositoryError("conflict", "Capture changed; reload before converting");
    const fingerprint = `${id}:${JSON.stringify(body)}`;
    let command = commands.get(fingerprint);
    if (!command) { if (dto.state !== "INBOX") unsupported("Restore this capture before converting"); command = { key: newIdempotencyKey(), revision: dto.revision }; commands.set(fingerprint, command); }
    try {
      const response = await client.request("post", "/api/v1/capture/{id}/triage", { path: { id }, header: { "If-Match": revisionTag(command.revision), "Idempotency-Key": command.key }, body });
      return toItem(remember(response.data));
    } catch (error) {
      // A definitive conflict did not commit this intent. A later explicit
      // confirmation starts a new command after the caller refreshes its data.
      if (error instanceof ApiHttpError && error.status === 409) commands.delete(fingerprint);
      throw error;
    }
  });
  const atomicConvert: NonNullable<InboxRepository["atomicConvert"]> = async (id, input) => {
    const dto = await reload(id);
    if (dto.state === "TRIAGED") {
      if ((input.to === "task" && dto.targetTaskId) || (input.to === "note" && dto.targetNoteId)) return toItem(dto);
      unsupported("The capture has already been converted to another target");
    }
    const title = input.title.trim();
    if (!title) invalid("A conversion needs a title");
    const body: Conversion = input.to === "note" ? { action: "CREATE_NOTE", note: { title: title.slice(0, 300), content: { format: "MARKDOWN", version: 1, content: dto.text } } } : { action: "CREATE_TASK", task: { title: title.slice(0, 300), description: { format: "MARKDOWN", version: 1, content: dto.text }, scheduledDate: input.date ?? null, plannedStartAt: input.date && input.time ? instantAtTime(input.date, input.time) : null, ...(input.priority !== undefined ? { priority: input.priority ? input.priority.toUpperCase() as "LOW" | "MEDIUM" | "HIGH" | "URGENT" : "NONE" } : {}) } };
    return convert(id, body, input.sourceText);
  };
  return {
    convert, atomicConvert,
    async list(state) {
      const states: Record<InboxState, ApiCapture["state"]> = { untriaged: "INBOX", snoozed: "SNOOZED", archived: "ARCHIVED", processed: "TRIAGED", dropped: "DROPPED" };
      const wanted = state ? [states[state]] : ["INBOX", "SNOOZED", "ARCHIVED"] as const;
      return (await Promise.all(wanted.map(fetchState))).flat().sort((a,b) => b.capturedAt.localeCompare(a.capturedAt));
    },
    async count() { return (await fetchState("INBOX")).length; },
    async capture({ text, source = "quick-add" }) {
      const body = text.trim(); if (!body || body.length > 50000) invalid("Capture text is empty or too long");
      const fingerprint = JSON.stringify({ text: body, source });
      const key = captureCommands.get(fingerprint) ?? newIdempotencyKey();
      captureCommands.set(fingerprint, key);
      const result = await client.request("post", "/api/v1/capture", { header: { "Idempotency-Key": key }, body: { type: source === "note" ? "NOTE" : "DRAFT", text: body, origin: source } });
      captureCommands.delete(fingerprint);
      return toItem(remember(result.data));
    },
    async snooze(ids, until) {
      if (!Number.isFinite(Date.parse(until)) || Date.parse(until) <= Date.now()) invalid("Snooze must be in the future");
      const out: InboxItem[] = []; for (const id of ids) out.push(toItem(await patch(id, { snoozedUntil: new Date(until).toISOString() }))); return out;
    },
    async archive(ids) { const out: InboxItem[] = []; for (const id of ids) out.push(toItem(await patch(id, { archive: true }))); return out; },
    async process(id, { to }) {
      if (to !== "note") unsupported("Use atomic conversion with the destination payload");
      const dto = known.get(id) ?? await reload(id);
      if (to === "note") return atomicConvert(id, { to: "note", title: dto.text.split("\n")[0]! });
      unsupported("Use atomic conversion with the destination payload");
    },
    async drop(id) { return toItem(await patch(id, { dropped: true })); },
    async restore(ids) {
      const out: InboxItem[] = [];
      for (const id of ids) { const dto = await reload(id); if (dto.state === "TRIAGED") unsupported("Converted captures are immutable"); if (dto.state === "INBOX") { out.push(toItem(dto)); continue; } out.push(toItem(await patch(id, dto.state === "SNOOZED" ? { snoozedUntil: null } : dto.state === "DROPPED" ? { dropped: false } : { archive: false }))); }
      return out;
    },
  };
}
