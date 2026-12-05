"use client";
import { useState } from "react";
import Link from "next/link";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { useServiceFormat } from "@/features/personal-services/use-service-format";

export function ProcessedCaptures(){
 const t=useTranslations("Personal.runtime");const targets=useTranslations("Inbox.target");const {personalGap:api}=useRepositories();const[open,setOpen]=useState(false);
 const q=useInfiniteQuery({queryKey:["inbox","processed-history"],enabled:!!api&&open,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.captures.getAll({query:{state:"TRIAGED",limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false,gcTime:0});
 if(!api)return null;
 return <ProductCard className="gap-3"><Button variant="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("processedCaptures")}</Button>{open?<>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.pages.flatMap(p=>p.items).length===0?<p>{t("empty")}</p>:<ul className="flex flex-col gap-3">{q.data?.pages.flatMap(p=>p.items).map(row=>{
 const target=row.targetTaskId?{kind:"task"as const,href:`/personal/tasks/${encodeURIComponent(row.targetTaskId)}`} :row.targetNoteId?{kind:"note"as const,href:`/personal/notes/${encodeURIComponent(row.targetNoteId)}`}:row.targetJournalId?{kind:"journal"as const,href:`/personal/journal?entry=${encodeURIComponent(row.targetJournalId)}`}:row.targetEventId?{kind:"event"as const,href:`/personal/calendar?calendarEvent=${encodeURIComponent(row.targetEventId)}`}:row.targetReminderId?{kind:"reminder"as const,href:`/personal/settings?reminder=${encodeURIComponent(row.targetReminderId)}#settings-notifications`}:row.targetBrainDumpPageId&&row.targetBrainDumpDay?{kind:"brain-dump"as const,href:`/personal/brain-dump?date=${row.targetBrainDumpDay}`}:null;
 return <li key={row.id} className="rounded-xl bg-raised p-3"><p className="whitespace-pre-wrap break-words text-sm" dir="auto">{row.text}</p>{row.targetReminderId?<ProcessedReminder id={row.targetReminderId}/>:target?<Button asChild variant="ghost"><Link href={target.href}>{t("openDestination",{target:targets(target.kind)})}</Link></Button>:<p className="text-xs text-fg-muted">{t("destinationUnavailable")}</p>}</li>;
 })}</ul>}{q.hasNextPage?<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}<p className="text-xs text-fg-muted">{t("immutableConversion")}</p></>:null}</ProductCard>;
}

function ProcessedReminder({id}:{id:string}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const[open,setOpen]=useState(false);const format=useServiceFormat();
 const q=useQuery({queryKey:["processed-reminder",id],enabled:open,queryFn:({signal})=>api!.reminders.getById({path:{id},signal}),retry:false,gcTime:0});
 return <section><Button variant="ghost" onClick={()=>setOpen(v=>!v)}>{t("openReminder")}</Button>{open?q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:<><h4 dir="auto">{q.data!.title}</h4><p dir="auto" className="whitespace-pre-wrap break-words">{q.data!.body}</p><p>{q.data!.nextAt?format.instant(q.data!.nextAt):t("noNextReminder")}</p><Button asChild variant="secondary"><Link href="/personal/settings#settings-notifications">{t("manageReminders")}</Link></Button></>:null}</section>;
}
