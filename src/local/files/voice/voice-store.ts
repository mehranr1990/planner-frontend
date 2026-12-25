import { checkVoiceUpload, VOICE_MIME_TYPE } from "@/data/file-limits";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../../repos/shared/context";
import { writeFileDomain } from "../atomic";
import { prepareBytes, T, purgeFileInTx, purgeTables } from "../file-store";
import { sha256Hex } from "../bytes";
import { LocalFileError, type LocalFileRow, type LocalVoiceCaptureRow } from "../types";
import type { VoiceRecording } from "./recorder";

const voiceTable = (db: LocalDb) => db.table<LocalVoiceCaptureRow, string>("localVoiceCaptures");

export interface VoiceStore {
  /** Stores a finished recording. Resolves ONLY after the bytes, rows and outbox ops committed; any failure leaves nothing and throws LocalFileError naming the recording. */
  save(recording: Pick<VoiceRecording, "blob" | "durationMs" | "sampleRate">): Promise<LocalVoiceCaptureRow>;
  get(captureId: string): Promise<LocalVoiceCaptureRow | undefined>;
  list(): Promise<LocalVoiceCaptureRow[]>;
  /** Playback bytes (audio/wav) after a sha256 check. */
  playbackBlob(captureId: string): Promise<Blob>;
  /**
   * Mirrors online voice cleanup (detach + the worker physically deletes): the capture row, file row and bytes are purged in one
   * transaction. The UI confirms first (like the online "remove recording" dialog); there is no Undo and no retention.
   */
  remove(captureId: string): Promise<void>;
}

export function createVoiceStore(db: LocalDb, ctx: LocalRepoContext): VoiceStore {
  const fileOf = async (captureId: string): Promise<{ capture: LocalVoiceCaptureRow; file: LocalFileRow }> => {
    const capture = await voiceTable(db).get(captureId);
    const file = capture ? await T.files(db).get(capture.fileId) : undefined;
    if (!capture || !file) throw new RepositoryError("not-found", `No recording ${captureId}`);
    return { capture, file };
  };

  return {
    async save({ blob, durationMs, sampleRate }) {
      const captureId = ctx.newId();
      const name = `voice-${captureId}.wav`;
      const problem = checkVoiceUpload({ type: blob.type, size: blob.size });
      if (problem) throw new RepositoryError("invalid", problem === "too-large" ? "The recording is longer than the voice limit" : problem === "empty" ? "The recording is empty" : "Voice recordings must be WAV audio");
      const { bytes, sha256 } = await prepareBytes(blob);
      const at = ctx.clock();
      const fileId = ctx.newId();
      const blobId = ctx.newId();
      const file: LocalFileRow = {
        id: fileId,
        ownerType: "voice",
        ownerId: captureId,
        folderId: null,
        name,
        mime: VOICE_MIME_TYPE,
        sizeBytes: blob.size,
        sha256,
        version: 1,
        versions: [{ version: 1, blobId, sizeBytes: blob.size, sha256, mime: VOICE_MIME_TYPE, name, at }],
        scan: "not-scanned-local",
        rev: 1,
        createdAt: at,
        updatedAt: at,
      };
      const capture: LocalVoiceCaptureRow = { id: captureId, fileId, durationMs, sampleRate, createdAt: at, updatedAt: at, rev: 1 };
      return writeFileDomain(db, [T.files(db), T.blobs(db), voiceTable(db)], { name: "Voice recording", sizeBytes: blob.size }, async (_tx, emit) => {
        await T.blobs(db).add({ id: blobId, fileId, sizeBytes: blob.size, sha256, bytes });
        await T.files(db).add(file);
        await voiceTable(db).add(capture);
        emit({ entityType: "file", entityId: fileId, op: "create", payload: { id: fileId, ownerType: "voice", ownerId: captureId, folderId: null, version: 1, sizeBytes: blob.size, sha256, mime: VOICE_MIME_TYPE } });
        emit({ entityType: "voice-capture", entityId: captureId, op: "create", payload: { id: captureId, fileId, durationMs, sampleRate } });
        return capture;
      });
    },

    get: (captureId) => voiceTable(db).get(captureId),
    list: async () => (await voiceTable(db).toArray()).sort((a, b) => b.createdAt - a.createdAt),

    async playbackBlob(captureId) {
      const { file } = await fileOf(captureId);
      const version = file.versions[0];
      const stored = version ? await T.blobs(db).get(version.blobId) : undefined;
      if (!version || !stored) throw new LocalFileError("missing-bytes", file.name, file.sizeBytes);
      if (stored.bytes.byteLength !== version.sizeBytes || (await sha256Hex(stored.bytes)) !== version.sha256) throw new LocalFileError("integrity", file.name, file.sizeBytes);
      return new Blob([stored.bytes], { type: VOICE_MIME_TYPE });
    },

    async remove(captureId) {
      const preview = await fileOf(captureId);
      await writeFileDomain(db, [...purgeTables(db), voiceTable(db)], { name: preview.file.name, sizeBytes: preview.file.sizeBytes }, async (_tx, emit) => {
        const { capture, file } = await fileOf(captureId);
        await purgeFileInTx(db, file, ctx.clock(), emit);
        await voiceTable(db).delete(captureId);
        await db.tombstones.put({ id: captureId, entityType: "voice-capture", rev: capture.rev, updatedAt: ctx.clock() });
        emit({ entityType: "voice-capture", entityId: captureId, op: "delete", baseRev: capture.rev, payload: { id: captureId, fileId: capture.fileId } });
      });
    },
  };
}
