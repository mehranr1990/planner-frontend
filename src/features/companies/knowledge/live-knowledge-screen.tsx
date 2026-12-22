"use client";

import { Archive, FileText, FolderPlus, Pencil, Plus, Undo2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchField } from "@/components/ui/search-field";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useKnowledgeContexts, useKnowledgeDocuments, useKnowledgeFolders, useUpdateKnowledgeFolder } from "@/data/company-knowledge-queries";
import type { KnowledgeContext, KnowledgeDocumentRow, KnowledgeFolderRow } from "@/data/company-knowledge-repo";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { companyHref } from "@/features/navigation/contexts";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { CompanyPageHeader } from "../company-page-header";
import { DocumentPane } from "./knowledge-document";
import { CreateDocumentDialog, FolderDialog } from "./knowledge-dialogs";
import { ErrorNote, Pill, useErrorText } from "./knowledge-ui";

/*
 * P06-C · CO-6 Knowledge (live). Knowledge exists per context (the company root and each department the caller can
 * open); the context is the `?dept=` search param ("root" or a department id). One folder list and one document list
 * per context are read; the opened document reads its own page, files and acknowledgements. There is no Move: a
 * folder has a title and an archived flag, a document a title, a description and an archived flag. Who may manage and
 * who may read a draft is the server's call; the screen only hides controls the caller's role cannot use.
 */

const ROOT = "root";
const withDept = (href: string, departmentId: string | null) => (departmentId ? `${href}?dept=${encodeURIComponent(departmentId)}` : `${href}?dept=${ROOT}`);

export function LiveKnowledgeScreen() {
  const t = useTranslations("CompanyKnowledgeFlow");
  const tk = useTranslations("Company.knowledge");
  const { company, departmentId } = useCompany();
  const writable = useCompanyWritable();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const documentId = /\/knowledge\/([^/?#]+)/.exec(pathname)?.[1];
  const contexts = useKnowledgeContexts(company.id);
  const param = params.get("dept");
  const wanted = param === ROOT ? null : (param ?? departmentId ?? null);
  const context = contexts.data?.find((entry) => entry.departmentId === wanted) ?? contexts.data?.find((entry) => entry.departmentId === null) ?? contexts.data?.[0];
  const dept = context?.departmentId ?? null;
  const ready = Boolean(context);
  const folders = useKnowledgeFolders(company.id, dept, ready);
  const documents = useKnowledgeDocuments(company.id, dept, "", ready);
  const [query, setQuery] = useState("");
  const hits = useKnowledgeDocuments(company.id, dept, query, ready && query.trim().length > 0);
  const [showArchived, setShowArchived] = useState(false);
  const [folderDialog, setFolderDialog] = useState<{ folder?: KnowledgeFolderRow; parentId?: string | null } | null>(null);
  const [creating, setCreating] = useState(false);
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const manager = Boolean(context?.manages) && writable;
  const base = companyHref(company.id, "knowledge");

  const header = (
    <CompanyPageHeader
      module="knowledge"
      title={tk("title")}
      actions={
        <>
          {contexts.data && contexts.data.length > 1 && context ? (
            <Select
              aria-label={t("context")}
              value={context.departmentId ?? ROOT}
              onValueChange={(value) => router.replace(`${base}?dept=${encodeURIComponent(value)}`)}
            >
              {contexts.data.map((entry) => (
                <SelectItem key={entry.departmentId ?? ROOT} value={entry.departmentId ?? ROOT}>
                  {entry.name}
                </SelectItem>
              ))}
            </Select>
          ) : null}
          <SearchField value={query} onValueChange={setQuery} aria-label={tk("search")} placeholder={tk("search")} className="w-full sm:w-72" />
          {manager ? (
            <>
              <Button variant="secondary" className="gap-2" onClick={() => setFolderDialog({ parentId: null })}>
                <Icon icon={FolderPlus} size={16} />
                {t("folder.new")}
              </Button>
              <Button className="gap-2" disabled={!folders.data?.some((row) => !row.archived)} onClick={() => setCreating(true)}>
                <Icon icon={Plus} size={16} />
                {tk("newPage")}
              </Button>
            </>
          ) : null}
        </>
      }
    />
  );

  if (contexts.isError || folders.isError || documents.isError) {
    return (
      <>
        {header}
        <ErrorState
          onRetry={() => {
            void contexts.refetch();
            void folders.refetch();
            void documents.refetch();
          }}
        />
      </>
    );
  }
  if (!contexts.data || !context || !folders.data || !documents.data) {
    return (
      <>
        {header}
        <AccessLoading />
      </>
    );
  }
  const visibleFolders = folders.data;
  if (visibleFolders.length === 0) {
    return (
      <>
        {header}
        <EmptyState
          icon={FileText}
          title={manager ? t("empty.managerTitle") : t("empty.title")}
          description={manager ? t("empty.managerBody") : t("empty.body")}
          primaryAction={
            manager ? (
              <Button className="gap-2" onClick={() => setFolderDialog({ parentId: null })}>
                <Icon icon={FolderPlus} size={16} />
                {t("folder.firstFolder")}
              </Button>
            ) : undefined
          }
        />
        {folderDialog ? <FolderDialog departmentId={dept} folders={visibleFolders} parentId={folderDialog.parentId} onClose={() => setFolderDialog(null)} /> : null}
      </>
    );
  }
  const archivedCount = visibleFolders.filter((row) => row.archived).length + documents.data.filter((row) => row.archived).length;

  return (
    <>
      {header}
      {manager && archivedCount > 0 ? <Switch label={t("showArchived", { n: archivedCount })} checked={showArchived} onCheckedChange={setShowArchived} wrapperClassName="w-fit" /> : null}
      {query.trim() ? <SearchResults query={query} rows={hits.data} failed={hits.isError} folders={visibleFolders} context={context} base={base} onPick={() => setQuery("")} /> : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_minmax(0,18rem)]">
        <FolderTree
          context={context}
          folders={visibleFolders}
          documents={documents.data}
          showArchived={showArchived}
          manager={manager}
          selectedId={documentId}
          open={openFolder}
          onOpen={setOpenFolder}
          base={base}
          onDialog={setFolderDialog}
        />
        {documentId ? (
          <DocumentPane key={`${dept ?? ROOT}-${documentId}`} context={context} folders={visibleFolders} documents={documents.data} documentId={documentId} />
        ) : (
          <EmptyState icon={FileText} title={t("noPage")} description={t("noPageBody")} />
        )}
      </div>
      {folderDialog ? <FolderDialog departmentId={dept} folders={visibleFolders} folder={folderDialog.folder} parentId={folderDialog.parentId} onClose={() => setFolderDialog(null)} /> : null}
      {creating ? (
        <CreateDocumentDialog
          departmentId={dept}
          folders={visibleFolders}
          folderId={openFolder}
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(withDept(`${base}/${id}`, dept))}
        />
      ) : null}
    </>
  );
}

function SearchResults({
  query,
  rows,
  failed,
  folders,
  context,
  base,
  onPick,
}: {
  query: string;
  rows: KnowledgeDocumentRow[] | undefined;
  failed: boolean;
  folders: KnowledgeFolderRow[];
  context: KnowledgeContext;
  base: string;
  onPick: () => void;
}) {
  const t = useTranslations("CompanyKnowledgeFlow.search");
  return (
    <ProductCard as="section" aria-label={t("results")} padding="compact" className="gap-1" data-query={query}>
      {failed ? (
        <p className="px-2 py-3 text-sm text-danger-text">{t("failed")}</p>
      ) : !rows ? (
        <AccessLoading />
      ) : rows.length === 0 ? (
        <p className="px-2 py-3 text-sm text-fg-muted">{t("none")}</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((hit) => (
            <li key={hit.id}>
              <Link href={withDept(`${base}/${hit.id}`, context.departmentId)} onClick={onPick} className="flex items-start gap-3 rounded-row px-3 py-2 hover:bg-subtle">
                <Icon icon={FileText} size={15} className="mt-0.5 shrink-0 text-fg-secondary" />
                <span className="flex min-w-0 flex-col">
                  <bdi className="truncate text-sm font-bold text-fg">{hit.title}</bdi>
                  <span className="truncate text-xs text-fg-secondary">
                    <bdi>{folders.find((row) => row.id === hit.folderId)?.title ?? ""}</bdi>
                    {hit.description ? (
                      <>
                        {" · "}
                        <bdi>{hit.description}</bdi>
                      </>
                    ) : null}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="px-2 pb-1 text-xs text-fg-muted">{t("note")}</p>
    </ProductCard>
  );
}

function FolderTree({
  context,
  folders,
  documents,
  showArchived,
  manager,
  selectedId,
  open,
  onOpen,
  base,
  onDialog,
}: {
  context: KnowledgeContext;
  folders: KnowledgeFolderRow[];
  documents: KnowledgeDocumentRow[];
  showArchived: boolean;
  manager: boolean;
  selectedId: string | undefined;
  open: string | null;
  onOpen: (id: string | null) => void;
  base: string;
  onDialog: (value: { folder?: KnowledgeFolderRow; parentId?: string | null }) => void;
}) {
  const t = useTranslations("CompanyKnowledgeFlow.folder");
  const { company } = useCompany();
  const update = useUpdateKnowledgeFolder(company.id);
  const errorText = useErrorText();
  const ids = new Set(folders.map((row) => row.id));
  const selectedFolder = documents.find((row) => row.id === selectedId)?.folderId;
  const openId = open ?? selectedFolder ?? folders.find((row) => row.parentId === null || !ids.has(row.parentId))?.id ?? null;
  const shown = (row: KnowledgeFolderRow) => showArchived || !row.archived;
  const roots = folders.filter((row) => (row.parentId === null || !ids.has(row.parentId)) && shown(row));

  const render = (folder: KnowledgeFolderRow, depth: number) => {
    const children = folders.filter((row) => row.parentId === folder.id && shown(row));
    const docs = documents.filter((row) => row.folderId === folder.id && (showArchived || !row.archived));
    const isOpen = openId === folder.id;
    return (
      <li key={folder.id}>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => onOpen(isOpen ? "" : folder.id)}
          className={cn("flex min-h-10 w-full items-center gap-2 rounded-row px-2 text-start text-sm transition-colors hover:bg-subtle", isOpen && "bg-subtle")}
          style={{ paddingInlineStart: `${0.5 + depth}rem` }}
        >
          <Icon icon={FileText} size={15} className="shrink-0 text-scope-deep" />
          <bdi className="min-w-0 flex-1 truncate font-bold text-fg">{folder.title}</bdi>
          {folder.archived ? <Pill tone="neutral">{t("archived")}</Pill> : null}
          <span className="text-xs font-semibold tabular text-fg-muted">{docs.filter((row) => !row.archived).length}</span>
        </button>
        {isOpen ? (
          <>
            {manager ? (
              <div className="flex flex-wrap gap-1 py-0.5" style={{ paddingInlineStart: `${0.5 + depth}rem` }}>
                <Button variant="ghost" size="sm" className="gap-1.5" aria-label={t("renameLabel", { name: folder.title })} onClick={() => onDialog({ folder })}>
                  <Icon icon={Pencil} size={13} />
                  {t("rename")}
                </Button>
                {!folder.archived ? (
                  <Button variant="ghost" size="sm" className="gap-1.5" aria-label={t("addChildLabel", { name: folder.title })} onClick={() => onDialog({ parentId: folder.id })}>
                    <Icon icon={FolderPlus} size={13} />
                    {t("addChild")}
                  </Button>
                ) : null}
                {folder.archived ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="gap-1.5"
                    aria-label={t("restoreLabel", { name: folder.title })}
                    disabled={update.isPending}
                    onClick={() => update.mutate({ departmentId: context.departmentId, folder, change: { archived: false } }, { onSuccess: () => toast({ title: t("restored") }) })}
                  >
                    <Icon icon={Undo2} size={13} />
                    {t("restore")}
                  </Button>
                ) : (
                  <ConfirmDialog
                    title={t("archiveTitle", { name: folder.title })}
                    description={t("archiveBody")}
                    confirmLabel={t("archive")}
                    cancelLabel={t("cancel")}
                    tone="destructive"
                    icon={Archive}
                    error={errorText(update.error)}
                    onConfirm={() => update.mutateAsync({ departmentId: context.departmentId, folder, change: { archived: true } }).then(() => toast({ title: t("archivedToast") }))}
                    trigger={
                      <Button variant="ghost" size="sm" className="gap-1.5" aria-label={t("archiveLabel", { name: folder.title })} disabled={update.isPending}>
                        <Icon icon={Archive} size={13} />
                        {t("archive")}
                      </Button>
                    }
                  />
                )}
              </div>
            ) : null}
            <ul className="flex flex-col gap-0.5 py-0.5">
              {docs.map((doc) => (
                <li key={doc.id}>
                  <Link
                    href={withDept(`${base}/${doc.id}`, context.departmentId)}
                    aria-current={doc.id === selectedId ? "page" : undefined}
                    className="flex min-h-10 items-center gap-2 rounded-row px-2 text-sm text-fg hover:bg-subtle aria-[current]:bg-scope-soft aria-[current]:font-bold aria-[current]:text-scope-deep aria-[current]:inset-ring-[1.5px] aria-[current]:inset-ring-scope-deep"
                    style={{ paddingInlineStart: `${0.75 + depth}rem` }}
                  >
                    <Icon icon={FileText} size={14} className="shrink-0 text-fg-secondary" />
                    <bdi className="min-w-0 flex-1 truncate">{doc.title}</bdi>
                    {doc.archived ? <Pill tone="neutral">{t("archived")}</Pill> : null}
                  </Link>
                </li>
              ))}
              {docs.length === 0 && children.length === 0 ? <li className="px-3 py-1.5 text-xs text-fg-muted">{t("emptyFolder")}</li> : null}
            </ul>
          </>
        ) : null}
        {children.length > 0 ? <ul>{children.map((child) => render(child, depth + 1))}</ul> : null}
      </li>
    );
  };
  return (
    <ProductCard as="section" aria-label={t("tree")} padding="compact" className="self-start">
      <ErrorNote error={update.error && !update.isPending ? update.error : null} />
      <ul className="flex flex-col gap-0.5">{roots.length > 0 ? roots.map((row) => render(row, 0)) : <li className="px-3 py-2 text-xs text-fg-muted">{t("allArchived")}</li>}</ul>
    </ProductCard>
  );
}
