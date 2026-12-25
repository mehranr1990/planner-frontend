import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { makeRepoContext } from "../../repos/shared/context";
import { readBytes as readBlob } from "../bytes";
import { LocalFileError } from "../types";
import { createVoiceRecorder, VoiceCaptureError, type VoiceSource } from "./recorder";
import { createVoiceStore } from "./voice-store";
import { encodeWav, maxVoiceSeconds, maxVoiceSamples, readWavInfo, StreamResampler, VOICE_SAMPLE_RATE, wavSizeFor } from "./wav";

let counter = 0;
let ids = 0;
let db: LocalDb;
const ctx = () => makeRepoContext({ clock: () => 5000, newId: () => `v-${(ids += 1)}` });

const readBytes = async (blob: Blob) => new Uint8Array(await readBlob(blob));

/** A scripted source: pushes the given chunks right after start. */
function scripted(rate: number, chunks: Float32Array[]): VoiceSource & { stopped: number } {
  return {
    stopped: 0,
    async start(onChunk) {
      queueMicrotask(() => chunks.forEach(onChunk));
      return rate;
    },
    stop() {
      this.stopped += 1;
    },
  };
}

beforeEach(async () => {
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-voice-${counter}`);
});
afterEach(() => vi.restoreAllMocks());

describe("wav", () => {
  it("writes a canonical 16-bit mono PCM header", () => {
    const pcm = Int16Array.from([0, 1000, -1000, 32767, -32768]);
    const wav = encodeWav(pcm, 16000);
    expect(wav.length).toBe(44 + 10);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.subarray(8, 16))).toBe("WAVEfmt ");
    expect(readWavInfo(wav)).toEqual({ channels: 1, sampleRate: 16000, bitsPerSample: 16, dataBytes: 10, durationMs: 0 });
    const view = new DataView(wav.buffer);
    expect(view.getUint32(4, true)).toBe(36 + 10);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getInt16(44 + 6, true)).toBe(32767);
    expect(view.getInt16(44 + 8, true)).toBe(-32768);
  });

  it("caps the duration so the file fits 46 B .. 10 MiB", () => {
    expect(maxVoiceSeconds()).toBe(327);
    expect(wavSizeFor(maxVoiceSamples())).toBeLessThanOrEqual(10 * 1024 * 1024);
    expect(wavSizeFor(maxVoiceSamples() + 1)).toBeGreaterThan(10 * 1024 * 1024);
    expect(() => encodeWav(new Int16Array(0))).toThrow(RangeError); // 44 B < 46 B minimum
    expect(() => encodeWav(new Int16Array(maxVoiceSamples() + 1))).toThrow(RangeError);
    expect(encodeWav(new Int16Array(1)).length).toBe(46);
  });

  it("downsamples 48 kHz to 16 kHz by averaging", () => {
    const resampler = new StreamResampler(48000, 16000);
    const out = resampler.push(Float32Array.from([0.3, 0.3, 0.3, 0.6, 0.6, 0.6]));
    expect(Array.from(out).map((x) => Math.round(x * 10) / 10)).toEqual([0.3, 0.6]);
  });
});

describe("recorder", () => {
  it("records, resamples and returns a valid WAV", async () => {
    const source = scripted(48000, [new Float32Array(4800).fill(0.5), new Float32Array(4800).fill(0.5)]);
    const recorder = createVoiceRecorder({ source });
    await recorder.start();
    await Promise.resolve();
    const recording = await recorder.stop();
    expect(source.stopped).toBe(1);
    expect(recording).toMatchObject({ sampleRate: VOICE_SAMPLE_RATE, durationMs: 200, stoppedBy: "user", blob: expect.any(Blob) });
    expect(recording.blob.type).toBe("audio/wav");
    const info = readWavInfo(await readBytes(recording.blob));
    expect(info).toMatchObject({ channels: 1, bitsPerSample: 16, sampleRate: 16000, dataBytes: 3200 * 2 });
  });

  it("stops by itself at the cap and reports the limit", async () => {
    const onLimit = vi.fn();
    const big = new Float32Array(maxVoiceSamples() + 5000).fill(0.1);
    const source = scripted(VOICE_SAMPLE_RATE, [big]);
    const recorder = createVoiceRecorder({ source, onLimit });
    await recorder.start();
    await Promise.resolve();
    expect(onLimit).toHaveBeenCalledTimes(1);
    expect(recorder.progress().remainingMs).toBe(0);
    const recording = await recorder.stop();
    expect(recording.stoppedBy).toBe("limit");
    expect(recording.sizeBytes).toBeLessThanOrEqual(10 * 1024 * 1024);
  });

  it("refuses an empty recording and surfaces a denied microphone", async () => {
    const empty = createVoiceRecorder({ source: scripted(16000, []) });
    await empty.start();
    expect(await empty.stop().catch((e: unknown) => e)).toMatchObject({ reason: "empty" });
    const denied = createVoiceRecorder({
      source: {
        start: async () => {
          throw new VoiceCaptureError("denied", "no");
        },
        stop() {},
      },
    });
    expect(await denied.start().catch((e: unknown) => e)).toMatchObject({ reason: "denied" });
  });
});

describe("voice store", () => {
  async function recording() {
    const recorder = createVoiceRecorder({ source: scripted(16000, [new Float32Array(1600).fill(0.2)]) });
    await recorder.start();
    await Promise.resolve();
    return recorder.stop();
  }
  const counts = async () => ({ files: await db.table("localFiles").count(), blobs: await db.table("localFileBlobs").count(), voice: await db.table("localVoiceCaptures").count(), outbox: (await listOutbox(db)).length });

  it("stores rows + bytes + outbox atomically and plays back after an integrity check", async () => {
    const store = createVoiceStore(db, ctx());
    const saved = await store.save(await recording());
    expect(saved).toMatchObject({ id: "v-1", durationMs: 100, sampleRate: 16000, rev: 1 });
    expect(await db.table("localFiles").get(saved.fileId)).toMatchObject({ ownerType: "voice", ownerId: "v-1", mime: "audio/wav", scan: "not-scanned-local", sizeBytes: 44 + 3200 });
    expect((await listOutbox(db)).map((o) => [o.entityType, o.op])).toEqual([
      ["file", "create"],
      ["voice-capture", "create"],
    ]);
    const blob = await store.playbackBlob(saved.id);
    expect(blob.type).toBe("audio/wav");
    expect(readWavInfo(await readBytes(blob))?.durationMs).toBe(100);
    await db.table("localFileBlobs").toCollection().modify((row: { bytes: ArrayBuffer }) => {
      const copy = Uint8Array.from(new Uint8Array(row.bytes));
      copy[100] = (copy[100] ?? 0) ^ 0xff;
      row.bytes = copy.buffer;
    });
    expect(await store.playbackBlob(saved.id).catch((e: unknown) => e)).toMatchObject({ kind: "integrity" });
  });

  it("a failed write (quota) throws a classified error and leaves nothing", async () => {
    const store = createVoiceStore(db, ctx());
    const rec = await recording();
    vi.spyOn(db.table("localVoiceCaptures") as unknown as { add: () => Promise<unknown> }, "add").mockImplementation(async () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const error = await store.save(rec).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalFileError);
    expect(error).toMatchObject({ kind: "quota", sizeBytes: rec.sizeBytes });
    expect(await counts()).toEqual({ files: 0, blobs: 0, voice: 0, outbox: 0 });
  });

  it("rejects non-WAV and oversized recordings with the existing voice limits", async () => {
    const store = createVoiceStore(db, ctx());
    expect(await store.save({ blob: new Blob(["x".repeat(100)], { type: "audio/webm" }), durationMs: 1, sampleRate: 16000 }).catch((e: unknown) => e)).toMatchObject({ code: "invalid" });
    expect(await store.save({ blob: new Blob(["x"], { type: "audio/wav" }), durationMs: 1, sampleRate: 16000 }).catch((e: unknown) => e)).toMatchObject({ code: "invalid" });
    expect(await counts()).toEqual({ files: 0, blobs: 0, voice: 0, outbox: 0 });
  });

  it("remove purges capture, file and bytes (cleanup) with tombstones and deletes", async () => {
    const store = createVoiceStore(db, ctx());
    const saved = await store.save(await recording());
    await store.remove(saved.id);
    expect(await counts()).toMatchObject({ files: 0, blobs: 0, voice: 0 });
    expect(await db.tombstones.get(saved.id)).toMatchObject({ entityType: "voice-capture" });
    expect((await listOutbox(db)).map((o) => [o.entityType, o.op])).toEqual([
      ["file", "create"],
      ["voice-capture", "create"],
      ["file", "delete"],
      ["voice-capture", "delete"],
    ]);
    expect(await store.remove(saved.id).catch((e: unknown) => e)).toMatchObject({ code: "not-found" });
  });
});
