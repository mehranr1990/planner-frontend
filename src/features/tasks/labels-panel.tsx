"use client";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";

export function LabelsPanel() {
  const t = useTranslations("Personal.runtime");
  const { personalGap: api } = useRepositories();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("new");
  const [name, setName] = useState("");
  const ti = useTranslations("Personal.integration");
  const [color, setColor] = useState("");
  const [filter, setFilter] = useState<"true"|"false"|"all">("false");
  const labels = useInfiniteQuery({ queryKey: ["label-management", "list", filter], enabled: !!api && open, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.labels.getAll({ query: { cursor: pageParam, limit: "100", ...(filter==="all"?{}:{archived:filter}) }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const detail = useQuery({ queryKey: ["label-management", id], enabled: !!api && open && id !== "new", queryFn: ({ signal }) => api!.labels.getById({ path: { id }, signal }), retry: false });
  const save = useMutation({ mutationFn: (action: "save"|"archive"|"restore"|"remove") => id === "new" ? api!.labels.create({ body: { name: name.trim(), color:color||null } }) : action==="remove" ? api!.labels.removeById({ path: { id }, header: { "If-Match": `"${detail.data!.revision}"` }, body: {} }) : api!.labels.updateById({ path: { id }, header: { "If-Match": `"${detail.data!.revision}"` }, body: action==="save"?{ name: name.trim(),color:color||null }:{archived:action==="archive"} }), onSuccess: async () => { setId("new"); setName("");setColor(""); await Promise.all([client.invalidateQueries({ queryKey: ["label-management"] }), client.invalidateQueries({ queryKey: ["tasks"] }),client.invalidateQueries({queryKey:["task-children"]})]); }, retry: false });
  if (!api) return null;
  return <ProductCard className="mt-4 gap-3"><Button variant="secondary" aria-expanded={open} onClick={() => setOpen(v => !v)}>{t("manageLabels")}</Button>{open ? <>
    <p className="text-sm text-fg-muted">{t("labelImpact")}</p>
    <Select aria-label={ti("labelFilter")} value={filter} onValueChange={v=>{setFilter(v as typeof filter);setId("new");setName("");setColor("");save.reset();}}>{(["false","true","all"]as const).map(v=><SelectItem key={v} value={v}>{ti(v==="false"?"active":v==="true"?"archived":"all")}</SelectItem>)}</Select>
    {labels.isPending ? <LoadingState /> : labels.error ? <RuntimeError error={labels.error} retry={() => void labels.refetch()} /> : <Select aria-label={t("label")} value={id} onValueChange={value => { setId(value); const row=labels.data?.pages.flatMap(p => p.items).find(l => l.id === value);setName(row?.name ?? "");setColor(row?.color??""); save.reset(); }}><SelectItem value="new">{t("newLabel")}</SelectItem>{labels.data?.pages.flatMap(p => p.items).map(l => <SelectItem key={l.id} value={l.id}><span aria-hidden className="inline-block size-3 rounded-full border border-outline" style={{backgroundColor:l.color??undefined}}/> {l.name}{l.archivedAt?` \u00b7 ${ti("archived")}`:null}</SelectItem>)}</Select>}
    {detail.error ? <RuntimeError error={detail.error} retry={() => void detail.refetch()} /> : null}
    <form method="post" onSubmit={e => { e.preventDefault(); if (!save.isPending && name.trim() && (id === "new" || (detail.data&&!detail.error))) save.mutate("save"); }} className="flex flex-wrap gap-2"><Input aria-label={t("labelName")} value={name} onChange={e => setName(e.target.value)} required maxLength={100} className="min-w-0 flex-1" /><label className="flex items-center gap-2 text-sm">{ti("labelColor")}<input type="color" aria-label={ti("labelColor")} value={color||"#3366ff"} onChange={e=>setColor(e.target.value)} className="size-10 rounded-input"/></label><Button variant="ghost" onClick={()=>setColor("")}>{ti("clearColor")}</Button><Button type="submit" disabled={save.isPending || !name.trim() || (id !== "new" && (!detail.data||!!detail.error))}>{t("save")}</Button>{id !== "new" && detail.data && !detail.error ? <Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(ti(detail.data.archivedAt?"restoreLabelConfirm":"archiveLabelConfirm")))save.mutate(detail.data.archivedAt?"restore":"archive");}}>{ti(detail.data.archivedAt?"restore":"archive")}</Button>:null}{id !== "new" ? <Button variant="secondary" disabled={save.isPending || !detail.data||!!detail.error} onClick={() => { if (window.confirm(t("removeLabelHelp"))) save.mutate("remove"); }}>{t("remove")}</Button> : null}</form>
    {save.error ? <RuntimeError error={save.error} retry={() => void detail.refetch()} /> : null}
    {labels.hasNextPage ? <Button disabled={labels.isFetchingNextPage} onClick={() => void labels.fetchNextPage()}>{t("more")}</Button> : null}
  </> : null}</ProductCard>;
}
