"use client";

// The Inbox row's recording on this device: play (integrity-checked) and remove (capture detaches and the file + bytes are
// purged in ONE transaction, repos/capture/voice-link.ts). Rendered by features/inbox/voice-attachment.tsx when `isLocalTree()`.
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { inboxKeys } from "@/data/query-keys";
import type { LocalDb } from "../../db";
import { useVoicePlaybackUrl } from "../../files";
import { findVoiceCaptureByFile, removeVoiceFromCapture } from "../../repos/capture/voice-link";
import { useLocalProfile } from "../../repos";
import { makeRepoContext, type LocalRepoContext } from "../../repos/shared/context";

export default function LocalVoiceAttachmentHost({ captureId, fileId }: { captureId: string; fileId?: string }) {
  const { db } = useLocalProfile();
  const ctx = useMemo(() => makeRepoContext(), []);
  const [retained, setRetained] = useState(fileId ?? null);
  const [seen, setSeen] = useState(fileId);
  if (fileId !== seen) {
    setSeen(fileId);
    if (fileId) setRetained(fileId);
  }
  if (!retained) return null;
  return <LocalVoiceAttachment key={retained} db={db} ctx={ctx} inboxId={captureId} fileId={retained} onRemoved={() => setRetained(null)} />;
}

export function LocalVoiceAttachment({ db, ctx, inboxId, fileId, onRemoved }: { db: LocalDb | null; ctx: LocalRepoContext; inboxId: string; fileId: string; onRemoved?(): void }) {
  const t = useTranslations("Personal.runtime");
  const tv = useTranslations("LocalVoice");
  const client = useQueryClient();
  const [voiceId, setVoiceId] = useState<string | null | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!db) return;
    let live = true;
    void findVoiceCaptureByFile(db, fileId).then((row) => {
      if (live) setVoiceId(row?.id ?? null);
    });
    return () => {
      live = false;
    };
  }, [db, fileId]);

  const remove = async () => {
    if (!db || busy || !window.confirm(t("removeVoiceHelp"))) return;
    setBusy(true);
    setProblem(null);
    try {
      await removeVoiceFromCapture(db, ctx, inboxId);
      setPlaying(false);
      await client.invalidateQueries({ queryKey: inboxKeys.all });
      onRemoved?.();
    } catch (error) {
      setProblem(tv("attachment.removeFailed", { message: error instanceof Error ? error.message : "" }));
      setBusy(false);
    }
  };

  return (
    <section aria-label={t("voicePlayback")} data-local-voice-attachment className="flex flex-col gap-2 rounded-xl bg-surface p-3">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || !voiceId || playing} onClick={() => setPlaying(true)}>
          {t("voicePlayback")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void remove()}>
          {t("removeRecording")}
        </Button>
      </div>
      {voiceId === null ? <p role="alert">{tv("attachment.unavailable")}</p> : null}
      {playing && voiceId ? <Player db={db} ctx={ctx} voiceId={voiceId} /> : null}
      {problem ? <p role="alert">{problem}</p> : null}
    </section>
  );
}

function Player({ db, ctx, voiceId }: { db: LocalDb | null; ctx: LocalRepoContext; voiceId: string }) {
  const t = useTranslations("Personal.runtime");
  const tv = useTranslations("LocalVoice");
  const { url, error } = useVoicePlaybackUrl(db, ctx, voiceId);
  if (error) return <p role="alert">{tv("attachment.playFailed", { message: error })}</p>;
  if (!url) return null;
  return (
    <>
      <audio controls src={url} aria-label={t("voicePlayback")} />
      <a className="text-sm underline" href={url} download="voice.wav">
        {t("downloadRecording")}
      </a>
    </>
  );
}
