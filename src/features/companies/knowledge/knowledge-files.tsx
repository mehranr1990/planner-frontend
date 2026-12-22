"use client";

import { Download, Paperclip, Trash2, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { newIdempotencyKey } from "@/api/client";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import {
  useCompleteKnowledgeFile,
  useDownloadKnowledgeFile,
  useKnowledgeFileVersions,
  usePublishKnowledgeFile,
  useRemoveKnowledgeFile,
  useUploadKnowledgeFile,
} from "@/data/company-knowledge-queries";
import { KNOWLEDGE_FILE_TYPES, knowledgeFileProblem, type KnowledgeFileVersion } from "@/data/company-knowledge-repo";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { ErrorNote, Pill, sizeLabel, useErrorText } from "./knowledge-ui";

/*
 * P06-C · File versions of one document: attach (intent → bytes), publish, remove, download. The list shows exactly
 * what the server says: INITIATED (the bytes never arrived), READY, REJECTED (refused by the Backend, e.g. while file
 * scanning is unavailable). Nothing here widens the type or size limits or skips scanning.
 */

export function KnowledgeFiles({ departmentId, documentId, canEdit }: { departmentId: string | null; documentId: string; canEdit: boolean }) {
  const t = useTranslations("CompanyKnowledgeFlow.files");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const versions = useKnowledgeFileVersions(company.id, departmentId, documentId);
  const upload = useUploadKnowledgeFile(company.id);
  const complete = useCompleteKnowledgeFile(company.id);
  const publish = usePublishKnowledgeFile(company.id);
  const remove = useRemoveKnowledgeFile(company.id);
  const download = useDownloadKnowledgeFile(company.id);
  const tp = useTranslations("CompanyKnowledgeFlow.files.problem");
  const errorText = useErrorText();
  const input = useRef<HTMLInputElement>(null);
  const retryInput = useRef<HTMLInputElement>(null);
  const [retryFor, setRetryFor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // One id per picked file: a retry of the same pick replays the same intent.
  const picked = useRef<{ key: string; id: string } | null>(null);

  const rows = versions.data ?? [];
  if (!canEdit && versions.data && rows.length === 0) return null;

  const check = (file: File) => {
    const found = knowledgeFileProblem(file);
    setProblem(found ? tp(found) : null);
    return !found;
  };
  const attach = (file: File) => {
    if (!check(file)) return;
    const key = `${file.name}|${file.size}|${file.lastModified}`;
    if (picked.current?.key !== key) picked.current = { key, id: newIdempotencyKey() };
    upload.mutate(
      { departmentId, documentId, file, actionId: picked.current.id },
      {
        onSuccess: (version) => {
          picked.current = null;
          toast({ title: t(version.status === "ready" ? "attached" : "attachedPending") });
        },
      },
    );
  };
  const save = (version: KnowledgeFileVersion) =>
    download.mutate(
      { departmentId, documentId, version },
      {
        onSuccess: (result) => {
          const url = URL.createObjectURL(result.file);
          const link = document.createElement("a");
          link.href = url;
          link.download = result.name;
          link.click();
          URL.revokeObjectURL(url);
        },
      },
    );
  const statusPill = (version: KnowledgeFileVersion) =>
    version.status === "ready" ? <Pill tone="success">{t("status.ready")}</Pill> : version.status === "rejected" ? <Pill tone="danger">{t("status.rejected")}</Pill> : <Pill tone="warning">{t("status.initiated")}</Pill>;

  return (
    <section aria-label={t("title")} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-fg">{t("title")}</h3>
        {canEdit ? (
          <>
            <input
              ref={input}
              type="file"
              hidden
              aria-label={t("pick")}
              accept={KNOWLEDGE_FILE_TYPES.join(",")}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) attach(file);
              }}
            />
            <Button variant="secondary" size="sm" className="gap-1.5" disabled={upload.isPending} onClick={() => input.current?.click()}>
              <Icon icon={Paperclip} size={14} />
              {t("attach")}
            </Button>
          </>
        ) : null}
      </div>
      {canEdit ? <p className="text-xs text-fg-secondary">{t("rules")}</p> : null}
      {problem ? <InlineAlert tone="danger" title={problem} /> : null}
      <ErrorNote error={upload.error ?? complete.error ?? publish.error ?? download.error} />
      {versions.isError ? <InlineAlert tone="danger" title={t("loadFailed")} /> : null}
      {upload.isPending ? <p className="text-xs font-semibold text-fg-secondary">{t("uploading")}</p> : null}
      <input
        ref={retryInput}
        type="file"
        hidden
        aria-label={t("pickAgain")}
        accept={KNOWLEDGE_FILE_TYPES.join(",")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file || !retryFor || !check(file)) return;
          complete.mutate({ departmentId, documentId, versionId: retryFor, file }, { onSuccess: () => toast({ title: t("attached") }) });
        }}
      />
      {versions.isPending ? (
        <AccessLoading />
      ) : rows.length === 0 ? (
        <p className="text-xs text-fg-muted">{t("empty")}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.map((version) => (
            <li key={version.id} className="flex flex-col gap-1.5 rounded-row bg-subtle px-3 py-2 text-xs font-semibold text-fg">
              <div className="flex flex-wrap items-center gap-2">
                <Icon icon={Paperclip} size={13} className="shrink-0 text-fg-secondary" />
                <bdi className="min-w-0 flex-1 truncate">{version.filename}</bdi>
                <span className="text-fg-muted" dir="ltr">
                  {sizeLabel(version.actualSize ?? version.expectedSize)}
                </span>
                {statusPill(version)}
                {version.current ? <Pill tone="info">{t("current")}</Pill> : version.published ? <Pill tone="neutral">{t("published")}</Pill> : null}
                <span className="text-fg-muted">{format.day(version.createdAt.slice(0, 10))}</span>
              </div>
              {version.status === "initiated" ? <p className="font-normal text-fg-secondary">{t("initiatedNote")}</p> : null}
              {version.status === "rejected" ? <p className="font-normal text-danger-text">{t("rejectedNote")}</p> : null}
              <div className="flex flex-wrap gap-1.5">
                {version.status === "ready" ? (
                  <Button variant="ghost" size="sm" className="gap-1.5" disabled={download.isPending} onClick={() => save(version)}>
                    <Icon icon={Download} size={14} />
                    {t("download")}
                  </Button>
                ) : null}
                {canEdit && version.status === "ready" && !version.published ? (
                  <Button size="sm" disabled={publish.isPending} onClick={() => publish.mutate({ departmentId, documentId, versionId: version.id }, { onSuccess: () => toast({ title: t("publishedToast") }) })}>
                    {t("publish")}
                  </Button>
                ) : null}
                {canEdit && version.status === "initiated" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="gap-1.5"
                    disabled={complete.isPending}
                    onClick={() => {
                      setRetryFor(version.id);
                      retryInput.current?.click();
                    }}
                  >
                    <Icon icon={Upload} size={14} />
                    {t("sendFile")}
                  </Button>
                ) : null}
                {canEdit && !version.published ? (
                  <ConfirmDialog
                    title={t("removeTitle")}
                    description={t("removeBody", { name: version.filename })}
                    confirmLabel={t("remove")}
                    cancelLabel={t("cancel")}
                    tone="destructive"
                    error={errorText(remove.error)}
                    onConfirm={() => remove.mutateAsync({ departmentId, documentId, versionId: version.id }).then(() => toast({ title: t("removed") }))}
                    trigger={
                      <Button variant="ghost" size="sm" className="gap-1.5" disabled={remove.isPending}>
                        <Icon icon={Trash2} size={14} />
                        {t("remove")}
                      </Button>
                    }
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
