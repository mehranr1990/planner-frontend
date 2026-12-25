import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createVoiceStore } from "../../files";
import { wavBlob } from "../../files/voice/wav";
import { makeRepoContext } from "../shared/context";
import { createLocalCaptureGap } from "./capture-gap";
import { createLocalInboxRepository } from "./inbox-repo";
import { captureWithVoice, removeVoiceFromCapture } from "./voice-link";

let counter = 0;
let ids = 0;
let db: LocalDb;
const ctx = () => makeRepoContext({ today: () => "2026-10-13", now: () => "2026-10-13T14:35:00+03:30", clock: () => 1000, newId: () => `id-${(ids += 1)}` });

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-voice-link-${counter}`);
});
afterEach(() => vi.restoreAllMocks());

const wav = () => wavBlob(new Int16Array(1600).fill(1000), 16000);
const saveVoice = () => createVoiceStore(db, ctx()).save({ blob: wav(), durationMs: 100, sampleRate: 16000 });
const counts = async () => ({
  inbox: await db.table("captureInbox").count(),
  files: await db.table("localFiles").count(),
  blobs: await db.table("localFileBlobs").count(),
  voice: await db.table("localVoiceCaptures").count(),
  outbox: (await listOutbox(db)).map((o) => [o.entityType, o.op]),
});

describe("capture with a local voice recording", () => {
  it("creates the inbox item with voiceFileId in one transaction and one inboxItem create op", async () => {
    const voice = await saveVoice();
    const before = (await listOutbox(db)).length;
    const item = await captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "  standup  " });
    expect(item).toMatchObject({ text: "standup", source: "voice", voiceFileId: voice.fileId, audioSeconds: 1, state: "untriaged" });
    expect(await db.table("captureInbox").get(item.id)).toMatchObject({ voiceFileId: voice.fileId, rev: 1 });
    const added = (await listOutbox(db)).slice(before);
    expect(added.map((o) => [o.entityType, o.op, o.entityId])).toEqual([["inboxItem", "create", item.id]]);
    expect(added[0]!.payload).toMatchObject({ voiceFileId: voice.fileId, source: "voice" });
    // The capture DTO the Inbox screens read carries the local file id.
    const dto = (await createLocalCaptureGap(db, ctx()).captures.getAll({ query: { limit: 10 } } as never)) as { items: { id: string; voiceFileId: string | null; type: string }[] };
    expect(dto.items.find((c) => c.id === item.id)).toMatchObject({ voiceFileId: voice.fileId, type: "VOICE_MEMO" });
    // The existing inbox list shows it too.
    expect((await createLocalInboxRepository(db, ctx()).list()).map((i) => i.id)).toEqual([item.id]);
  });

  it("rolls back on an injected failure: no inbox row, no op, the recording itself is untouched", async () => {
    const voice = await saveVoice();
    const before = await counts();
    vi.spyOn(db.table("captureInbox") as unknown as { add: () => Promise<unknown> }, "add").mockImplementation(async () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await expect(captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "x" })).rejects.toBeTruthy();
    expect(await counts()).toEqual(before);
    expect(await db.table("localVoiceCaptures").get(voice.id)).toBeTruthy();
  });

  it("refuses an unknown or already-attached recording and an empty text", async () => {
    const voice = await saveVoice();
    await expect(captureWithVoice(db, ctx(), { voiceCaptureId: "nope", text: "x" })).rejects.toMatchObject({ code: "not-found" });
    await expect(captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "  " })).rejects.toMatchObject({ code: "invalid" });
    await captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "one" });
    await expect(captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "two" })).rejects.toMatchObject({ code: "conflict" });
    expect(await db.table("captureInbox").count()).toBe(1);
  });

  it("removal detaches the capture and purges file, bytes and voice row in one transaction with exact ops", async () => {
    const voice = await saveVoice();
    const item = await captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "memo" });
    const before = (await listOutbox(db)).length;
    const after = await removeVoiceFromCapture(db, ctx(), item.id);
    expect(after.voiceFileId).toBeUndefined();
    expect(await counts()).toMatchObject({ inbox: 1, files: 0, blobs: 0, voice: 0 });
    expect(await db.table("captureInbox").get(item.id)).toMatchObject({ rev: 2 });
    expect(await db.tombstones.get(voice.id)).toMatchObject({ entityType: "voice-capture" });
    expect(await db.tombstones.get(voice.fileId)).toMatchObject({ entityType: "file" });
    const added = (await listOutbox(db)).slice(before);
    expect(added.map((o) => [o.entityType, o.op])).toEqual([
      ["inboxItem", "update"],
      ["file", "delete"],
      ["voice-capture", "delete"],
    ]);
    expect(added[0]).toMatchObject({ baseRev: 1 });
    await expect(removeVoiceFromCapture(db, ctx(), item.id)).rejects.toMatchObject({ code: "invalid" });
  });

  it("a failed removal rolls everything back: the capture still has its recording", async () => {
    const voice = await saveVoice();
    const item = await captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "memo" });
    const before = await counts();
    vi.spyOn(db.table("localVoiceCaptures") as unknown as { delete: () => Promise<unknown> }, "delete").mockImplementation(async () => {
      throw new DOMException("aborted", "AbortError");
    });
    await expect(removeVoiceFromCapture(db, ctx(), item.id)).rejects.toBeTruthy();
    expect(await counts()).toEqual(before);
    expect(await db.table("captureInbox").get(item.id)).toMatchObject({ voiceFileId: voice.fileId, rev: 1 });
    expect(await createVoiceStore(db, ctx()).playbackBlob(voice.id)).toBeInstanceOf(Blob);
  });
});
