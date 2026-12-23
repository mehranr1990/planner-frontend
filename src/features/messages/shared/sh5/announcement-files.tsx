"use client";

import { ChevronDown, Download, FileText, Paperclip, Plus, Upload, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useMessagingMutation } from "@/data/messaging-queries";
import type { Sh5File } from "@/data/shared/sh5";
import { ANNOUNCEMENT_FILE_MAX_BYTES, announcementFileType } from "@/data/shared/sh5-staging";
import { useAnnouncementFile, useAnnouncementFiles } from "@/data/shared/sh5-queries";
import { cn } from "@/lib/cn";
import { useMsgFormat } from "../../format";
import { sh5ErrorKey } from "./sh5-errors";

export const ANNOUNCEMENT_FILE_ACCEPT = ".txt,.pdf,.png,.jpg,.jpeg,text/plain,application/pdf,image/png,image/jpeg";

/*
 * Attachments of one announcement: list, add (manager), detail, upload bytes
 * (an INITIATED record), abort an INITIATED upload, authenticated download.
 * Files are scanned by the server before they can be READY; while scanning is
 * unavailable the upload is refused and the record stays "waiting" (never READY).
 */
export function AnnouncementFiles({ announcementId, canManage, count }: { announcementId: string; canManage: boolean; count: number }) {
  const t = useTranslations("SharedSh5");
  const [open, setOpen] = useState(false);
  const panelId = `an-files-${announcementId}`;
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" variant="ghost" className="self-start" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)}>
        <Icon icon={Paperclip} size={16} />
        {t("files.toggle", { count })}
        <Icon icon={ChevronDown} size={16} className={cn("transition-transform", open && "rotate-180")} />
      </Button>
      {open ? <FilesPanel id={panelId} announcementId={announcementId} canManage={canManage} /> : null}
    </div>
  );
}

function FilesPanel({ id, announcementId, canManage }: { id: string; announcementId: string; canManage: boolean }) {
  const t = useTranslations("SharedSh5");
  const f = useMsgFormat();
  const list = useAnnouncementFiles(announcementId, true);
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const add = useMessagingMutation(async (repo, file: File) => {
    const created = await repo.shared!.sh5.files.create(announcementId, file);
    try {
      await repo.shared!.sh5.files.complete(announcementId, created.id, file);
      return null;
    } catch (error) {
      return error; // the record exists (INITIATED); the refusal is shown and the row stays visible
    }
  });

  const pick = (file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    if (!announcementFileType(file)) return setProblem(t("errors.unsupportedType"));
    if (file.size < 1) return setProblem(t("errors.empty"));
    if (file.size > ANNOUNCEMENT_FILE_MAX_BYTES) return setProblem(t("errors.tooLargeLimit", { size: f.bytes(ANNOUNCEMENT_FILE_MAX_BYTES) }));
    add.mutate(file, {
      onSuccess: (refusal) => (refusal ? setProblem(t(sh5ErrorKey(refusal, "upload") as never)) : toast({ title: t("files.added") })),
      onError: (e) => setProblem(t(sh5ErrorKey(e, "upload") as never)),
    });
  };

  return (
    <div id={id} className="flex flex-col gap-2 rounded-2xl bg-subtle p-3">
      {list.isPending ? (
        <p className="flex items-center gap-2 text-sm text-fg-secondary" role="status">
          <Spinner size="sm" />
          {t("files.loading")}
        </p>
      ) : list.isError ? (
        <InlineAlert tone="danger" title={t(sh5ErrorKey(list.error, "files") as never)} />
      ) : list.data.length === 0 ? (
        <p className="text-sm text-fg-secondary">{t("files.empty")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.data.map((file) => (
            <FileRow key={file.id} announcementId={announcementId} file={file} canManage={canManage} onProblem={setProblem} />
          ))}
        </ul>
      )}
      {problem ? <InlineAlert tone="danger" title={problem} /> : null}
      {canManage ? (
        <div className="flex flex-col gap-1">
          <input
            ref={picker}
            type="file"
            accept={ANNOUNCEMENT_FILE_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-label={t("files.pick")}
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button size="sm" variant="secondary" className="self-start" loading={add.isPending} onClick={() => picker.current?.click()}>
            <Icon icon={Plus} size={16} />
            {t("files.add")}
          </Button>
          <p className="text-xs text-fg-secondary">{t("files.limits", { size: f.bytes(ANNOUNCEMENT_FILE_MAX_BYTES) })}</p>
        </div>
      ) : null}
    </div>
  );
}

function FileRow({ announcementId, file, canManage, onProblem }: { announcementId: string; file: Sh5File; canManage: boolean; onProblem: (message: string | null) => void }) {
  const t = useTranslations("SharedSh5");
  const f = useMsgFormat();
  const picker = useRef<HTMLInputElement>(null);
  const [details, setDetails] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const detail = useAnnouncementFile(announcementId, file.id, details);
  const download = useMessagingMutation<void, void>(async (repo) => {
    const { blob, name } = await repo.shared!.sh5.files.download(announcementId, file.id);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  const upload = useMessagingMutation((repo, bytes: File) => repo.shared!.sh5.files.complete(announcementId, file.id, bytes));
  const cancel = useMessagingMutation<void, Sh5File>((repo) => repo.shared!.sh5.files.cancel(announcementId, file.id));

  const retry = (bytes: File | undefined) => {
    if (!bytes) return;
    onProblem(null);
    if (bytes.size !== file.expectedSize) return onProblem(t("files.sizeMismatch", { name: file.filename }));
    upload.mutate(bytes, { onSuccess: () => toast({ title: t("files.uploaded") }), onError: (e) => onProblem(t(sh5ErrorKey(e, "upload") as never)) });
  };
  const status = file.status;
  const shown = detail.data ?? file;

  return (
    <li className="flex flex-col gap-2 rounded-xl bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Icon icon={FileText} size={18} className="shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold">
            <bdi>{file.filename}</bdi>
          </p>
          <p className="text-xs text-fg-secondary">{t("files.meta", { type: file.mimeType, size: f.bytes(file.expectedSize) })}</p>
        </div>
        <span
          data-status={status}
          className={cn(
            "shrink-0 rounded-pill px-2.5 py-0.5 text-xs font-bold",
            status === "READY" ? "bg-success-soft text-success-text" : status === "INITIATED" ? "bg-info-soft text-info-text" : "bg-danger-soft text-danger-text",
          )}
        >
          {t(`files.status.${status}` as never)}
        </span>
      </div>
      {status === "INITIATED" ? <p className="text-xs text-fg-secondary">{t("files.waiting", { date: `${f.date(file.uploadExpiresAt)} ${f.time(file.uploadExpiresAt)}` })}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" aria-expanded={details} onClick={() => setDetails((v) => !v)}>
          {t("files.details")}
        </Button>
        {status === "READY" ? (
          <Button size="sm" variant="secondary" loading={download.isPending} onClick={() => download.mutate(undefined, { onError: (e) => onProblem(t(sh5ErrorKey(e) as never)) })}>
            <Icon icon={Download} size={16} />
            {t("files.download")}
          </Button>
        ) : null}
        {status === "INITIATED" && canManage ? (
          <>
            <input
              ref={picker}
              type="file"
              accept={ANNOUNCEMENT_FILE_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label={t("files.pickFor", { name: file.filename })}
              onChange={(e) => {
                retry(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button size="sm" variant="secondary" loading={upload.isPending} onClick={() => picker.current?.click()}>
              <Icon icon={Upload} size={16} />
              {t("files.upload")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
              <Icon icon={X} size={16} />
              {t("files.cancel")}
            </Button>
            <ConfirmDialog
              open={confirm}
              onOpenChange={(next) => {
                setConfirm(next);
                if (!next) setCancelError(null);
              }}
              tone="destructive"
              title={t("files.cancelTitle", { name: file.filename })}
              description={t("files.cancelDescription")}
              confirmLabel={t("files.cancelConfirm")}
              error={cancelError}
              onConfirm={async () => {
                setCancelError(null);
                try {
                  await cancel.mutateAsync();
                  toast({ title: t("files.cancelled") });
                } catch (e) {
                  setCancelError(t(sh5ErrorKey(e) as never));
                  throw e;
                }
              }}
            />
          </>
        ) : null}
      </div>
      {details ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" aria-busy={detail.isPending}>
          {detail.isError ? (
            <InlineAlert tone="danger" title={t(sh5ErrorKey(detail.error, "files") as never)} className="col-span-2" />
          ) : (
            <>
              <dt className="text-fg-secondary">{t("files.detail.type")}</dt>
              <dd>{shown.mimeType}</dd>
              <dt className="text-fg-secondary">{t("files.detail.size")}</dt>
              <dd>{shown.actualSize !== null ? f.bytes(shown.actualSize) : t("files.detail.expected", { size: f.bytes(shown.expectedSize) })}</dd>
              <dt className="text-fg-secondary">{t("files.detail.created")}</dt>
              <dd>{`${f.date(shown.createdAt)} ${f.time(shown.createdAt)}`}</dd>
              {shown.status === "INITIATED" ? (
                <>
                  <dt className="text-fg-secondary">{t("files.detail.expires")}</dt>
                  <dd>{`${f.date(shown.uploadExpiresAt)} ${f.time(shown.uploadExpiresAt)}`}</dd>
                </>
              ) : null}
              {shown.sha256 ? (
                <>
                  <dt className="text-fg-secondary">{t("files.detail.sha")}</dt>
                  <dd dir="ltr" className="break-all font-mono">
                    {shown.sha256}
                  </dd>
                </>
              ) : null}
            </>
          )}
        </dl>
      ) : null}
    </li>
  );
}
