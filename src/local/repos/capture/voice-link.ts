import { RepositoryError } from "@/data/repositories";
import type { InboxItem } from "@/data/domain";
import type { LocalDb } from "../../db";
import { purgeFileInTx, purgeTables, T } from "../../files/file-store";
import type { LocalVoiceCaptureRow } from "../../files/types";
import type { LocalRepoContext } from "../shared/context";
import { insertInbox, saveInbox } from "./inbox-store";
import { atomic, inboxTable } from "./rows";

/*
 * P16: an Inbox capture that carries a recording made on this device (A1-043, I-011). The recording itself is stored by
 * files/voice/voice-store.ts (bytes + file row + voice row + outbox); here the capture row is created WITH its `voiceFileId`
 * (one transaction: inbox create op), or detached and purged (one transaction: inbox update op + file/blob/voice deletes).
 * Recordings are never deleted automatically, not even after a later upload.
 */

const voiceTable = (db: LocalDb) => db.table<LocalVoiceCaptureRow, string>("localVoiceCaptures");

export const voiceLinkTables = (db: LocalDb) => [inboxTable(db), voiceTable(db), ...purgeTables(db)];

export async function findVoiceCaptureByFile(db: LocalDb, fileId: string): Promise<LocalVoiceCaptureRow | undefined> {
  return voiceTable(db).where("fileId").equals(fileId).first();
}

/**
 * Creates the Inbox item (source "voice") linked to the stored recording. The recording must still exist and must not already
 * belong to another capture; both are checked inside the transaction, so a refused or failed write leaves no capture row and no op.
 */
export async function captureWithVoice(db: LocalDb, ctx: LocalRepoContext, input: { voiceCaptureId: string; text: string }): Promise<InboxItem> {
  return atomic(db, voiceLinkTables(db), async (emit) => {
    const voice = await voiceTable(db).get(input.voiceCaptureId);
    const file = voice ? await T.files(db).get(voice.fileId) : undefined;
    if (!voice || !file || file.removed) throw new RepositoryError("not-found", "The recording is no longer on this device");
    const taken = (await inboxTable(db).toArray()).some((row) => row.voiceFileId === voice.fileId);
    if (taken) throw new RepositoryError("conflict", "This recording already belongs to a capture");
    return insertInbox(db, ctx, emit, input.text, "voice", { voiceFileId: voice.fileId, audioSeconds: Math.max(1, Math.round(voice.durationMs / 1000)) });
  });
}

/**
 * Online "remove recording" mirrored locally: the capture detaches (inbox update op, baseRev) and the file, its bytes and the voice
 * row are deleted in the SAME transaction (tombstones + delete ops), so a reload never shows a capture without its recording or
 * a recording without its capture.
 */
export async function removeVoiceFromCapture(db: LocalDb, ctx: LocalRepoContext, inboxId: string): Promise<InboxItem> {
  return atomic(db, voiceLinkTables(db), async (emit) => {
    const stored = await inboxTable(db).get(inboxId);
    if (!stored) throw new RepositoryError("not-found", `No inbox item "${inboxId}"`);
    const fileId = stored.voiceFileId;
    if (!fileId) throw new RepositoryError("invalid", "This capture has no recording");
    const next = structuredClone(stored);
    delete next.voiceFileId;
    delete next.audioSeconds;
    const item = await saveInbox(db, ctx, emit, stored, next);
    const file = await T.files(db).get(fileId);
    if (file) await purgeFileInTx(db, file, ctx.clock(), emit);
    const voice = await findVoiceCaptureByFile(db, fileId);
    if (voice) {
      await voiceTable(db).delete(voice.id);
      await db.tombstones.put({ id: voice.id, entityType: "voice-capture", rev: voice.rev, updatedAt: ctx.clock() });
      emit({ entityType: "voice-capture", entityId: voice.id, op: "delete", baseRev: voice.rev, payload: { id: voice.id, fileId } });
    }
    return item;
  });
}
