import { VOICE_MAX_UPLOAD_BYTES, VOICE_MIME_TYPE, VOICE_MIN_BYTES } from "@/data/file-limits";

/*
 * Offline voice is stored in the ONLY format the server accepts for voice (audio/wav, 46 B .. 10 MiB; file-limits.ts):
 * 16-bit mono PCM, canonical 44-byte header. No other audio format is invented.
 */

export const WAV_HEADER_BYTES = 44;
/** 16 kHz mono 16-bit = 32 KB/s: speech quality, about five and a half minutes per 10 MiB. */
export const VOICE_SAMPLE_RATE = 16_000;
const BYTES_PER_SAMPLE = 2;

/** The most samples a recording may hold so the finished WAV stays within the server's 10 MiB voice limit. */
export const maxVoiceSamples = (): number => Math.floor((VOICE_MAX_UPLOAD_BYTES - WAV_HEADER_BYTES) / BYTES_PER_SAMPLE);

/** The visible maximum recording length in whole seconds (327 s at 16 kHz). */
export const maxVoiceSeconds = (sampleRate: number = VOICE_SAMPLE_RATE): number => Math.floor(maxVoiceSamples() / sampleRate);

/** Size of the finished file for a given length. */
export const wavSizeFor = (samples: number): number => WAV_HEADER_BYTES + samples * BYTES_PER_SAMPLE;

/** True when a recording of this many samples is a valid voice file (>= 46 B, <= 10 MiB). */
export const isValidVoiceLength = (samples: number): boolean => wavSizeFor(samples) >= VOICE_MIN_BYTES && wavSizeFor(samples) <= VOICE_MAX_UPLOAD_BYTES;

export function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

/** Encodes 16-bit mono PCM as a canonical WAV file. Throws when the result would break the voice limits. */
export function encodeWav(pcm: Int16Array, sampleRate: number = VOICE_SAMPLE_RATE): Uint8Array {
  if (!isValidVoiceLength(pcm.length)) throw new RangeError("Recording length is outside the voice file limits");
  const dataBytes = pcm.length * BYTES_PER_SAMPLE;
  const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(out.buffer);
  const tag = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i += 1) view.setInt16(WAV_HEADER_BYTES + i * BYTES_PER_SAMPLE, pcm[i] ?? 0, true);
  return out;
}

export const wavBlob = (pcm: Int16Array, sampleRate: number = VOICE_SAMPLE_RATE): Blob => new Blob([encodeWav(pcm, sampleRate) as BlobPart], { type: VOICE_MIME_TYPE });

export interface WavInfo {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataBytes: number;
  durationMs: number;
}

/** Reads back the header of a WAV this module wrote (null when it is not a 16-bit PCM WAV). */
export function readWavInfo(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < WAV_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (offset: number) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
  if (text(0) !== "RIFF" || text(8) !== "WAVE" || text(12) !== "fmt " || text(36) !== "data" || view.getUint16(20, true) !== 1) return null;
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);
  const dataBytes = view.getUint32(40, true);
  return { channels, sampleRate, bitsPerSample, dataBytes, durationMs: Math.round((dataBytes / (channels * (bitsPerSample / 8)) / sampleRate) * 1000) };
}

/** Streaming box-filter downsampler (from the device rate to the target rate) so long recordings never hold raw float audio. */
export class StreamResampler {
  private sum = 0;
  private count = 0;
  private phase = 0;
  private readonly ratio: number;
  constructor(from: number, to: number) {
    this.ratio = from / to;
  }
  push(chunk: Float32Array): Float32Array {
    const out: number[] = [];
    for (let i = 0; i < chunk.length; i += 1) {
      this.sum += chunk[i] ?? 0;
      this.count += 1;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        out.push(this.sum / this.count);
        this.sum = 0;
        this.count = 0;
        this.phase -= this.ratio;
      }
    }
    return Float32Array.from(out);
  }
}
