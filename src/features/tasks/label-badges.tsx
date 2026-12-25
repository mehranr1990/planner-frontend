"use client";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { usePanelServices } from "@/features/personal-runtime/panel-services";
import type { Task } from "@/data/domain";
import { Button } from "@/components/ui/button";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";

export function TaskLabelBadges({task}:{task:Pick<Task,"labels"|"labelDetails">}){
  const t=useTranslations("Personal.integration");
  return <div className="flex flex-wrap gap-1">{task.labels?.map(name=>{const label=task.labelDetails?.find(l=>l.name===name);return <span key={name} className="inline-flex items-center gap-1 rounded-pill border border-outline px-2 py-1 text-xs"><span aria-hidden className="size-2 rounded-full border border-outline" style={{backgroundColor:label?.color??undefined}}/><bdi>{name}</bdi>{label?.archivedAt?<span className="text-fg-muted">{t("archived")}</span>:null}</span>;})}</div>;
}
/** Suggestions contain active labels only; existing archived associations are rendered by TaskLabelBadges. */
export function ActiveLabelChoices({selected,onSelect}:{selected:string[];onSelect(name:string):void}){
  const api=usePanelServices();const t=useTranslations("Personal.integration");
  const q=useInfiniteQuery({queryKey:["label-management","active-choices"],enabled:!!api,initialPageParam:undefined as string|undefined,queryFn:({signal,pageParam})=>api!.labels.getAll({query:{archived:"false",limit:"100",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false,gcTime:0});
  if(!api)return null;
  return <div className="mt-2 flex flex-wrap gap-1">{q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.pages.flatMap(p=>p.items).filter(l=>!l.archivedAt).map(label=><Button key={label.id} variant="ghost" size="sm" disabled={selected.includes(label.name)} onClick={()=>onSelect(label.name)}><span aria-hidden className="size-2 rounded-full border border-outline" style={{backgroundColor:label.color??undefined}}/><bdi>{label.name}</bdi></Button>)}{q.hasNextPage?<Button variant="ghost" disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}</div>;
}
