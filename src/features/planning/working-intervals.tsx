"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { ResponseData } from "@/api/client";
import { useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { dayToLocalDate, localDateToDay, addDaysToDay, parseClockTime } from "@/lib/dates/clock-time";
import { getPlannerToday } from "@/data/clock";
import { serviceKeys } from "@/data/personal-services-queries";

type State=ResponseData<"/api/v1/planning/working-hours","get">;type Intervals=NonNullable<State["workingHours"]>["intervalsByWeekday"][number];
export function WorkingIntervals(){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const[open,setOpen]=useState(false);
 const q=useQuery({queryKey:["working-interval-editor"],enabled:!!api&&open,queryFn:({signal})=>api!.planning.getWorkingHours({signal}),retry:false});
 if(!api)return null;
 return <section className="flex flex-col gap-3 py-3"><Button variant="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("workingIntervals")}</Button>{open?q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:<IntervalsEditor server={q.data!} refresh={()=>q.refetch()}/>:null}</section>;
}
function IntervalsEditor({server,refresh}:{server:State;refresh():Promise<unknown>}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const format=useTasksFormat();
 const[hours,setHours]=useState(()=>server.workingHours??{intervalsByWeekday:Array.from({length:7},()=>[] as Intervals),exceptions:[]});const[exceptionDay,setExceptionDay]=useState(getPlannerToday());
 const valid=hours.intervalsByWeekday.every(validIntervals)&&hours.exceptions.every(e=>validIntervals(e.intervals));
 const save=useMutation({mutationFn:(clear:boolean)=>api!.planning.setWorkingHours({header:{"If-Match":`"${server.revision}"`},body:{workingHours:clear?null:hours}}),onSuccess:async(_,clear)=>{if(clear)setHours({intervalsByWeekday:Array.from({length:7},()=>[]),exceptions:[]});await Promise.all([client.invalidateQueries({queryKey:["working-interval-editor"]}),client.invalidateQueries({queryKey:serviceKeys.workingHours}),client.invalidateQueries({queryKey:["blocks","capacity"]}),client.invalidateQueries({queryKey:["weekly-planning"]})]);},retry:false});
 return <div className="flex flex-col gap-3"><p className="text-xs text-fg-muted">{t("workingIntervalsHelp")} · {server.timezone}</p>{hours.intervalsByWeekday.map((intervals,index)=><fieldset key={index} className="rounded-xl bg-raised p-3"><legend className="text-sm font-bold">{format.weekday(addDaysToDay("2026-10-04",index))}</legend><IntervalRows value={intervals} disabled={save.isPending} onChange={next=>setHours(h=>({...h,intervalsByWeekday:h.intervalsByWeekday.map((v,i)=>i===index?next:v)}))}/></fieldset>)}<h4 className="font-bold">{t("dateExceptions")}</h4>{hours.exceptions.map((e,index)=><fieldset key={e.date} className="rounded-xl bg-raised p-3"><legend>{format.dateHeader(e.date)}</legend><IntervalRows value={e.intervals} disabled={save.isPending} onChange={next=>setHours(h=>({...h,exceptions:h.exceptions.map((v,i)=>i===index?{...v,intervals:next}:v)}))}/><Button variant="ghost" disabled={save.isPending} onClick={()=>setHours(h=>({...h,exceptions:h.exceptions.filter((_,i)=>i!==index)}))}>{t("removeException")}</Button></fieldset>)}<div className="flex flex-wrap gap-2"><DatePicker value={dayToLocalDate(exceptionDay)} onValueChange={d=>setExceptionDay(localDateToDay(d))}/><Button variant="secondary" disabled={hours.exceptions.some(e=>e.date===exceptionDay)||save.isPending} onClick={()=>setHours(h=>({...h,exceptions:[...h.exceptions,{date:exceptionDay,intervals:[]}]}))}>{t("addException")}</Button></div>{!valid?<p role="alert">{t("invalidIntervals")}</p>:null}<div className="flex flex-wrap gap-2"><Button disabled={!valid||save.isPending} onClick={()=>save.mutate(false)}>{t("save")}</Button><Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(t("clearHoursHelp")))save.mutate(true);}}>{t("clearWorkingHours")}</Button></div>{save.error?<RuntimeError error={save.error} retry={()=>void refresh()}/>:null}{save.isSuccess?<p role="status">{t("saved")}</p>:null}</div>;
}
export function validIntervals(values:Intervals){return values.every((v,i)=>parseClockTime(v.start)!==null&&parseClockTime(v.end)!==null&&v.start<v.end&&(i===0||values[i-1].end<=v.start));}
function IntervalRows({value,onChange,disabled}:{value:Intervals;onChange(value:Intervals):void;disabled:boolean}){
 const t=useTranslations("Personal.runtime");return <div className="flex flex-col gap-2">{value.length===0?<p className="text-xs text-fg-muted">{t("nonworkingDay")}</p>:value.map((v,i)=><div key={i} className="flex flex-wrap gap-2"><Input type="time" dir="ltr" className="w-28" aria-label={t("startTime")} value={v.start} disabled={disabled} onChange={e=>onChange(value.map((r,j)=>i===j?{...r,start:e.target.value}:r))}/><Input type="time" dir="ltr" className="w-28" aria-label={t("endTime")} value={v.end} disabled={disabled} onChange={e=>onChange(value.map((r,j)=>i===j?{...r,end:e.target.value}:r))}/><Button variant="ghost" disabled={disabled} onClick={()=>onChange(value.filter((_,j)=>j!==i))}>{t("remove")}</Button></div>)}<Button variant="secondary" disabled={disabled} onClick={()=>onChange([...value,{start:value.at(-1)?.end??"09:00",end:"17:00"}])}>{t("addInterval")}</Button></div>;
}
