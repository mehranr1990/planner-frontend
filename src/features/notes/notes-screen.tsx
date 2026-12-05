"use client";

import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ResponseData } from "@/api/client";
import { useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectItem } from "@/components/ui/select";
import { EmptyState, LoadingState, UnavailableState } from "@/components/feedback/state-views";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { RuntimeError, RuntimeField, SafeMarkdown, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { usePreferences } from "@/features/preferences/use-preferences";
import { formatNumber } from "@/lib/locale/digits";
import { ReportAction } from "@/features/support/moderation-reports";

type Note = ResponseData<"/api/v1/notes/{id}", "get">;
type Folder = ResponseData<"/api/v1/notes/folders/{id}", "get">;
const ROOT = ["personal-notes"] as const;

export function NotesScreen({ noteId }: { noteId?: string }) {
  const t = useTranslations("Personal.runtime");
  const { personalGap: api } = useRepositories();
  const client = useQueryClient();
  const key = useCommandKey();
  const [folder, setFolder] = useState("all");
  const [state, setState] = useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("recent");
  const [cards, setCards] = useState(true);
  const [newTitle, setNewTitle] = useState("");
  const folders = useInfiniteQuery({ queryKey: [...ROOT, "folders"], enabled: !!api, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.folders.getAll({ query: { limit: "100", cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const notes = useInfiniteQuery({ queryKey: [...ROOT, "list", folder, state], enabled: !!api && !noteId, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.notes.getAll({ query: { limit: "100", state, ...(folder !== "all" && folder !== "unfiled" ? { folderId: folder } : {}), cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const create = useMutation({ mutationFn: () => { const body = { title: newTitle.trim(), content: { format: "MARKDOWN" as const, version: 1 as const, content: "" }, folderId: folder !== "all" && folder !== "unfiled" ? folder : null }; return api!.notes.create({ header: { "Idempotency-Key": key(body) }, body }); }, onSuccess: async () => { key.reset(); setNewTitle(""); await client.invalidateQueries({ queryKey: ROOT }); } });
  if (!api) return <UnavailableState title={t("notes")} description={t("liveRequired")} />;
  const allFolders = folders.data?.pages.flatMap(p => p.items) ?? [];
  const activeFolders = allFolders.filter(f => f.state === "ACTIVE");
  const items = (notes.data?.pages.flatMap(p => p.items) ?? []).filter(n => (folder !== "unfiled" || !n.folderId) && `${n.title}\n${n.content.content}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())).sort((a, b) => sort === "title" ? a.title.localeCompare(b.title) : b.recordedAt.localeCompare(a.recordedAt));
  return <div data-screen="notes" className="flex min-w-0 flex-col gap-4">
    <header className="flex flex-wrap items-center justify-between gap-3"><h1 className="type-h1">{t("notes")}</h1>{noteId ? <Button asChild variant="secondary"><Link href="/personal/notes">{t("back")}</Link></Button> : null}</header>
    {noteId ? <NoteReader id={noteId} folders={activeFolders} /> : <>
      <ProductCard className="gap-3">
        <form method="post" onSubmit={e => { e.preventDefault(); if (!create.isPending && newTitle.trim()) create.mutate(); }} className="flex flex-wrap gap-2">
          <Input aria-label={t("noteTitle")} value={newTitle} onChange={e => setNewTitle(e.target.value)} maxLength={300} required className="min-w-0 flex-1" />
          <Button type="submit" disabled={create.isPending || !newTitle.trim()}>{t("newNote")}</Button>
        </form>
        {create.error ? <RuntimeError error={create.error} /> : null}
        <div className="flex flex-wrap gap-2">
          <Input aria-label={t("search")} value={search} onChange={e => setSearch(e.target.value)} className="min-w-0 flex-1" />
          <Select aria-label={t("folder")} value={folder} onValueChange={setFolder}><SelectItem value="all">{t("allNotes")}</SelectItem><SelectItem value="unfiled">{t("unfiled")}</SelectItem>{activeFolders.map(f => <SelectItem key={f.id} value={f.id}>{folderLabel(f, allFolders)}</SelectItem>)}</Select>
          <Select aria-label={t("state")} value={state} onValueChange={v => setState(v as typeof state)}><SelectItem value="ACTIVE">{t("active")}</SelectItem><SelectItem value="ARCHIVED">{t("archived")}</SelectItem></Select>
          <Select aria-label={t("sort")} value={sort} onValueChange={setSort}><SelectItem value="recent">{t("recent")}</SelectItem><SelectItem value="title">{t("title")}</SelectItem></Select>
          <Button variant="secondary" aria-pressed={cards} onClick={() => setCards(v => !v)}>{cards ? t("cards") : t("list")}</Button>
        </div>
      </ProductCard>
      {notes.isPending ? <LoadingState /> : notes.error ? <RuntimeError error={notes.error} retry={() => void notes.refetch()} /> : items.length ? <ul className={cards ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "flex flex-col gap-2"}>{items.map(n => <li key={n.id}><ProductCard className="gap-2"><Link className="font-bold text-fg underline-offset-4 hover:underline" href={`/personal/notes/${encodeURIComponent(n.id)}`}><bdi dir="auto">{n.title}</bdi></Link><p dir="auto" className="line-clamp-3 break-words text-sm text-fg-secondary">{n.content.content}</p></ProductCard></li>)}</ul> : <EmptyState title={t("noNotes")} description={null} />}
      {notes.hasNextPage ? <Button variant="secondary" disabled={notes.isFetchingNextPage} onClick={() => void notes.fetchNextPage()}>{t("more")}</Button> : null}
      {notes.hasNextPage ? <p className="text-sm text-fg-muted">{t("loadedSearch")}</p> : null}
    </>}
    <ProductCard className={noteId ? "hidden gap-3 lg:flex" : "gap-3"}><h2 className="type-h3">{t("folders")}</h2>
      {folders.error ? <RuntimeError error={folders.error} retry={() => void folders.refetch()} /> : null}
      {folders.isPending ? <LoadingState /> : <FolderEditor folders={allFolders} />}
      {folders.hasNextPage ? <Button variant="secondary" disabled={folders.isFetchingNextPage} onClick={() => void folders.fetchNextPage()}>{t("more")}</Button> : null}
    </ProductCard>
  </div>;
}

function folderLabel(folder: Folder, folders: Folder[]) {
  const names = [folder.title];
  const seen = new Set([folder.id]);
  let parent = folder.parentId;
  while (parent && !seen.has(parent)) { seen.add(parent); const p = folders.find(f => f.id === parent); if (!p) break; names.unshift(p.title); parent = p.parentId; }
  return names.join(" / ");
}

function FolderEditor({ folders }: { folders: Folder[] }) {
  const t = useTranslations("Personal.runtime");
  const { personalGap: api } = useRepositories();
  const client = useQueryClient();
  const key = useCommandKey();
  const [selected, setSelected] = useState("new");
  const [title, setTitle] = useState("");
  const [parent, setParent] = useState("root");
  const current = folders.find(f => f.id === selected);
  const save = useMutation({ mutationFn: async (archive: boolean) => {
    if (current) { const fresh = await api!.folders.getById({ path: { id: current.id } }); if (fresh.revision !== current.revision) throw Object.assign(new Error("conflict"), { status: 409 }); return archive ? api!.folders.removeById({ path: { id: current.id }, header: { "If-Match": `"${current.revision}"` }, body: {} }) : api!.folders.updateById({ path: { id: current.id }, header: { "If-Match": `"${current.revision}"` }, body: { title: title.trim(), parentId: parent === "root" ? null : parent } }); }
    const body = { title: title.trim(), parentId: parent === "root" ? null : parent };
    return api!.folders.create({ header: { "Idempotency-Key": key(body) }, body });
  }, onSuccess: async () => { await client.invalidateQueries({ queryKey: ROOT }); setTitle(""); setSelected("new"); }, retry: false });
  return <form method="post" className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); if (!save.isPending && title.trim()) save.mutate(false); }}>
    <Select aria-label={t("folder")} value={selected} onValueChange={id => { setSelected(id); const f = folders.find(f => f.id === id); setTitle(f?.title ?? ""); setParent(f?.parentId ?? "root"); save.reset(); }}><SelectItem value="new">{t("newFolder")}</SelectItem>{folders.filter(f => f.state === "ACTIVE").map(f => <SelectItem key={f.id} value={f.id}>{folderLabel(f, folders)}</SelectItem>)}</Select>
    <RuntimeField label={t("title")}><Input value={title} onChange={e => setTitle(e.target.value)} required maxLength={300} /></RuntimeField>
    <Select aria-label={t("parentFolder")} value={parent} onValueChange={setParent}><SelectItem value="root">{t("rootFolder")}</SelectItem>{folders.filter(f => f.state === "ACTIVE" && f.id !== selected).map(f => <SelectItem key={f.id} value={f.id}>{folderLabel(f, folders)}</SelectItem>)}</Select>
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={save.isPending || !title.trim()}>{t("save")}</Button>{current ? <Button variant="secondary" disabled={save.isPending} onClick={() => { if (window.confirm(t("archiveFolderHelp"))) save.mutate(true); }}>{t("archiveFolder")}</Button> : null}</div>
    {save.error ? <RuntimeError error={save.error} retry={() => void client.invalidateQueries({ queryKey: ROOT })} /> : null}
  </form>;
}

function NoteReader({ id, folders }: { id: string; folders: Folder[] }) {
  const { personalGap: api } = useRepositories();
  const query = useQuery({ queryKey: [...ROOT, "detail", id], queryFn: ({ signal }) => api!.notes.getById({ path: { id }, signal }), retry: false });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <RuntimeError error={query.error} retry={() => void query.refetch()} />;
  return <NoteEditor key={id} note={query.data!} folders={folders} />;
}

function NoteEditor({ note, folders }: { note: Note; folders: Folder[] }) {
  const t = useTranslations("Personal.runtime");
  const { digits } = usePreferences();
  const { personalGap: api } = useRepositories();
  const client = useQueryClient();
  const [draft, setDraft] = useState({ title: note.title, content: note.content.content, folderId: note.folderId ?? null });
  const [server, setServer] = useState(note);
  const [preview, setPreview] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [autoBlocked, setAutoBlocked] = useState(false);
  const [compared, setCompared] = useState(false);
  const [saved, setSaved] = useState(JSON.stringify(draft));
  const dirty = saved !== JSON.stringify({ ...draft, title:draft.title.trim() });
  const save = useMutation({ mutationFn: (state?: "ARCHIVED") => state ? api!.notes.removeById({path:{id:note.id},header:{"If-Match":`"${server.revision}"`},body:{}}) : api!.notes.updateById({ path: { id: note.id }, header: { "If-Match": `"${server.revision}"` }, body: { ...draft, title: draft.title.trim(), content: { format: "MARKDOWN", version: 1, content: draft.content } } }), onSuccess: async (next) => { setServer(next); setSaved(JSON.stringify({ title: next.title, content: next.content.content, folderId: next.folderId ?? null })); await Promise.all([client.invalidateQueries({ queryKey: ROOT }), client.invalidateQueries({ queryKey: ["personal-content-search"] })]); }, retry: false });
  const mutate = save.mutate;
  useEffect(() => {
    if (!dirty || autoBlocked || save.isPending || save.error || !draft.title.trim() || server.state !== "ACTIVE") return;
    const timer = setTimeout(() => mutate(undefined), 900);
    return () => clearTimeout(timer);
  }, [dirty, draft, autoBlocked, mutate, save.isPending, save.error, server.state]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    const guardLink = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download") || link.href === window.location.href || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!window.confirm(t("leaveUnsavedNote"))) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guardLink, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", guardLink, true); };
  }, [dirty, t]);
  const history = useInfiniteQuery({ queryKey: [...ROOT, "history", note.id], enabled: historyOpen, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.notes.getByIdHistory({ path: { id: note.id }, query: { limit: "25", cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  return <ProductCard className="min-h-[calc(100dvh-10rem)] gap-4 lg:min-h-[65dvh]">
    <ReportAction kind="NOTE" id={note.id} />
    <p role="status" className="text-sm text-fg-muted">{save.isPending ? t("saving") : save.error ? t("saveFailed") : dirty ? t("unsaved") : t("saved")}</p>
    <RuntimeField label={t("noteTitle")}><Input value={draft.title} maxLength={300} readOnly={server.state !== "ACTIVE"} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} /></RuntimeField>
    <Select aria-label={t("folder")} value={draft.folderId ?? "unfiled"} disabled={server.state !== "ACTIVE"} onValueChange={v => setDraft(d => ({ ...d, folderId: v === "unfiled" ? null : v }))}><SelectItem value="unfiled">{t("unfiled")}</SelectItem>{folders.map(f => <SelectItem key={f.id} value={f.id}>{folderLabel(f, folders)}</SelectItem>)}</Select>
    <Button variant="secondary" aria-pressed={preview} onClick={() => setPreview(v => !v)}>{t("preview")}</Button>
    {preview ? <SafeMarkdown text={draft.content} /> : <Textarea aria-label={t("content")} dir="auto" value={draft.content} maxLength={50000} rows={16} readOnly={server.state !== "ACTIVE"} onChange={e => setDraft(d => ({ ...d, content: e.target.value }))} className="min-h-[45dvh]" />}
    {save.error ? <><RuntimeError error={save.error} /><Button variant="secondary" disabled={save.isPending} onClick={async () => { try { const fresh = await api!.notes.getById({ path: { id: note.id } }); setAutoBlocked(true); setCompared(true); setServer(fresh); save.reset(); } catch { /* The original error and draft stay visible. */ } }}>{t("refreshRevision")}</Button></> : null}
    {compared ? <section aria-label={t("currentVersion")}><SafeMarkdown text={server.content.content} /></section> : null}
    <div className="flex flex-wrap gap-2"><Button disabled={save.isPending || !draft.title.trim() || server.state !== "ACTIVE"} onClick={() => save.mutate(undefined)}>{t("save")}</Button><Button variant="secondary" disabled={save.isPending || dirty || server.state !== "ACTIVE"} onClick={() => { if (window.confirm(t("archiveNoteHelp"))) save.mutate("ARCHIVED"); }}>{t("archive")}</Button><Button variant="secondary" aria-expanded={historyOpen} onClick={() => setHistoryOpen(v => !v)}>{t("history")}</Button></div>
    {historyOpen ? <section aria-label={t("history")} className="flex flex-col gap-3">{history.isPending ? <LoadingState /> : history.error ? <RuntimeError error={history.error} retry={() => void history.refetch()} /> : history.data?.pages.flatMap(p => p.items).map(n => <details key={n.revisionId} className="rounded-xl bg-raised p-3"><summary>{t("revision", { number: formatNumber(n.revision, digits) })} · <bdi dir="auto">{n.title}</bdi></summary><SafeMarkdown text={n.content.content} /></details>)}{history.hasNextPage ? <Button disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t("more")}</Button> : null}</section> : null}
  </ProductCard>;
}
