"use client";
import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { CatalogChoice, type CatalogSelection } from "./catalog-choice";
import { EvidencePanel } from "@/features/personal-runtime/evidence-panel";

/** Eligible exact resource only. No private attachment is copied into a report. */
export function ReportAction({kind,id}:{kind:"TASK"|"NOTE"|"MESSAGE";id:string}) {
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const[open,setOpen]=useState(false);
  if(!api)return null;
  return <><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost">{t("contentActions")}</Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem onSelect={()=>setOpen(true)}>{t("reportContent")}</DropdownMenuItem></DropdownMenuContent></DropdownMenu><Dialog open={open} onOpenChange={setOpen}><DialogContent title={t("reportContent")}><ReportComposer key={`${kind}:${id}:${open}`} kind={kind} id={id}/></DialogContent></Dialog></>;
}
function ReportComposer({kind,id}:{kind:"TASK"|"NOTE"|"MESSAGE";id:string}){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const key=useCommandKey();const client=useQueryClient();const[category,setCategory]=useState<CatalogSelection>({id:"",legacy:"",valid:false});const[description,setDescription]=useState("");
  const send=useMutation({mutationFn:()=>{const body={kind,targetId:id,...(category.id?{reasonId:category.id}:{category:category.legacy.trim()}),description:description.trim()};return api!.moderation.createReports({body,header:{"Idempotency-Key":key(body)}});},onSuccess:()=>client.invalidateQueries({queryKey:["moderation-reports"]}),retry:false});
  return send.data?<div className="flex flex-col gap-3"><p role="status">{t("reportSubmitted")}</p><Button asChild><Link href={`/personal/support?report=${encodeURIComponent(send.data.id)}`}>{t("openReport")}</Link></Button><p className="text-xs text-fg-muted">{t("reportEvidenceNext")}</p></div>:<form method="post" className="flex flex-col gap-3" onSubmit={e=>{e.preventDefault();if(window.confirm(t("reportConsent")))send.mutate();}}><p className="text-sm text-fg-muted">{t("reportPrivacyHelp")}</p><RuntimeField label={t("reportReason")}><CatalogChoice kind={kind} value={category} onChange={setCategory}/></RuntimeField><RuntimeField label={t("description")}><Textarea required maxLength={20000} value={description} onChange={e=>setDescription(e.target.value)}/></RuntimeField><Button type="submit" disabled={send.isPending||!category.valid||!description.trim()}>{t("submitReport")}</Button>{send.error?<RuntimeError error={send.error}/>:null}</form>;
}
export function ModerationReports(){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const param=useSearchParams().get("report");const[id,setId]=useState(param??"");
  const list=useInfiniteQuery({queryKey:["moderation-reports"],initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.moderation.getReports({query:{after:pageParam,limit:25},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false});
  return <div className="grid min-w-0 gap-4 lg:grid-cols-2"><ProductCard>{list.isPending?<LoadingState/>:list.error?<RuntimeError error={list.error} retry={()=>void list.refetch()}/>:list.data?.pages.flatMap(p=>p.items).length===0?<p>{t("empty")}</p>:<ul>{list.data?.pages.flatMap(p=>p.items).map(r=><li key={r.id}><Button variant="ghost" onClick={()=>setId(r.id)}>{r.category} · {t(`reportStates.${r.state}`)}</Button></li>)}</ul>}{list.hasNextPage?<Button disabled={list.isFetchingNextPage} onClick={()=>void list.fetchNextPage()}>{t("more")}</Button>:null}</ProductCard>{id?<ReportDetail key={id} id={id}/>:null}</div>;
}
function ReportDetail({id}:{id:string}){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const key=useCommandKey();const[text,setText]=useState("");
  const q=useQuery({queryKey:["moderation-report",id],queryFn:({signal})=>api!.moderation.getReportsById({path:{id},signal}),retry:false,gcTime:0});
  const refresh=()=>Promise.all([client.invalidateQueries({queryKey:["moderation-report",id]}),client.invalidateQueries({queryKey:["moderation-reports"]})]);
  const appeal=useMutation({mutationFn:()=>{const body={revision:q.data!.revision,text:text.trim()};return api!.moderation.createReportsByIdAppeal({path:{id},body,header:{"Idempotency-Key":key({id,...body})}});},onSuccess:async()=>{setText("");await refresh();},retry:false});
  if(q.isPending)return <LoadingState/>;if(q.error)return <RuntimeError error={q.error} retry={()=>void q.refetch()}/>;const d=q.data!;
  return <ProductCard className="gap-3"><h2 className="type-h2">{d.category}</h2><p>{t(`reportStates.${d.state}`)}</p><p className="whitespace-pre-wrap break-words" dir="auto">{d.description}</p>{d.publicOutcome?<p dir="auto">{d.publicOutcome}</p>:null}<ul>{d.history.filter(h=>h.public).map(h=><li key={h.id} className="whitespace-pre-wrap break-words text-sm" dir="auto">{h.text??t("statusUpdated")}</li>)}</ul>{d.truncated?<p>{t("partialHistory")}</p>:null}{(d.state==="ACTION_TAKEN"||d.state==="DISMISSED")&&!d.appealedAt?<form method="post" className="flex flex-col gap-2" onSubmit={e=>{e.preventDefault();appeal.mutate();}}><p className="text-xs text-fg-muted">{t("serverWindowHelp")}</p><RuntimeField label={t("appealText")}><Textarea required maxLength={10000} value={text} onChange={e=>setText(e.target.value)}/></RuntimeField><Button type="submit" disabled={appeal.isPending||!text.trim()}>{t("submitAppeal")}</Button></form>:null}{appeal.error?<RuntimeError error={appeal.error} retry={()=>void q.refetch()}/>:null}<EvidencePanel items={d.evidence} upload={(body,key)=>api!.moderation.createReportsByIdEvidence({path:{id},body,header:{"Idempotency-Key":key}})} download={evidenceId=>api!.moderation.getReportsByIdEvidence({path:{id},query:{evidenceId}})} onSaved={refresh}/></ProductCard>;
}
