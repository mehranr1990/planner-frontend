"use client";
import { isLocalTree } from "@/api/local-tree";
import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { RequestBody, ResponseData } from "@/api/client";
import { useRepositories } from "@/data/provider";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DatePicker } from "@/components/ui/date-picker";
import { LoadingState, UnavailableState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { addDaysToDay, dayToLocalDate, localDateToDay, dayOfInstant, instantToClockTime } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { formatDateParam } from "@/lib/dates/date-param";
import { useCalendar } from "./calendar-context";
import { useMyDay } from "@/features/my-day/my-day-context";
import type { DayBlock } from "@/features/my-day/domain/day-blocks";
import type { CalendarData } from "./use-calendar-data";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { getPlannerToday } from "@/data/clock";

export function useOpenCalendarEvent() {
  const router=useRouter();const pathname=usePathname();const params=useSearchParams();
  return (id="new",day?:string)=>{const next=new URLSearchParams(params.toString());next.set("calendarEvent",id);if(day)next.set("date",formatDateParam(dayToLocalDate(day)));router.replace(`${pathname}?${next}`,{scroll:false});};
}

export function CalendarEventHost({ data }: { data:CalendarData }) {
  const params=useSearchParams();const router=useRouter();const pathname=usePathname();const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const {anchor}=useCalendar();const {selectedBlockId}=useMyDay();
  const id=params.get("calendarEvent");
  const event=useQuery({queryKey:["calendar-event",id],enabled:!!api&&!!id&&id!=="new",queryFn:({signal})=>api!.calendar.getEventsById({path:{id:id!},signal}),retry:false});
  let selected:{day:string;block:DayBlock}|undefined;
  for(const [day,blocks]of data.byDay){const block=blocks.find(b=>b.id===selectedBlockId&&b.calendarResourceId===id);if(block){selected={day,block};break;}}
  const close=()=>{const next=new URLSearchParams(params.toString());next.delete("calendarEvent");router.replace(next.size?`${pathname}?${next}`:pathname,{scroll:false});};
  if(!id)return null;
  return <Dialog open onOpenChange={open=>{if(!open)close();}}><DialogContent title={id==="new"?t("newCalendarEvent"):t("editCalendarEvent")} size="lg">{!api?<UnavailableState description={t("liveRequired")}/>:id!=="new"&&event.isPending?<LoadingState/>:event.error?<RuntimeError error={event.error} retry={()=>void event.refetch()}/>:<EventEditor key={id} event={event.data} day={anchor} selected={selected} onClose={close}/>}</DialogContent></Dialog>;
}

type Event=ResponseData<"/api/v1/calendar/events/{id}","get">;
export function NewCalendarEventForm({initialTitle,onClose}:{initialTitle:string;onClose():void}){return <EventEditor day={getPlannerToday()} initialTitle={initialTitle} onClose={onClose}/>;}
function EventEditor({event,day,selected,onClose,initialTitle=""}:{event?:Event;day:string;selected?:{day:string;block:DayBlock};onClose():void;initialTitle?:string}) {
  const t=useTranslations("Personal.runtime");const format=useTasksFormat();const {personalGap:api}=useRepositories();const client=useQueryClient();const command=useCommandKey();
  const schedule=event?.schedule;
  const [title,setTitle]=useState(event?.title??initialTitle);const [description,setDescription]=useState(event?.description??"");
  const [allDay,setAllDay]=useState(schedule?.kind==="ALL_DAY");
  const [from,setFrom]=useState(schedule?.kind==="ALL_DAY"?schedule.startDate:schedule?.kind==="TIMED"?schedule.localStart.slice(0,10):day);
  const [to,setTo]=useState(schedule?.kind==="ALL_DAY"?addDaysToDay(schedule.endDate,-1):schedule?.kind==="TIMED"?schedule.localEnd.slice(0,10):day);
  const [start,setStart]=useState(schedule?.kind==="TIMED"?schedule.localStart.slice(11,16):"");const [end,setEnd]=useState(schedule?.kind==="TIMED"?schedule.localEnd.slice(11,16):"");
  const timezone=schedule?.timezone??getPlannerTimeZone();
  const [rule,setRule]=useState<"NONE"|"DAILY"|"WEEKLY"|"STOP">("NONE");const [interval,setInterval]=useState("1");
  const [scope,setScope]=useState<"ENTIRE_SERIES"|"THIS_OCCURRENCE"|"THIS_AND_FUTURE">("ENTIRE_SERIES");
  const [check,setCheck]=useState(false);
  const applySchedule=(next:NonNullable<DayBlock["calendarSchedule"]>)=>{
    setAllDay(next.kind==="ALL_DAY");
    setFrom(next.kind==="ALL_DAY"?next.startDate:next.localStart.slice(0,10));
    setTo(next.kind==="ALL_DAY"?addDaysToDay(next.endDate,-1):next.localEnd.slice(0,10));
    setStart(next.kind==="TIMED"?next.localStart.slice(11,16):"");
    setEnd(next.kind==="TIMED"?next.localEnd.slice(11,16):"");
  };
  const changeScope=(next:typeof scope)=>{
    if(next===scope)return;
    if(!window.confirm(t("changeSeriesScopeHelp")))return;
    if(next==="ENTIRE_SERIES"&&event){applySchedule(event.schedule);setTitle(event.title);}
    else if(selected?.block.calendarSchedule){applySchedule(selected.block.calendarSchedule);setTitle(selected.block.title);}
    else return;
    setScope(next);setRule("NONE");
  };
  const conflicts=useInfiniteQuery({queryKey:["calendar-conflicts",from,to,timezone],enabled:check&&from<=to,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.calendar.getConflicts({query:{from,to:addDaysToDay(to,1),timezone,limit:"100",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false});
  const payload=():RequestBody<"/api/v1/calendar/events","post">=>{
    if(!title.trim()||from>to||(!allDay&&(!start||!end||`${to}T${end}`<=`${from}T${start}`)))throw new Error("Invalid event details");
    const body:RequestBody<"/api/v1/calendar/events","post">={title:title.trim(),description:description.trim()||null,schedule:allDay?{kind:"ALL_DAY",timezone,startDate:from,endDate:addDaysToDay(to,1)}:{kind:"TIMED",timezone,localStart:`${from}T${start}`,localEnd:`${to}T${end}`}};
    if(rule==="STOP")(body as {recurrence:unknown}).recurrence=null;
    else if(rule!=="NONE")body.recurrence={version:1,startDate:from,endDate:null,localTime:allDay?"00:00":start,timezone,rule:{kind:rule,interval:Number(interval)},exclusionDates:[]};
    else if(event?.recurrence)body.recurrence=event.recurrence;
    return body;
  };
  const save=useMutation({mutationFn:async(action:"save"|"remove"|"cancelOccurrence"|"cancelFuture")=>{
    if(action==="remove"&&event)return api!.calendar.removeEventsById({path:{id:event.id},header:{"If-Match":`"${event.revision}"`},body:{}});
    const body=payload();const header={"If-Match":`"${event?.revision}"`};
    if(!event)return api!.calendar.createEvents({header:{"Idempotency-Key":command(body)},body});
    if(action==="remove")return api!.calendar.removeEventsById({path:{id:event.id},header,body:{}});
    const keyHeader={...header,"Idempotency-Key":command({id:event.id,action,scope,body,revision:event.revision})};
    if(event.recurrence){
      if(action==="cancelFuture"){if(!selected?.block.recurrenceKey)throw new Error("Occurrence required");return api!.calendar.createEventsByIdSeries({path:{id:event.id},header:keyHeader,body:{scope:"CANCEL_FUTURE",recurrenceKey:selected.block.recurrenceKey}});}
      if(scope==="THIS_OCCURRENCE"||action==="cancelOccurrence"){if(!selected?.block.recurrenceKey)throw new Error("Occurrence required");return api!.calendar.createEventsByIdSeries({path:{id:event.id},header:keyHeader,body:{scope:"THIS_OCCURRENCE",recurrenceKey:selected.block.recurrenceKey,exceptionRevision:selected.block.exceptionRevision??0,patch:action==="cancelOccurrence"?{status:"CANCELED"}:{title:body.title,description:body.description,schedule:body.schedule}}});}
      if(scope==="THIS_AND_FUTURE"){if(!selected?.block.recurrenceKey)throw new Error("Occurrence required");return api!.calendar.createEventsByIdSeries({path:{id:event.id},header:keyHeader,body:{scope:"THIS_AND_FUTURE",recurrenceKey:selected.block.recurrenceKey,event:body}});}
      return api!.calendar.createEventsByIdSeries({path:{id:event.id},header:keyHeader,body:{scope:"ENTIRE_SERIES",event:body}});
    }
    return api!.calendar.updateEventsById({path:{id:event.id},header,body});
  },onSuccess:async()=>{await Promise.all([["blocks"],["calendar-event"],["calendar-events"],["calendar-conflicts"]].map(queryKey=>client.invalidateQueries({queryKey})));onClose();},retry:false});
  return <form method="post" onSubmit={e=>{e.preventDefault();if(event?.recurrence&&scope!=="THIS_OCCURRENCE"&&!window.confirm(t("editEntireEventSeriesHelp")))return;if(!save.isPending)save.mutate("save");}} className="flex flex-col gap-3">
    <RuntimeField label={t("title")}><Input value={title} required maxLength={300} onChange={e=>setTitle(e.target.value)}/></RuntimeField><RuntimeField label={t("description")}><Textarea value={description} maxLength={20000} onChange={e=>setDescription(e.target.value)}/></RuntimeField>
    <Switch label={t("allDay")} checked={allDay} onCheckedChange={setAllDay}/><p className="text-xs text-fg-muted">{timezone}</p>
    <div className="grid gap-3 sm:grid-cols-2"><RuntimeField label={t("from")}><DatePicker value={dayToLocalDate(from)} onValueChange={d=>setFrom(localDateToDay(d))}/></RuntimeField><RuntimeField label={t("toInclusive")}><DatePicker value={dayToLocalDate(to)} onValueChange={d=>setTo(localDateToDay(d))}/></RuntimeField></div>
    {!allDay?<div className="grid grid-cols-2 gap-3"><RuntimeField label={t("startTime")}><Input type="time" required value={start} onChange={e=>setStart(e.target.value)}/></RuntimeField><RuntimeField label={t("endTime")}><Input type="time" required value={end} onChange={e=>setEnd(e.target.value)}/></RuntimeField></div>:null}
    <Select aria-label={t("repeat")} disabled={scope==="THIS_OCCURRENCE"} value={rule} onValueChange={v=>setRule(v as typeof rule)}><SelectItem value="NONE">{event?.recurrence?t("keepRecurrence"):t("noRepeat")}</SelectItem>{event?.recurrence&&scope==="ENTIRE_SERIES"&&isLocalTree()?<SelectItem value="STOP">{t("noRepeat")}</SelectItem>:null}<SelectItem value="DAILY">{t("scheduleRules.DAILY")}</SelectItem><SelectItem value="WEEKLY">{t("scheduleRules.WEEKLY")}</SelectItem></Select>{rule!=="NONE"&&rule!=="STOP"?<RuntimeField label={t("interval")}><Input type="number" min={1} max={1000} value={interval} onChange={e=>setInterval(e.target.value)} required/></RuntimeField>:null}
    {event?.recurrence?<Select aria-label={t("seriesScope")} value={scope} onValueChange={v=>changeScope(v as typeof scope)}><SelectItem value="ENTIRE_SERIES">{t("entireSeries")}</SelectItem>{selected?.block.recurrenceKey?<><SelectItem value="THIS_OCCURRENCE">{t("thisOccurrence")}</SelectItem><SelectItem value="THIS_AND_FUTURE">{t("thisAndFuture")}</SelectItem></>:null}</Select>:null}
    <Button variant="secondary" onClick={()=>setCheck(true)}>{t("checkConflicts")}</Button>{check?<><p className="text-xs text-fg-muted">{t("conflictsAdvisory")}</p>{conflicts.isPending?<LoadingState/>:conflicts.error?<RuntimeError error={conflicts.error} retry={()=>void conflicts.refetch()}/>:conflicts.data?.pages.flatMap(p=>p.items).map((c,i)=><p key={i} className="text-sm text-warning-text">{format.dateHeader(dayOfInstant(c.startAt))} · {format.clock(instantToClockTime(c.startAt))} – {format.clock(instantToClockTime(c.endAt))}</p>)}{conflicts.hasNextPage?<Button disabled={conflicts.isFetchingNextPage} onClick={()=>void conflicts.fetchNextPage()}>{t("more")}</Button>:null}</>:null}
    {save.error?<RuntimeError error={save.error} retry={()=>{void client.invalidateQueries({queryKey:["calendar-event"]});void client.invalidateQueries({queryKey:["blocks"]});}}/>:null}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={save.isPending}>{t("save")}</Button>{event?<Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(t("removeEventHelp")))save.mutate("remove");}}>{t("remove")}</Button>:null}{event?.recurrence&&selected?.block.recurrenceKey?<><Button variant="secondary" disabled={save.isPending} onClick={()=>save.mutate("cancelOccurrence")}>{t("cancel")}</Button><Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(t("cancelFutureHelp")))save.mutate("cancelFuture");}}>{t("cancelFuture")}</Button></>:null}</div>
  </form>;
}
