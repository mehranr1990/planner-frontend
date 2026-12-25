"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LocalDb } from "../../db";
import type { LocalRepoContext } from "../../repos/shared/context";
import { LocalFileError, type LocalVoiceCaptureRow } from "../types";
import { createBrowserVoiceSource, createVoiceRecorder, VoiceCaptureError, type RecorderProgress, type VoiceSource } from "./recorder";
import { createVoiceStore } from "./voice-store";
import { maxVoiceSeconds, VOICE_SAMPLE_RATE } from "./wav";

export type LocalVoiceState =
  | { kind: "idle" }
  | { kind: "recording"; progress: RecorderProgress }
  | { kind: "saving" }
  /** `capture` exists only after its write committed. */
  | { kind: "saved"; capture: LocalVoiceCaptureRow; stoppedBy: "user" | "limit" }
  | { kind: "error"; reason: "unsupported" | "denied" | "failed" | "empty" | "not-saved"; message: string; storage?: LocalFileError["kind"] };

export interface UseLocalVoiceRecorderOptions {
  db: LocalDb | null;
  ctx: LocalRepoContext;
  /** Injected audio source (tests); defaults to the microphone. */
  source?: VoiceSource;
}

/**
 * Offline voice capture: record -> stop -> WAV stored locally. `state.kind === "saved"` is reported only after the transaction committed;
 * a failed write yields `error/not-saved` (never a recording that is not there). `maxSeconds` is the visible cap (327 s at 16 kHz).
 */
export function useLocalVoiceRecorder({ db, ctx, source }: UseLocalVoiceRecorderOptions) {
  const [state, setState] = useState<LocalVoiceState>({ kind: "idle" });
  const recorderRef = useRef<ReturnType<typeof createVoiceRecorder> | null>(null);
  const ctxRef = useRef(ctx);
  useEffect(() => {
    ctxRef.current = ctx;
  });

  useEffect(() => () => recorderRef.current?.cancel(), []);

  const finish = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder || !db) return;
    setState({ kind: "saving" });
    try {
      const recording = await recorder.stop();
      const capture = await createVoiceStore(db, ctxRef.current).save(recording);
      setState({ kind: "saved", capture, stoppedBy: recording.stoppedBy });
    } catch (error) {
      if (error instanceof VoiceCaptureError) setState({ kind: "error", reason: error.reason, message: error.message });
      else if (error instanceof LocalFileError) setState({ kind: "error", reason: "not-saved", message: error.message, storage: error.kind });
      else setState({ kind: "error", reason: "not-saved", message: "The recording could not be saved" });
    } finally {
      recorderRef.current = null;
    }
  }, [db]);

  const start = useCallback(async () => {
    if (!db) {
      setState({ kind: "error", reason: "failed", message: "Local storage is not ready" });
      return;
    }
    const recorder = createVoiceRecorder({
      source: source ?? createBrowserVoiceSource(),
      onProgress: (progress) => setState((current) => (current.kind === "recording" ? { kind: "recording", progress } : current)),
      onLimit: () => void finish(),
    });
    recorderRef.current = recorder;
    try {
      await recorder.start();
      setState({ kind: "recording", progress: recorder.progress() });
    } catch (error) {
      recorderRef.current = null;
      if (error instanceof VoiceCaptureError) setState({ kind: "error", reason: error.reason, message: error.message });
      else setState({ kind: "error", reason: "failed", message: "Could not start recording" });
    }
  }, [db, source, finish]);

  const cancel = useCallback(() => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setState({ kind: "idle" });
  }, []);

  const reset = useCallback(() => setState({ kind: "idle" }), []);

  return useMemo(() => ({ state, start, stop: finish, cancel, reset, maxSeconds: maxVoiceSeconds(VOICE_SAMPLE_RATE) }), [state, start, finish, cancel, reset]);
}

/** Object URL for playback of a stored recording (revoked on change/unmount). `error` is set when the bytes fail the integrity check. */
export function useVoicePlaybackUrl(db: LocalDb | null, ctx: LocalRepoContext, captureId: string | null) {
  const [result, setResult] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
  const ctxRef = useRef(ctx);
  useEffect(() => {
    ctxRef.current = ctx;
  });
  useEffect(() => {
    if (!db || !captureId) return;
    let url: string | null = null;
    let live = true;
    createVoiceStore(db, ctxRef.current)
      .playbackBlob(captureId)
      .then((blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setResult({ url, error: null });
      })
      .catch((error: unknown) => {
        if (live) setResult({ url: null, error: error instanceof Error ? error.message : "The recording could not be read" });
      });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [db, captureId]);
  return result;
}
