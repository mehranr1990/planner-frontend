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
  const labels = useInfiniteQuery({ queryKey: ["label-management", "list"], enabled: !!api && open, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.labels.getAll({ query: { cursor: pageParam, limit: "100" }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const detail = useQuery({ queryKey: ["label-management", id], enabled: !!api && open && id !== "new", queryFn: ({ signal }) => api!.labels.getById({ path: { id }, signal }), retry: false });
  const save = useMutation({ mutationFn: (remove: boolean) => id === "new" ? api!.labels.create({ body: { name: name.trim() } }) : remove ? api!.labels.removeById({ path: { id }, header: { "If-Match": `"${detail.data!.revision}"` }, body: {} }) : api!.labels.updateById({ path: { id }, header: { "If-Match": `"${detail.data!.revision}"` }, body: { name: name.trim() } }), onSuccess: async () => { setId("new"); setName(""); await Promise.all([client.invalidateQueries({ queryKey: ["label-management"] }), client.invalidateQueries({ queryKey: ["tasks"] })]); }, retry: false });
  if (!api) return null;
  return <ProductCard className="mt-4 gap-3"><Button variant="secondary" aria-expanded={open} onClick={() => setOpen(v => !v)}>{t("manageLabels")}</Button>{open ? <>
    <p className="text-sm text-fg-muted">{t("labelImpact")}</p>
    {labels.isPending ? <LoadingState /> : labels.error ? <RuntimeError error={labels.error} retry={() => void labels.refetch()} /> : <Select aria-label={t("label")} value={id} onValueChange={value => { setId(value); setName(labels.data?.pages.flatMap(p => p.items).find(l => l.id === value)?.name ?? ""); save.reset(); }}><SelectItem value="new">{t("newLabel")}</SelectItem>{labels.data?.pages.flatMap(p => p.items).map(l => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}</Select>}
    {detail.error ? <RuntimeError error={detail.error} retry={() => void detail.refetch()} /> : null}
    <form method="post" onSubmit={e => { e.preventDefault(); if (!save.isPending && name.trim() && (id === "new" || detail.data)) save.mutate(false); }} className="flex flex-wrap gap-2"><Input aria-label={t("labelName")} value={name} onChange={e => setName(e.target.value)} required maxLength={100} className="min-w-0 flex-1" /><Button type="submit" disabled={save.isPending || !name.trim() || (id !== "new" && !detail.data)}>{t("save")}</Button>{id !== "new" ? <Button variant="secondary" disabled={save.isPending || !detail.data} onClick={() => { if (window.confirm(t("removeLabelHelp"))) save.mutate(true); }}>{t("remove")}</Button> : null}</form>
    {save.error ? <RuntimeError error={save.error} retry={() => void detail.refetch()} /> : null}
    {labels.hasNextPage ? <Button disabled={labels.isFetchingNextPage} onClick={() => void labels.fetchNextPage()}>{t("more")}</Button> : null}
  </> : null}</ProductCard>;
}
