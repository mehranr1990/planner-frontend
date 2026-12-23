"use client";

import { Download, FileText, Plus, Share2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button, IconButton } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import type { MeetingDetail } from "@/data/messaging-domain";
import { useMessagingRepository } from "@/data/messaging-provider";
import { saveBlob } from "@/data/personal-services-queries";
import type { MeetingFileRow } from "@/data/shared/sh4a";
import { MEETING_UPLOAD_MAX_BYTES, MEETING_UPLOAD_TYPES, Sh4aError } from "@/data/shared/sh4a";
import { useSh4aFiles, useSh4aShare, useSh4aUpload } from "@/data/shared/sh4a-queries";
import { cn } from "@/lib/cn";
import { errorText } from "../../message-dialogs";
import { useMsgFormat } from "../../format";
import { useSh4aErrorText } from "./sh4a-error-text";

/*
 * SH-4a · meeting files (Files tab, live mode): create an upload (type + size limits checked before
 * sending), completion is refused while the file scanner is unavailable (PD-04) so such a file stays
 * "awaiting a scan" and is never shown as ready; share = the organiser's explicit action on their own
 * READY upload (the server re-checks role, owner, status and revision).
 */
export function Sh4aFilesPanel({ meeting: m }: { meeting: MeetingDetail }) {
  const t = useTranslations("SharedSh4a.files");
  const tMsg = useTranslations("Msg");
  const text = useSh4aErrorText();
  const f = useMsgFormat();
  const repo = useMessagingRepository();
  const files = useSh4aFiles(m.id, true);
  const upload = useSh4aUpload(m.id);
  const share = useSh4aShare(m.id);
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<{ tone: "danger" | "warning" | "success"; title: string; description?: string } | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<MeetingFileRow | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const pick = (file: File) => {
    setNotice(null);
    if (!(MEETING_UPLOAD_TYPES as readonly string[]).includes(file.type)) return setNotice({ tone: "danger", title: t("unsupportedType") });
    if (file.size < 1 || file.size > MEETING_UPLOAD_MAX_BYTES) return setNotice({ tone: "danger", title: t("sizeLimit", { max: f.bytes(MEETING_UPLOAD_MAX_BYTES) }) });
    upload.mutate(
      { file: { name: file.name, blob: file }, attemptId: crypto.randomUUID() },
      {
        onSuccess: (result) =>
          setNotice(result.outcome === "ready" ? { tone: "success", title: t("uploaded", { name: result.file.name }) } : { tone: "warning", title: t("blockedTitle", { name: result.file.name }), description: t("blockedBody") }),
        onError: (error) => setNotice(error instanceof Sh4aError && error.reason === "UNSCANNED_FILES_BLOCKED" ? { tone: "warning", title: text(error), description: t("blockedBody") } : { tone: "danger", title: text(error) }),
      },
    );
  };
  const download = async (file: MeetingFileRow) => {
    setDownloading(file.id);
    try {
      const { blob, name } = await repo.meetings.download(m.id, file.id);
      saveBlob(blob, name);
    } catch (error) {
      toast({ title: errorText(tMsg as never, error), tone: "danger" });
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {files.isPending ? <p role="status" className="text-sm text-fg-secondary">{t("loading")}</p> : null}
      {files.isError ? <InlineAlert tone="danger" title={text(files.error)} action={<InlineAlertAction onClick={() => void files.refetch()}>{t("retry")}</InlineAlertAction>} /> : null}
      {files.data?.length === 0 ? <p className="text-sm text-fg-secondary">{t("empty")}</p> : null}
      <ul className="flex flex-col gap-1">
        {(files.data ?? []).map((file) => (
          <li key={file.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-subtle p-3 text-sm">
            <Icon icon={FileText} size={16} />
            <bdi className="min-w-0 flex-1 truncate font-semibold">{file.name}</bdi>
            <span className="text-xs text-fg-secondary">{f.bytes(file.bytes)}</span>
            <span
              className={cn(
                "inline-flex h-7 items-center rounded-pill px-3 text-xs font-bold",
                file.status === "READY" ? "bg-success-soft text-success-text" : file.status === "REJECTED" ? "bg-danger-soft text-danger-text" : "bg-warning-soft text-warning-text",
              )}
            >
              {t(`status.${file.status}`)}
              {file.status === "READY" && file.shared ? ` · ${t("shared")}` : ""}
            </span>
            {file.status === "READY" ? (
              <IconButton icon={Download} size="sm" variant="ghost" label={downloading === file.id ? t("downloading") : t("download", { name: file.name })} disabled={downloading !== null} aria-busy={downloading === file.id} onClick={() => void download(file)} />
            ) : null}
            {/* Organiser's explicit share of their own READY upload; anything the server refuses is worded below. */}
            {file.status === "READY" && !file.shared && m.myRole === "organizer" && m.canEdit ? (
              <Button size="sm" variant="secondary" onClick={() => { setShareError(null); setShareTarget(file); }}>
                <Icon icon={Share2} size={16} />
                {t("share")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {files.data?.some((file) => file.status === "INITIATED") ? <p className="text-xs text-fg-secondary">{t("pendingNote")}</p> : null}
      {notice ? <InlineAlert tone={notice.tone} title={notice.title} description={notice.description} /> : null}
      <input
        ref={input}
        type="file"
        hidden
        accept={MEETING_UPLOAD_TYPES.join(",")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) pick(file);
          event.target.value = "";
        }}
      />
      <Button size="sm" variant="secondary" className="self-start" loading={upload.isPending} onClick={() => input.current?.click()}>
        <Icon icon={Plus} size={16} />
        {t("attach")}
      </Button>
      <p className="text-xs text-fg-secondary">{t("limits", { max: f.bytes(MEETING_UPLOAD_MAX_BYTES) })}</p>
      <ConfirmDialog
        open={shareTarget !== null}
        onOpenChange={(open) => !open && setShareTarget(null)}
        icon={Share2}
        title={t("shareTitle", { name: shareTarget?.name ?? "" })}
        description={t("shareBody")}
        confirmLabel={t("shareConfirm")}
        error={shareError}
        onConfirm={async () => {
          if (!shareTarget) return;
          setShareError(null);
          try {
            await share.mutateAsync({ id: shareTarget.id, revision: shareTarget.revision });
            toast({ title: t("sharedToast") });
          } catch (error) {
            setShareError(text(error));
            throw error;
          }
        }}
      />
    </div>
  );
}
