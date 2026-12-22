"use client";

import { Archive, ChevronRight, Check, Lock, Pencil, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  useAcknowledgeKnowledgePage,
  useKnowledgeAcknowledgements,
  useKnowledgeDocument,
  useKnowledgePage,
  usePublishKnowledgePage,
  useRemindKnowledgePage,
  useSaveKnowledgeDraft,
  useUpdateKnowledgeDocument,
} from "@/data/company-knowledge-queries";
import { KNOWLEDGE_NOTE_MAX, KNOWLEDGE_PAGE_MAX, type KnowledgeContext, type KnowledgeDocumentRow, type KnowledgeFolderRow, type KnowledgePageState } from "@/data/company-knowledge-repo";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { EditDocumentDialog, PublishPageDialog } from "./knowledge-dialogs";
import { KnowledgeFiles } from "./knowledge-files";
import { ErrorNote, Pill, useErrorText } from "./knowledge-ui";

/*
 * P06-C · One opened document. Everything shown about acknowledgement is the server's own value: the page's
 * `ackRequired` / `acknowledged` for the published version, and (managers) the acknowledgement report's audience,
 * count and per-member status. A manager reading a draft is told it is a draft; members only ever see the published
 * version (the server withholds the rest). Archived documents and archived folders are read-only until restored.
 */

function Body({ text }: { text: string }) {
  return (
    <div dir="auto" className="flex flex-col gap-3 text-sm leading-relaxed text-fg">
      {text
        .split(/\n{2,}/)
        .filter((part) => part.trim())
        .map((part, index) => (
          <p key={index} className="whitespace-pre-line">
            {part}
          </p>
        ))}
    </div>
  );
}

const chainArchived = (folders: readonly KnowledgeFolderRow[], folderId: string | undefined): boolean => {
  let current = folders.find((row) => row.id === folderId);
  for (let depth = 0; current && depth < 10; depth += 1) {
    if (current.archived) return true;
    const up: string | null = current.parentId;
    current = folders.find((row) => row.id === up);
  }
  return false;
};

export function DocumentPane({
  context,
  folders,
  documents,
  documentId,
}: {
  context: KnowledgeContext;
  folders: KnowledgeFolderRow[];
  documents: KnowledgeDocumentRow[] | undefined;
  documentId: string;
}) {
  const t = useTranslations("CompanyKnowledgeFlow.doc");
  const { company } = useCompany();
  const inList = documents?.find((row) => row.id === documentId);
  const detail = useKnowledgeDocument(company.id, context.departmentId, documentId, documents !== undefined && !inList);
  const page = useKnowledgePage(company.id, context.departmentId, documentId);
  const row = inList ?? detail.data ?? undefined;

  if (page.isError) return <ErrorState onRetry={() => void page.refetch()} />;
  if (page.data === undefined || (documents !== undefined && !inList && detail.isPending)) return <AccessLoading />;
  // Unreadable, unpublished for this caller, or missing: the same answer, no discovery.
  if (!row && page.data === null) return <EmptyState icon={Lock} title={t("notAvailable")} />;
  return <DocumentView context={context} folders={folders} row={row} page={page.data} documentId={documentId} />;
}

function DocumentView({
  context,
  folders,
  row,
  page,
  documentId,
}: {
  context: KnowledgeContext;
  folders: KnowledgeFolderRow[];
  row: KnowledgeDocumentRow | undefined;
  page: KnowledgePageState | null;
  documentId: string;
}) {
  const t = useTranslations("CompanyKnowledgeFlow.doc");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const errorText = useErrorText();
  const update = useUpdateKnowledgeDocument(company.id);
  const [renaming, setRenaming] = useState(false);
  const folder = folders.find((item) => item.id === row?.folderId);
  const archivedAbove = chainArchived(folders, row?.folderId);
  const archived = Boolean(row?.archived);
  const manager = context.manages && writable;
  const editable = manager && !archived && !archivedAbove && (page?.canEdit ?? true);
  const title = row?.title ?? page?.title ?? "";
  const dept = context.departmentId;

  return (
    <>
      <ProductCard as="article" aria-labelledby="kb-title" className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="flex min-w-0 items-center gap-1 text-fg-secondary">
            {folder ? (
              <>
                <bdi className="truncate underline underline-offset-2">{folder.title}</bdi>
                <Icon icon={ChevronRight} size={12} mirror />
              </>
            ) : null}
            <bdi className="truncate font-semibold text-fg">{title}</bdi>
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            {archived ? <Pill tone="neutral">{t("archived")}</Pill> : null}
            {archivedAbove ? <Pill tone="neutral">{t("folderArchived")}</Pill> : null}
            {page?.publishedNumber != null ? <Pill tone="success">{t("published", { v: page.publishedNumber })}</Pill> : page?.number != null ? <Pill tone="warning">{t("notPublished")}</Pill> : null}
            {page?.publishedNumber != null && page.ackRequired ? (
              <span className="inline-flex items-center gap-1 rounded-pill bg-scope-soft px-2.5 py-1 font-bold text-scope-deep">
                <Icon icon={Check} size={12} />
                {t("ackRequired")}
              </span>
            ) : null}
          </span>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="kb-title" className="type-h1 text-fg">
              <bdi>{title}</bdi>
            </h2>
            {row?.description ? (
              <p dir="auto" className="text-sm text-fg-secondary">
                {row.description}
              </p>
            ) : null}
          </div>
          {manager && row ? (
            <div className="flex flex-wrap gap-1.5">
              {!archived && !archivedAbove ? (
                <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => setRenaming(true)}>
                  <Icon icon={Pencil} size={14} />
                  {t("rename")}
                </Button>
              ) : null}
              {archived ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ departmentId: dept, documentId, change: { archived: false } }, { onSuccess: () => toast({ title: t("restored") }) })}
                >
                  <Icon icon={Undo2} size={14} />
                  {t("restore")}
                </Button>
              ) : (
                <ConfirmDialog
                  title={t("archiveTitle")}
                  description={t("archiveBody")}
                  confirmLabel={t("archive")}
                  cancelLabel={t("cancel")}
                  tone="destructive"
                  icon={Archive}
                  error={errorText(update.error)}
                  onConfirm={() => update.mutateAsync({ departmentId: dept, documentId, change: { archived: true } }).then(() => toast({ title: t("archivedToast") }))}
                  trigger={
                    <Button variant="secondary" size="sm" className="gap-1.5" disabled={update.isPending}>
                      <Icon icon={Archive} size={14} />
                      {t("archive")}
                    </Button>
                  }
                />
              )}
            </div>
          ) : null}
        </div>
        {archived || archivedAbove ? <InlineAlert tone="warning" title={archived ? t("archivedNote") : t("folderArchivedNote")} /> : null}
        {update.isError && !update.isPending ? <ErrorNote error={update.error} /> : null}
        <PageSection context={context} page={page} editable={editable} />
        <KnowledgeFiles departmentId={dept} documentId={documentId} canEdit={editable} />
        {page ? <Acknowledgement context={context} page={page} manager={manager && !archived && !archivedAbove} /> : null}
      </ProductCard>
      {page && page.versions.length > 0 ? <History context={context} page={page} editable={editable} /> : null}
      {renaming && row ? <EditDocumentDialog departmentId={dept} document={row} onClose={() => setRenaming(false)} /> : null}
    </>
  );

}

/* ── The page text: read, write a draft, publish ── */

function PageSection({ context, page, editable }: { context: KnowledgeContext; page: KnowledgePageState | null; editable: boolean }) {
  const t = useTranslations("CompanyKnowledgeFlow.page");
  const { company } = useCompany();
  const dept = context.departmentId;
  const save = useSaveKnowledgeDraft(company.id);
  const publish = usePublishKnowledgePage(company.id);
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [draft, setDraft] = useState(page?.body ?? "");
  const [note, setNote] = useState("");
  const [ack, setAck] = useState(page?.ackRequired ?? false);
  const [partial, setPartial] = useState<number | null>(null);
  const documentId = page?.documentId;
  const hasText = page?.number != null && page.body !== null;
  const isDraft = hasText && page!.number !== page!.publishedNumber;

  const open = () => {
    setDraft(page?.body ?? "");
    setNote("");
    setAck(page?.ackRequired ?? false);
    setPartial(null);
    setEditing(true);
  };

  // Documents are read through their page: a file-only document has none to show for a reader.
  if (!page || !documentId) return null;

  return (
    <section aria-label={t("title")} className="flex flex-col gap-3">
      {editing ? (
        <form
          method="post"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
          }}
        >
          <Field>
            <FieldLabel>{t("body")}</FieldLabel>
            <Textarea dir="auto" rows={10} maxLength={KNOWLEDGE_PAGE_MAX} value={draft} onChange={(event) => setDraft(event.target.value)} />
            <p className="text-xs text-fg-secondary">{t("bodyHint")}</p>
          </Field>
          <Field>
            <FieldLabel>{t("changeNote")}</FieldLabel>
            <Input dir="auto" maxLength={KNOWLEDGE_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <Switch label={t("requireAck")} description={page.ackRequired ? t("requireAckOn") : t("requireAckHint")} checked={ack} onCheckedChange={setAck} />
          {partial !== null ? <InlineAlert tone="warning" title={t("savedNotPublished", { v: partial })} /> : null}
          <ErrorNote error={save.error ?? publish.error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={save.isPending || publish.isPending || !draft.trim() || draft === page.body}
              onClick={() => save.mutate({ departmentId: dept, documentId, body: draft, note }, { onSuccess: (saved) => { toast({ title: t("savedDraft", { v: saved.number ?? 0 }) }); setEditing(false); } })}
            >
              {t("saveDraft")}
            </Button>
            <Button
              type="button"
              disabled={save.isPending || publish.isPending || !draft.trim() || (draft === page.body && !isDraft)}
              onClick={async () => {
                let number = page.number;
                try {
                  if (draft !== page.body || number === null) {
                    const saved = await save.mutateAsync({ departmentId: dept, documentId, body: draft, note });
                    number = saved.number;
                  }
                  if (number === null) return;
                  setPartial(number);
                  await publish.mutateAsync({ departmentId: dept, documentId, number, ackRequired: ack });
                  setPartial(null);
                  toast({ title: t("publishedToast", { v: number }) });
                  setEditing(false);
                } catch {
                  // The refusal is shown by ErrorNote; a saved-but-unpublished version is named above.
                }
              }}
            >
              {t("publish")}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {hasText ? (
            <>
              {isDraft && editable ? (
                <InlineAlert
                  tone="info"
                  title={t("draftTitle", { v: page.number ?? 0 })}
                  description={page.publishedNumber === null ? t("draftNone") : t("draftBody", { v: page.publishedNumber })}
                />
              ) : null}
              <Body text={page.body ?? ""} />
            </>
          ) : (
            <p className="text-sm text-fg-muted">{editable ? t("noText") : t("noTextRead")}</p>
          )}
          {editable ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" className="gap-1.5" onClick={open}>
                <Icon icon={Pencil} size={14} />
                {hasText ? t("edit") : t("write")}
              </Button>
              {isDraft ? (
                <Button size="sm" onClick={() => setPublishing(true)}>
                  {t("publishVersion", { v: page.number ?? 0 })}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {publishing && page.number !== null ? <PublishPageDialog departmentId={dept} page={page} number={page.number} onClose={() => setPublishing(false)} /> : null}
    </section>
  );
}

/* ── Acknowledgement: the reader's button, the manager's tracking ── */

function Acknowledgement({ context, page, manager }: { context: KnowledgeContext; page: KnowledgePageState; manager: boolean }) {
  const t = useTranslations("CompanyKnowledgeFlow.ack");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const dept = context.departmentId;
  const required = page.ackRequired && page.publishedNumber !== null;
  const ack = useAcknowledgeKnowledgePage(company.id);
  const remind = useRemindKnowledgePage(company.id);
  const report = useKnowledgeAcknowledgements(company.id, dept, page.documentId, required && manager);
  const writable = useCompanyWritable();
  if (!required) return null;
  const version = page.publishedNumber!;
  const reminded = page.remindedNumber === version;
  return (
    <section aria-label={t("title")} className="flex flex-col gap-3 rounded-row bg-scope-soft/60 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <Icon icon={Check} size={16} className="shrink-0 text-scope-deep" />
        <p className="min-w-0 flex-1 text-sm font-semibold text-fg">{t("required", { v: version })}</p>
        {page.acknowledged ? (
          <span className="text-xs font-bold text-scope-deep">{t("youAcked", { v: version })}</span>
        ) : writable ? (
          <Button size="sm" disabled={ack.isPending} onClick={() => ack.mutate({ departmentId: dept, documentId: page.documentId }, { onSuccess: () => toast({ title: t("acked") }) })}>
            {t("acknowledge")}
          </Button>
        ) : null}
      </div>
      <ErrorNote error={ack.error ?? remind.error} />
      {manager ? (
        <div className="flex flex-col gap-2">
          {report.isError ? (
            <InlineAlert tone="danger" title={t("reportFailed")} />
          ) : report.data === undefined ? (
            <AccessLoading />
          ) : report.data === null ? (
            <p className="text-xs text-fg-secondary">{t("noReport")}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-fg">{t("count", { n: format.number(report.data.acknowledged), total: format.number(report.data.audience), v: report.data.number })}</p>
                <Button
                  size="sm"
                  variant="secondary"
                  className="bg-surface"
                  disabled={remind.isPending || report.data.acknowledged >= report.data.audience}
                  onClick={() =>
                    remind.mutate(
                      { departmentId: dept, documentId: page.documentId },
                      { onSuccess: (result) => toast({ title: t("reminded", { n: format.number(result.delivered) }) }) },
                    )
                  }
                >
                  {reminded ? t("remindAgain") : t("remind")}
                </Button>
              </div>
              {reminded ? <p className="text-xs text-fg-secondary">{t("remindedNote")}</p> : null}
              <ul aria-label={t("members")} className="flex flex-col gap-1">
                {report.data.members.map((member) => (
                  <li key={member.accessId} className="flex items-center gap-2 rounded-row bg-surface px-3 py-1.5 text-xs">
                    <bdi className="min-w-0 flex-1 truncate font-semibold text-fg">{member.name || t("unnamed")}</bdi>
                    {member.acknowledgedAt ? (
                      <Pill tone="success">{t("done", { date: format.day(member.acknowledgedAt.slice(0, 10)) })}</Pill>
                    ) : (
                      <Pill tone="neutral">{t("pending")}</Pill>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

/* ── Version history: view, restore as a new (draft) version ── */

function History({ context, page, editable }: { context: KnowledgeContext; page: KnowledgePageState; editable: boolean }) {
  const t = useTranslations("CompanyKnowledgeFlow.history");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const [viewing, setViewing] = useState<number | null>(null);
  const old = useKnowledgePage(company.id, context.departmentId, page.documentId, viewing ?? undefined, viewing !== null);
  const save = useSaveKnowledgeDraft(company.id);
  return (
    <ProductCard as="aside" aria-labelledby="kb-versions" className="gap-3 self-start lg:col-span-2 xl:col-span-1">
      <h2 id="kb-versions" className="type-title text-fg">
        {t("title")}
      </h2>
      <ul className="flex flex-col gap-1.5">
        {page.versions.map((version) => (
          <li key={version.number} className="flex flex-wrap items-center gap-2 text-sm">
            <span
              className={cn(
                "shrink-0 rounded-pill px-2 py-0.5 text-xs font-bold",
                version.number === page.publishedNumber ? "bg-scope-soft text-scope-deep" : "inset-ring inset-ring-outline text-fg",
              )}
            >
              v{version.number}
            </span>
            {page.publishedNumber !== null && version.number > page.publishedNumber ? <Pill tone="warning">{t("draft")}</Pill> : null}
            <bdi className="min-w-0 flex-1 truncate font-semibold text-fg">{version.note || version.by}</bdi>
            <span className="shrink-0 text-xs text-fg-muted">{format.day(version.at.slice(0, 10))}</span>
            <button
              type="button"
              aria-label={t("viewLabel", { v: version.number })}
              onClick={() => setViewing(viewing === version.number ? null : version.number)}
              className="rounded-pill px-2 py-1 text-xs font-bold text-scope-deep hover:bg-subtle"
            >
              {viewing === version.number ? t("hide") : t("view")}
            </button>
          </li>
        ))}
      </ul>
      {viewing !== null ? (
        <section aria-label={t("viewing", { v: viewing })} className="flex flex-col gap-2 rounded-row px-4 py-3 inset-ring inset-ring-line">
          <h3 className="text-sm font-bold text-fg">{t("viewing", { v: viewing })}</h3>
          {old.isError ? (
            <InlineAlert tone="danger" title={t("loadFailed")} />
          ) : old.data === undefined ? (
            <AccessLoading />
          ) : old.data === null ? (
            <p className="text-xs text-fg-muted">{t("gone")}</p>
          ) : (
            <>
              <Body text={old.data.body ?? ""} />
              {editable && old.data.body ? (
                <div className="flex flex-col gap-2">
                  <ErrorNote error={save.error} />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="self-start"
                    disabled={save.isPending}
                    onClick={() =>
                      save.mutate(
                        { departmentId: context.departmentId, documentId: page.documentId, body: old.data!.body!, note: t("restoreNote", { v: viewing }) },
                        { onSuccess: (saved) => { toast({ title: t("restored", { v: viewing, n: saved.number ?? 0 }) }); setViewing(null); } },
                      )
                    }
                  >
                    {t("restore", { v: viewing })}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : null}
    </ProductCard>
  );
}
