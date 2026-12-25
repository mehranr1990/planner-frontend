"use client";

// Offline voice capture sheet (P16, A1-043 / I-011): records audio on this device (WAV, the existing server voice limits),
// stores it locally and lets the person save it as an Inbox capture. No speech recognition (it may be unavailable offline),
// no upload. Rendered by features/sheets/voice-capture.tsx when `isLocalTree()`.
import { Mic } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { inboxKeys } from "@/data/query-keys";
import { usePreferences } from "@/features/preferences/use-preferences";
import { convertDigits } from "@/lib/locale/digits";
import type { LocalDb } from "../../db";
import { createVoiceStore, useLocalVoiceRecorder, useVoicePlaybackUrl, type VoiceSource } from "../../files";
import { captureWithVoice } from "../../repos/capture/voice-link";
import { useLocalProfile } from "../../repos";
import { makeRepoContext, type LocalRepoContext } from "../../repos/shared/context";

const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
};

export function LocalVoiceSheet({ onClose }: { onClose(): void }) {
  const { db } = useLocalProfile();
  const ctx = useMemo(() => makeRepoContext(), []);
  return <LocalVoiceSheetBody db={db} ctx={ctx} onClose={onClose} />;
}

export function LocalVoiceSheetBody({ db, ctx, source, onClose }: { db: LocalDb | null; ctx: LocalRepoContext; source?: VoiceSource; onClose(): void }) {
  const t = useTranslations("LocalVoice");
  const { digits } = usePreferences();
  const client = useQueryClient();
  const recorder = useLocalVoiceRecorder({ db, ctx, source });
  const { state } = recorder;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const num = (value: string | number) => convertDigits(String(value), digits);

  const errorText = (): string => {
    if (state.kind !== "error") return "";
    if (state.storage === "quota") return t("error.quota");
    if (state.storage === "integrity") return t("error.integrity");
    if (state.reason === "not-saved") return t("error.notSaved", { message: state.message });
    if (state.reason === "unsupported" || state.reason === "denied" || state.reason === "empty") return t(`error.${state.reason}`);
    return db ? t("error.failed") : t("error.notReady");
  };

  const send = async () => {
    if (state.kind !== "saved" || !db || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // The success toast follows the committed write, never precedes it.
      await captureWithVoice(db, ctx, { voiceCaptureId: state.capture.id, text: text.trim() || t("defaultText") });
      await client.invalidateQueries({ queryKey: inboxKeys.all });
      toast({ tone: "success", title: t("sent") });
      onClose();
    } catch (error) {
      setProblem(t("sendFailed", { reason: error instanceof Error ? error.message : "" }));
      setBusy(false);
    }
  };

  const discard = async () => {
    if (state.kind !== "saved" || !db || busy) return;
    if (!window.confirm(t("discardConfirm"))) return;
    setBusy(true);
    setProblem(null);
    try {
      await createVoiceStore(db, ctx).remove(state.capture.id);
      recorder.reset();
      setBusy(false);
    } catch (error) {
      setProblem(t("discardFailed", { reason: error instanceof Error ? error.message : "" }));
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-voice-capture data-local-voice data-state={state.kind}>
      {state.kind === "idle" ? (
        <>
          <p className="text-sm text-fg-secondary">{t("intro")}</p>
          <p className="text-xs text-fg-muted">{t("maxDuration", { seconds: num(recorder.maxSeconds) })}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {t("close")}
            </Button>
            <Button onClick={() => void recorder.start()}>
              <Icon icon={Mic} size={18} />
              {t("start")}
            </Button>
          </div>
        </>
      ) : null}

      {state.kind === "recording" ? (
        <>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-fg-secondary">
            <span aria-hidden="true" className="size-2.5 rounded-full bg-volt motion-safe:animate-pulse" />
            <span aria-live="polite">{t("recording")}</span>
            <span aria-hidden="true">·</span>
            <bdi dir="ltr" className="tabular-nums" role="timer" aria-label={t("elapsed")}>
              {num(clock(state.progress.elapsedMs))}
            </bdi>
          </div>
          <p className="text-xs text-fg-muted">
            {t("maxDuration", { seconds: num(recorder.maxSeconds) })} {t("remaining", { seconds: num(Math.ceil(state.progress.remainingMs / 1000)) })}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={recorder.cancel}>
              {t("cancel")}
            </Button>
            <Button onClick={() => void recorder.stop()}>{t("stop")}</Button>
          </div>
        </>
      ) : null}

      {state.kind === "saving" ? (
        <div role="status" className="flex items-center gap-3 text-sm text-fg-secondary">
          <Spinner />
          <span>{t("saving")}</span>
        </div>
      ) : null}

      {state.kind === "saved" ? (
        <>
          <p role="status" className="text-sm text-fg">
            {state.stoppedBy === "limit"
              ? t("savedLimit", { seconds: num(recorder.maxSeconds) })
              : t("saved", { seconds: num(Math.max(1, Math.round(state.capture.durationMs / 1000))) })}
          </p>
          <Playback db={db} ctx={ctx} captureId={state.capture.id} label={t("playback")} />
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-fg-secondary">{t("textLabel")}</span>
            <Textarea value={text} dir="auto" rows={3} disabled={busy} onChange={(event) => setText(event.target.value)} />
          </label>
          <p className="text-xs text-fg-muted">{t("textHint")}</p>
          {problem ? (
            <p role="alert" className="text-sm text-danger-text">
              {problem}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => void discard()}>
              {t("discard")}
            </Button>
            <Button disabled={busy} aria-busy={busy || undefined} onClick={() => void send()}>
              {busy ? t("toInboxBusy") : t("toInbox")}
            </Button>
          </div>
        </>
      ) : null}

      {state.kind === "error" ? (
        <>
          <p className="text-xs font-bold uppercase tracking-wide text-fg-secondary">{t("errorTitle")}</p>
          <p role="alert" className="text-sm text-fg-secondary">
            {errorText()}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {t("close")}
            </Button>
            {state.reason !== "unsupported" ? <Button onClick={recorder.reset}>{t("recordAgain")}</Button> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Plays the stored copy (integrity-checked); a damaged copy is reported, never played. */
function Playback({ db, ctx, captureId, label }: { db: LocalDb | null; ctx: LocalRepoContext; captureId: string; label: string }) {
  const t = useTranslations("LocalVoice");
  const { url, error } = useVoicePlaybackUrl(db, ctx, captureId);
  if (error) {
    return (
      <p role="alert" className="text-sm text-danger-text">
        {t("attachment.playFailed", { message: error })}
      </p>
    );
  }
  return url ? <audio controls src={url} aria-label={label} /> : null;
}
