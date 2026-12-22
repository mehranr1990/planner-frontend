"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  useCreateKnowledgeDocument,
  useCreateKnowledgeFolder,
  usePublishKnowledgePage,
  useUpdateKnowledgeDocument,
  useUpdateKnowledgeFolder,
} from "@/data/company-knowledge-queries";
import {
  KNOWLEDGE_DESCRIPTION_MAX,
  KNOWLEDGE_PAGE_MAX,
  KNOWLEDGE_TITLE_MAX,
  type KnowledgeDocumentRow,
  type KnowledgeFolderRow,
  type KnowledgePageState,
} from "@/data/company-knowledge-repo";
import { useCompany } from "../company-gate";
import { ErrorNote, useActionId } from "./knowledge-ui";

const TOP = "__top";

function Actions({ onClose, pending, submit }: { onClose: () => void; pending: boolean; submit: string }) {
  const t = useTranslations("CompanyKnowledgeFlow");
  return (
    <DialogFooter className="sheet-actions">
      <Button type="button" variant="secondary" onClick={onClose}>
        {t("cancel")}
      </Button>
      <Button type="submit" disabled={pending}>
        {submit}
      </Button>
    </DialogFooter>
  );
}

/** Folder paths, so two folders with the same title can be told apart in a picker. */
export function folderLabel(folders: readonly KnowledgeFolderRow[], folder: KnowledgeFolderRow): string {
  const names = [folder.title];
  let parent = folders.find((row) => row.id === folder.parentId);
  for (let depth = 0; parent && depth < 9; depth += 1) {
    names.unshift(parent.title);
    const up: string | null = parent.parentId;
    parent = folders.find((row) => row.id === up);
  }
  return names.join(" / ");
}

/* ── New folder (title + parent) / rename ── */

export function FolderDialog({
  departmentId,
  folders,
  folder,
  parentId,
  onClose,
}: {
  departmentId: string | null;
  folders: KnowledgeFolderRow[];
  /** Set = rename this folder; absent = create. */
  folder?: KnowledgeFolderRow;
  parentId?: string | null;
  onClose: () => void;
}) {
  const t = useTranslations("CompanyKnowledgeFlow.folder");
  const { company } = useCompany();
  const create = useCreateKnowledgeFolder(company.id);
  const update = useUpdateKnowledgeFolder(company.id);
  const actionId = useActionId();
  const [title, setTitle] = useState(folder?.title ?? "");
  const [parent, setParent] = useState(parentId ?? TOP);
  const [touched, setTouched] = useState(false);
  const pending = create.isPending || update.isPending;
  const open = folders.filter((row) => !row.archived);
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent title={folder ? t("renameTitle") : t("newTitle")} description={folder ? undefined : t("newBody")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            const name = title.trim();
            if (!name) return;
            if (folder) {
              update.mutate(
                { departmentId, folder, change: { title: name } },
                {
                  onSuccess: () => {
                    toast({ title: t("renamed") });
                    onClose();
                  },
                },
              );
              return;
            }
            const parentValue = parent === TOP ? null : parent;
            create.mutate(
              { departmentId, input: { actionId: actionId(JSON.stringify([parentValue, name])), parentId: parentValue, title: name } },
              {
                onSuccess: () => {
                  toast({ title: t("created") });
                  onClose();
                },
              },
            );
          }}
        >
          {folder ? null : (
            <Field>
              <FieldLabel>{t("parent")}</FieldLabel>
              <Select value={parent} onValueChange={setParent}>
                <SelectItem value={TOP}>{t("topLevel")}</SelectItem>
                {open.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {folderLabel(folders, row)}
                  </SelectItem>
                ))}
              </Select>
              <p className="text-xs text-fg-secondary">{t("parentHint")}</p>
            </Field>
          )}
          <Field invalid={touched && !title.trim()}>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" autoFocus maxLength={KNOWLEDGE_TITLE_MAX} value={title} onChange={(event) => setTitle(event.target.value)} />
            {touched && !title.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
          </Field>
          <ErrorNote error={create.error ?? update.error} />
          <Actions onClose={onClose} pending={pending} submit={folder ? t("save") : t("create")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── New page: title + Markdown + explicit publish choice ── */

export function CreateDocumentDialog({
  departmentId,
  folders,
  folderId,
  onClose,
  onCreated,
}: {
  departmentId: string | null;
  folders: KnowledgeFolderRow[];
  folderId: string | null;
  onClose: () => void;
  onCreated: (documentId: string) => void;
}) {
  const t = useTranslations("CompanyKnowledgeFlow.create");
  const { company } = useCompany();
  const create = useCreateKnowledgeDocument(company.id);
  const actionId = useActionId();
  const choices = folders.filter((row) => !row.archived);
  const [folder, setFolder] = useState(folderId && choices.some((row) => row.id === folderId) ? folderId : (choices[0]?.id ?? ""));
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [publish, setPublish] = useState(false);
  const [ack, setAck] = useState(false);
  const [touched, setTouched] = useState(false);
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!title.trim() || !folder) return;
            create.mutate(
              {
                departmentId,
                input: {
                  actionId: actionId(JSON.stringify([folder, title.trim(), description.trim()])),
                  folderId: folder,
                  title,
                  description: description.trim() || null,
                  body,
                  publish: publish && body.trim() ? { ackRequired: ack } : null,
                },
              },
              {
                onSuccess: (result) => {
                  toast({ title: t(result.page === "published" ? "createdPublished" : result.page === "draft" ? "createdDraft" : "created") });
                  onCreated(result.documentId);
                  onClose();
                },
              },
            );
          }}
        >
          <Field>
            <FieldLabel>{t("folder")}</FieldLabel>
            <Select value={folder} onValueChange={setFolder}>
              {choices.map((row) => (
                <SelectItem key={row.id} value={row.id}>
                  {folderLabel(folders, row)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <Field invalid={touched && !title.trim()}>
            <FieldLabel>{t("pageTitle")}</FieldLabel>
            <Input dir="auto" autoFocus maxLength={KNOWLEDGE_TITLE_MAX} value={title} onChange={(event) => setTitle(event.target.value)} />
            {touched && !title.trim() ? <FieldError>{t("titleRequired")}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel>{t("descriptionLabel")}</FieldLabel>
            <Input dir="auto" maxLength={KNOWLEDGE_DESCRIPTION_MAX} value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel>{t("body")}</FieldLabel>
            <Textarea dir="auto" rows={8} maxLength={KNOWLEDGE_PAGE_MAX} value={body} onChange={(event) => setBody(event.target.value)} />
            <p className="text-xs text-fg-secondary">{t("bodyHint")}</p>
          </Field>
          <Switch label={t("publishNow")} description={t("publishNowHint")} checked={publish} onCheckedChange={setPublish} disabled={!body.trim()} />
          {publish && body.trim() ? <Switch label={t("requireAck")} description={t("requireAckHint")} checked={ack} onCheckedChange={setAck} /> : null}
          <ErrorNote error={create.error} />
          <Actions onClose={onClose} pending={create.isPending} submit={create.isError ? t("retry") : t("submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── Rename / description of a document ── */

export function EditDocumentDialog({ departmentId, document, onClose }: { departmentId: string | null; document: KnowledgeDocumentRow; onClose: () => void }) {
  const t = useTranslations("CompanyKnowledgeFlow.edit");
  const { company } = useCompany();
  const update = useUpdateKnowledgeDocument(company.id);
  const [title, setTitle] = useState(document.title);
  const [description, setDescription] = useState(document.description ?? "");
  const [touched, setTouched] = useState(false);
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent title={t("title")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!title.trim()) return;
            update.mutate(
              { departmentId, documentId: document.id, change: { title, description: description.trim() || null } },
              {
                onSuccess: () => {
                  toast({ title: t("saved") });
                  onClose();
                },
              },
            );
          }}
        >
          <Field invalid={touched && !title.trim()}>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" autoFocus maxLength={KNOWLEDGE_TITLE_MAX} value={title} onChange={(event) => setTitle(event.target.value)} />
            {touched && !title.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel>{t("descriptionLabel")}</FieldLabel>
            <Textarea dir="auto" rows={3} maxLength={KNOWLEDGE_DESCRIPTION_MAX} value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <ErrorNote error={update.error} />
          <Actions onClose={onClose} pending={update.isPending} submit={t("save")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── Publish one saved version with an explicit acknowledgement choice ── */

export function PublishPageDialog({ departmentId, page, number, onClose }: { departmentId: string | null; page: KnowledgePageState; number: number; onClose: () => void }) {
  const t = useTranslations("CompanyKnowledgeFlow.publish");
  const { company } = useCompany();
  const publish = usePublishKnowledgePage(company.id);
  const [ack, setAck] = useState(page.ackRequired);
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent title={t("title", { v: number })} description={t("body")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            publish.mutate(
              { departmentId, documentId: page.documentId, number, ackRequired: ack },
              {
                onSuccess: () => {
                  toast({ title: t("done", { v: number }) });
                  onClose();
                },
              },
            );
          }}
        >
          <Switch label={t("requireAck")} description={t("requireAckHint")} checked={ack} onCheckedChange={setAck} />
          <ErrorNote error={publish.error} />
          <Actions onClose={onClose} pending={publish.isPending} submit={t("submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
