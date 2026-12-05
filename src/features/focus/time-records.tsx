"use client";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField } from "@/features/personal-runtime/runtime-ui";
import { dayOfInstant, instantToClockTime, dayToLocalDate, localDateToDay, instantAtTime } from "@/lib/dates/clock-time";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";

export function TimeRecords(){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const[id,setId]=useState("");const format=useTasksFormat();
 const q=useInfiniteQuery({queryKey:["time-records"],initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.time.getAll({query:{limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false});
 return <section className="flex flex-col gap-3"><h3 className="type-h3">{t("timeRecords")}</h3>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.pages.flatMap(p=>p.items).length===0?<p>{t("empty")}</p>:<ul>{q.data?.pages.flatMap(p=>p.items).map(e=><li key={e.id}><Button variant="ghost" onClick={()=>setId(e.id)}>{format.dateHeader(dayOfInstant(e.startAt))} · {format.duration(Math.floor(e.durationMs/60000))} · {t(e.kind==="TRACKED"?"trackedTime":"manualTime")}</Button></li>)}</ul>}{q.hasNextPage?<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}{id?<TimeDetail key={id} id={id}/>:null}</section>;
}
function TimeDetail({id}:{id:string}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const format=useTasksFormat();const[note,setNote]=useState<string|null>(null);const[start,setStart]=useState<string|null>(null);const[end,setEnd]=useState<string|null>(null);
 const q=useQuery({queryKey:["time-record",id],queryFn:({signal})=>api!.time.getById({path:{id},signal}),retry:false});
 const history=useInfiniteQuery({queryKey:["time-history",id],initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.time.getByIdHistory({path:{id},query:{limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false});
 const save=useMutation({mutationFn:(remove:boolean)=>remove?api!.time.removeById({path:{id},header:{"If-Match":`"${q.data!.revision}"`},body:{}}):api!.time.updateById({path:{id},header:{"If-Match":`"${q.data!.revision}"`},body:{note:(note??q.data!.note??"").trim()||null,...(start?{startAt:start}:{}),...(end?{endAt:end}:{})}}),onSuccess:async()=>{setNote(null);setStart(null);setEnd(null);await Promise.all([["time-record",id],["time-records"],["time-history",id],["tasks"],["plan"]].map(queryKey=>client.invalidateQueries({queryKey})));},retry:false});
 if(q.isPending)return <LoadingState/>;if(q.error)return <RuntimeError error={q.error} retry={()=>void q.refetch()}/>;const d=q.data!;const editable=d.kind==="MANUAL"&&d.state==="RECORDED";
 return <section className="flex flex-col gap-3 rounded-xl bg-raised p-3"><p>{t(d.kind==="TRACKED"?"trackedTime":"manualTime")} · {format.duration(Math.floor(d.durationMs/60000))} · {d.timezone}</p>{!editable?<p className="text-xs text-fg-muted">{t("trackedTimeReadOnly")}</p>:null}<RuntimeField label={t("startTime")}><InstantField value={start??d.startAt} onChange={setStart} disabled={!editable}/></RuntimeField><RuntimeField label={t("endTime")}><InstantField value={end??d.endAt} onChange={setEnd} disabled={!editable}/></RuntimeField><RuntimeField label={t("content")}><Textarea maxLength={10000} readOnly={!editable} value={note??d.note??""} onChange={e=>setNote(e.target.value)}/></RuntimeField>{editable?<div className="flex gap-2"><Button disabled={save.isPending} onClick={()=>save.mutate(false)}>{t("save")}</Button><Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(t("voidTimeHelp")))save.mutate(true);}}>{t("voidEntry")}</Button></div>:null}{save.error?<RuntimeError error={save.error} retry={()=>void q.refetch()}/>:null}<h4 className="font-bold">{t("history")}</h4>{history.error?<RuntimeError error={history.error} retry={()=>void history.refetch()}/>:history.data?.pages.flatMap(p=>p.items).map(e=><p className="text-sm" key={e.revisionId}>{t("revision",{number:format.number(e.revision)})} · {format.duration(Math.floor(e.durationMs/60000))} · <bdi>{e.note}</bdi></p>)}{history.hasNextPage?<Button disabled={history.isFetchingNextPage} onClick={()=>void history.fetchNextPage()}>{t("more")}</Button>:null}</section>;
}
export function InstantField({value,onChange,disabled}:{value:string;onChange(value:string):void;disabled?:boolean}){
 const day=dayOfInstant(value);const time=instantToClockTime(value);
 return <span className="flex flex-wrap gap-2">{disabled?<span>{day}</span>:<DatePicker value={dayToLocalDate(day)} onValueChange={d=>onChange(instantAtTime(localDateToDay(d),time))}/>}<Input aria-label={time} type="time" dir="ltr" className="w-32" value={time} disabled={disabled} onChange={e=>{if(/^\d{2}:\d{2}$/.test(e.target.value))onChange(instantAtTime(day,e.target.value));}}/></span>;
}
