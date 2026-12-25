import { floatToInt16, maxVoiceSamples, StreamResampler, VOICE_SAMPLE_RATE, wavBlob } from "./wav";

/*
 * Recorder core. The audio source is injected, so it is testable without a microphone. The browser source uses
 * getUserMedia + AudioContext + ScriptProcessorNode: the one path that works in every browser that can record at all
 * (MediaRecorder cannot produce WAV, AudioWorklet needs a separately served module). ScriptProcessor is deprecated but universally
 * supported; swap in a worklet source later without touching this core.
 */

export interface VoiceSource {
  /** Starts delivering mono Float32 chunks; resolves with the real sample rate once audio flows. */
  start(onChunk: (samples: Float32Array) => void): Promise<number>;
  stop(): void;
}

export type VoiceStopReason = "user" | "limit";

export interface VoiceRecording {
  blob: Blob;
  durationMs: number;
  sampleRate: number;
  sizeBytes: number;
  stoppedBy: VoiceStopReason;
}

export interface RecorderProgress {
  elapsedMs: number;
  remainingMs: number;
  maxMs: number;
}

export class VoiceCaptureError extends Error {
  constructor(readonly reason: "unsupported" | "denied" | "failed" | "empty", message: string) {
    super(message);
    this.name = "VoiceCaptureError";
  }
}

export interface VoiceRecorderOptions {
  source: VoiceSource;
  targetRate?: number;
  onProgress?: (progress: RecorderProgress) => void;
  /** The 10 MiB cap was reached: capture stopped by itself; call `stop()` to get the recording. */
  onLimit?: () => void;
}

export interface VoiceRecorder {
  start(): Promise<void>;
  /** Ends capture and returns the finished WAV (never a partial/invalid one). */
  stop(): Promise<VoiceRecording>;
  /** Drops everything captured so far. */
  cancel(): void;
  progress(): RecorderProgress;
}

export function createVoiceRecorder({ source, targetRate = VOICE_SAMPLE_RATE, onProgress, onLimit }: VoiceRecorderOptions): VoiceRecorder {
  const maxSamples = maxVoiceSamples();
  const maxMs = Math.floor((maxSamples / targetRate) * 1000);
  let chunks: Int16Array[] = [];
  let samples = 0;
  let running = false;
  let stoppedBy: VoiceStopReason = "user";
  let resampler: StreamResampler | null = null;

  const progress = (): RecorderProgress => {
    const elapsedMs = Math.floor((samples / targetRate) * 1000);
    return { elapsedMs, remainingMs: Math.max(0, maxMs - elapsedMs), maxMs };
  };

  /** Chunks that arrive before `source.start` has reported the real sample rate. */
  let early: Float32Array[] = [];

  const onChunk = (raw: Float32Array) => {
    if (!running) return;
    if (!resampler) {
      early.push(raw);
      return;
    }
    const pcm = floatToInt16(resampler.push(raw));
    const room = maxSamples - samples;
    const kept = pcm.length > room ? pcm.subarray(0, room) : pcm;
    if (kept.length) {
      chunks.push(kept.slice());
      samples += kept.length;
    }
    onProgress?.(progress());
    if (samples >= maxSamples) {
      running = false;
      stoppedBy = "limit";
      source.stop();
      onLimit?.();
    }
  };

  return {
    async start() {
      chunks = [];
      samples = 0;
      stoppedBy = "user";
      resampler = null;
      early = [];
      running = true;
      try {
        const rate = await source.start(onChunk);
        resampler = new StreamResampler(rate, targetRate);
        const waiting = early;
        early = [];
        for (const chunk of waiting) onChunk(chunk);
      } catch (error) {
        running = false;
        if (error instanceof VoiceCaptureError) throw error;
        throw new VoiceCaptureError("failed", "Could not start recording");
      }
    },
    async stop() {
      if (running) {
        running = false;
        source.stop();
      }
      if (samples === 0) throw new VoiceCaptureError("empty", "Nothing was recorded");
      const pcm = new Int16Array(samples);
      let offset = 0;
      for (const chunk of chunks) {
        pcm.set(chunk, offset);
        offset += chunk.length;
      }
      const blob = wavBlob(pcm, targetRate);
      const result: VoiceRecording = { blob, durationMs: Math.round((samples / targetRate) * 1000), sampleRate: targetRate, sizeBytes: blob.size, stoppedBy };
      chunks = [];
      return result;
    },
    cancel() {
      running = false;
      source.stop();
      chunks = [];
      samples = 0;
    },
    progress,
  };
}

export function isVoiceCaptureSupported(): boolean {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!(window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);
}

/** The microphone source (getUserMedia + ScriptProcessor). Browser-only; tests inject their own source. */
export function createBrowserVoiceSource(): VoiceSource {
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let node: ScriptProcessorNode | null = null;
  let mic: MediaStreamAudioSourceNode | null = null;
  return {
    async start(onChunk) {
      if (!isVoiceCaptureSupported()) throw new VoiceCaptureError("unsupported", "This browser cannot record audio");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      } catch {
        throw new VoiceCaptureError("denied", "Microphone access was not allowed");
      }
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        context = new Ctor();
        mic = context.createMediaStreamSource(stream);
        node = context.createScriptProcessor(4096, 1, 1);
        node.onaudioprocess = (event) => onChunk(new Float32Array(event.inputBuffer.getChannelData(0)));
        mic.connect(node);
        // The processor only runs while connected; its output stays silent (the output buffer is never written).
        node.connect(context.destination);
        if (context.state === "suspended") await context.resume();
        return context.sampleRate;
      } catch {
        this.stop();
        throw new VoiceCaptureError("failed", "Could not start recording");
      }
    },
    stop() {
      if (node) node.onaudioprocess = null;
      node?.disconnect();
      mic?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => undefined);
      stream = null;
      context = null;
      node = null;
      mic = null;
    },
  };
}
