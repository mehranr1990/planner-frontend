"use client";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import { useAccount } from "@/features/auth/account-provider";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import type { RequestBody } from "@/api/client";

export function CommunicationsPanel(){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const key=useCommandKey();const ti=useTranslations("Personal.integration");const[selected,setSelected]=useState("");const actor=useAccount()?.session.user.id;const[kind,setKind]=useState<"all"|"SYSTEM"|"DIRECT"|"GROUP"|"GLOBAL">("all");
  const q=useInfiniteQuery({queryKey:["communications-inbox",actor,kind],enabled:!!api,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.communications.getInbox({query:kind==="all"?{after:pageParam,limit:25}:{kind,cursor:pageParam,limit:25},signal}),getNextPageParam:p=>(kind==="all"?p.nextCursor:p.nextFilterCursor)??undefined,retry:false,gcTime:0});
  const read=useMutation({mutationFn:(id:string)=>api!.communications.createInboxByIdRead({path:{id},body:{},header:{"Idempotency-Key":key(id)}}),onSuccess:()=>client.invalidateQueries({queryKey:["communications-inbox"]}),retry:false});
  if(!api)return <p>{t("unavailable")}</p>;const rows=q.error?[]:q.data?.pages.flatMap(p=>p.items)??[];const detail=rows.find(r=>r.id===selected);
  return <section className="flex min-w-0 flex-col gap-3" aria-label={t("communications")}><Select aria-label={t("communications")} value={kind} onValueChange={v=>{setKind(v as typeof kind);setSelected("");read.reset();}}><SelectItem value="all">{ti("all")}</SelectItem>{(["SYSTEM","DIRECT","GROUP","GLOBAL"]as const).map(k=><SelectItem key={k} value={k}>{t(`communicationKinds.${k}`)}</SelectItem>)}</Select>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:rows.length===0?<p>{t("empty")}</p>:<ul className="flex flex-col gap-2">{rows.map(r=><li key={r.id}><Button variant="ghost" className="h-auto whitespace-normal text-start" onClick={()=>setSelected(r.id)}><bdi>{r.subject??t("communicationMessage")}</bdi> ? {t(`communicationKinds.${r.kind}`)} · {t(r.readAt?"read":"unread")}</Button></li>)}</ul>}{q.hasNextPage?<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}{detail?<article className="flex flex-col gap-2 rounded-xl bg-raised p-3"><h3 dir="auto" className="break-words font-bold">{detail.subject}</h3><p dir="auto" className="whitespace-pre-wrap break-words text-sm">{detail.body}</p>{!detail.readAt?<Button disabled={read.isPending} onClick={()=>read.mutate(detail.id)}>{t("markRead")}</Button>:null}</article>:null}{read.error?<RuntimeError error={read.error}/>:null}</section>;
}
export function CommunicationsPreferences(){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const key=useCommandKey();
  const q=useQuery({queryKey:["communications-preferences"],enabled:!!api,queryFn:({signal})=>api!.communications.getPreferences({signal}),retry:false});
  const update=useMutation({mutationFn:(body:RequestBody<"/api/v1/communications/preferences","patch">)=>api!.communications.updatePreferences({body,header:{"Idempotency-Key":key(body)}}),onSuccess:()=>client.invalidateQueries({queryKey:["communications-preferences"]}),retry:false});
  if(!api)return null;
  return <section className="flex flex-col gap-3 py-3"><h3 className="font-bold">{t("communicationsPreferences")}</h3><p className="text-xs text-fg-muted">{t("communicationsPreferencesHelp")}</p>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.items.map(row=><fieldset key={row.kind} className="flex flex-wrap gap-3 rounded-xl bg-raised p-3"><legend className="text-sm font-bold">{t(`communicationKinds.${row.kind}`)}</legend>{(["inApp","email","webPush"]as const).map(channel=><label key={channel} className="flex items-center gap-2 text-sm"><Switch checked={row[channel]} disabled={update.isPending} onCheckedChange={value=>update.mutate({...row,[channel]:value})}/>{t(`channels.${channel}`)}</label>)}</fieldset>)}{update.error?<RuntimeError error={update.error} retry={()=>void q.refetch()}/>:null}</section>;
}
