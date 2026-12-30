"use client";

import { FileText, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { ProjectDocument } from "@/data/project-work-domain";
import { useProjectDocuments } from "@/data/project-work-queries";
import { useRecoveryFormat } from "@/features/recovery/recovery-format";
import { cn } from "@/lib/cn";
import { RecordFiles } from "../files/record-files";
import { useProject } from "../project-gate";
import { ProjectPageHeader } from "../project-page-header";
import { useWorkError } from "../work/task-work-panels";

/*
 * PRJ-5 · Project documents: written pages kept with the project. Every save is a new server version (earlier
 * ones stay readable); delete retires the page. The editor saves against the revision it loaded: if someone else
 * saved first, the person is told and can reload (nothing is overwritten silently).
 */

export function DocumentsScreen() {
  const t = useTranslations("ProjectWork.documents");
  const message = useWorkError();
  const { project, capabilities } = useProject();
  const docs = useProjectDocuments(project.id);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const canWrite = capabilities.editTasks;
  const list = docs.query.data ?? [];
  const listed = list.find((item) => item.id === selectedId) ?? null;
  // Opening a document reads it again: the editor starts from the server's current revision.
  const opened = useQuery({ queryKey: ["project-work", project.id, "document", selectedId, listed?.revision ?? null], queryFn: () => docs.open(selectedId!), enabled: listed !== null, retry: false });
  const selected = opened.data ?? null;

  const header = (
    <ProjectPageHeader
      module="files"
      resource={t("title")}
      title={t("title")}
      actions={
        canWrite ? (
          <Button size="lg" className="gap-2" onClick={() => setCreating(true)}>
            <Icon icon={Plus} size={18} />
            {t("new")}
          </Button>
        ) : null
      }
    />
  );
  if (docs.query.isPending) return (<>{header}<AccessLoading /></>);
  if (docs.query.isError)
    return (
      <>
        {header}
        <InlineAlert tone="warning" title={message(docs.query.error)} action={<InlineAlertAction onClick={() => void docs.query.refetch()}>{t("retry")}</InlineAlertAction>} />
      </>
    );

  return (
    <>
      {header}
      <div className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <section aria-label={t("list")} className="flex flex-col gap-1 rounded-[28px] bg-surface p-3">
          {list.length === 0 ? <p className="p-2 text-sm text-fg-muted">{t("empty")}</p> : null}
          <ul className="flex flex-col gap-1">
            {list.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={item.id === selected?.id ? "true" : undefined}
                  onClick={() => setSelectedId(item.id)}
                  className={cn("flex min-h-11 w-full items-center gap-2 rounded-row px-2 text-start text-sm font-semibold text-fg hover:bg-subtle focus-visible:focus-ring", item.id === selected?.id && "bg-subtle")}
                >
                  <Icon icon={FileText} size={16} className="shrink-0 text-icon-muted" />
                  <bdi className="truncate">{item.title}</bdi>
                </button>
              </li>
            ))}
          </ul>
        </section>
        {selected ? <DocumentEditor key={`${selected.id}:${selected.revision}`} doc={selected} canWrite={canWrite} onGone={() => setSelectedId(null)} /> : <p className="rounded-[28px] bg-surface p-4 text-sm text-fg-secondary max-md:hidden">{t("pick")}</p>}
      </div>
      {creating ? <CreateDialog onClose={() => setCreating(false)} onCreated={(doc) => setSelectedId(doc.id)} /> : null}
    </>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (doc: ProjectDocument) => void }) {
  const t = useTranslations("ProjectWork.documents");
  const tCommon = useTranslations("Common");
  const message = useWorkError();
  const { project } = useProject();
  const docs = useProjectDocuments(project.id);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || docs.create.isPending) return;
    setError(null);
    docs.create.mutate({ title, body }, { onSuccess: (doc) => (toast({ title: t("created") }), onCreated(doc), onClose()), onError: (caught) => setError(message(caught)) });
  };
  return (
    <Dialog open onOpenChange={(open) => (open || docs.create.isPending ? undefined : onClose())}>
      <DialogContent title={t("newTitle")} size="md" data-scope="project">
        <form method="post" className="flex flex-col gap-3" onSubmit={submit} noValidate>
          <Input dir="auto" value={title} maxLength={300} autoFocus placeholder={t("titleField")} aria-label={t("titleField")} onChange={(event) => setTitle(event.target.value)} />
          <Textarea dir="auto" rows={8} value={body} aria-label={t("bodyField")} placeholder={t("bodyField")} onChange={(event) => setBody(event.target.value)} />
          {error ? <InlineAlert tone="danger" title={error} /> : null}
          <div className="sticky bottom-0 flex justify-end gap-2 bg-surface pt-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={docs.create.isPending}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={!title.trim() || docs.create.isPending}>
              {t("create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DocumentEditor({ doc, canWrite, onGone }: { doc: ProjectDocument; canWrite: boolean; onGone: () => void }) {
  const t = useTranslations("ProjectWork.documents");
  const message = useWorkError();
  const when = useRecoveryFormat();
  const { project } = useProject();
  const docs = useProjectDocuments(project.id);
  const [title, setTitle] = useState(doc.title);
  const [body, setBody] = useState(doc.body);
  const [error, setError] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>();
  const dirty = title !== doc.title || body !== doc.body;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || !title.trim() || docs.save.isPending) return;
    setError(null);
    docs.save.mutate({ documentId: doc.id, input: { title, body }, revision: doc.revision }, { onSuccess: () => toast({ title: t("saved") }), onError: (caught) => setError(message(caught)) });
  };
  const versions = useQuery({ queryKey: ["project-work", project.id, "doc-versions", doc.id, doc.revision], queryFn: () => docs.versions(doc.id), enabled: versionsOpen, retry: false });
  return (
    <form method="post" aria-label={doc.title} className="flex flex-col gap-3 rounded-[28px] bg-surface p-4" onSubmit={save} noValidate>
      <Input dir="auto" value={title} maxLength={300} disabled={!canWrite} aria-label={t("titleField")} onChange={(event) => setTitle(event.target.value)} />
      <Textarea dir="auto" rows={14} value={body} disabled={!canWrite} aria-label={t("bodyField")} onChange={(event) => setBody(event.target.value)} />
      {error ? <InlineAlert tone="danger" title={error} /> : null}
      <RecordFiles target={{ kind: "DOCUMENT", id: doc.id }} />
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 bg-surface pt-2">
        {canWrite ? (
          <Button type="submit" disabled={!dirty || !title.trim() || docs.save.isPending}>
            {t("save")}
          </Button>
        ) : null}
        <Button type="button" variant="secondary" onClick={() => setVersionsOpen(true)}>
          {t("versions")}
        </Button>
        {canWrite ? (
          <Button type="button" variant="ghost" className="gap-2 text-danger-text" onClick={() => (setDeleteError(undefined), setConfirm(true))}>
            <Icon icon={Trash2} size={14} />
            {t("delete")}
          </Button>
        ) : null}
      </div>
      {versionsOpen ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setVersionsOpen(false))}>
          <DialogContent title={t("versionsTitle")} size="md" data-scope="project">
            {versions.isPending ? <p className="text-sm text-fg-muted">{t("loading")}</p> : null}
            {versions.isError ? <InlineAlert tone="warning" title={message(versions.error)} /> : null}
            <ol className="flex flex-col gap-3">
              {versions.data?.map((version) => (
                <li key={version.version} className="flex flex-col gap-1 rounded-row bg-subtle p-3">
                  <span className="text-xs font-semibold text-fg-secondary">
                    {t("version", { n: version.version })} · <bdi>{version.actor?.name ?? t("someone")}</bdi> · {when.dateTime(version.at)}
                  </span>
                  <bdi className="text-sm font-semibold text-fg">{version.title}</bdi>
                  <p dir="auto" className="line-clamp-4 whitespace-pre-wrap text-sm text-fg-secondary">
                    {version.body}
                  </p>
                </li>
              ))}
            </ol>
          </DialogContent>
        </Dialog>
      ) : null}
      {confirm ? (
        <ConfirmDialog
          open
          tone="destructive"
          title={t("deleteTitle", { name: doc.title })}
          description={t("deleteBody")}
          error={deleteError}
          onOpenChange={(open) => (open ? undefined : setConfirm(false))}
          onConfirm={async () => {
            setDeleteError(undefined);
            try {
              await docs.retire.mutateAsync({ documentId: doc.id, revision: doc.revision });
              toast({ title: t("deleted") });
              onGone();
            } catch (caught) {
              setDeleteError(message(caught));
              throw caught;
            }
          }}
        />
      ) : null}
    </form>
  );
}
