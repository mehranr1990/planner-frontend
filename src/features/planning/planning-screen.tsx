"use client";
import { useState } from "react";
import Link from "next/link";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { PageHeader } from "@/components/shell/page-header";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Textarea } from "@/components/ui/textarea";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField } from "@/features/personal-runtime/runtime-ui";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { getPlannerToday } from "@/data/clock";
import { dayToLocalDate, localDateToDay, addDaysToDay, weekdayOfDay } from "@/lib/dates/clock-time";
import { formatDateParam } from "@/lib/dates/date-param";
import { WorkingIntervals } from "./working-intervals";
import { ApiHttpError } from "@/api/errors";

export function PlanningScreen(){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const format=useTasksFormat();const client=useQueryClient();const[day,setDay]=useState(getPlannerToday());
 const hours=useQuery({queryKey:["planning-account-hours"],enabled:!!api,queryFn:({signal})=>api!.planning.getWorkingHours({signal}),retry:false});
 const weekStart=addDaysToDay(day,-((weekdayOfDay(day)-(hours.data?.firstDayOfWeek??0)+7)%7));
 const week=useQuery({queryKey:["weekly-planning",weekStart],enabled:!!api&&!!hours.data,queryFn:({signal})=>api!.planning.getWeeksByDate({path:{date:weekStart},signal}),retry:false});
 const capacity=useQuery({queryKey:["weekly-planning","capacity",weekStart],enabled:!!api&&!!hours.data,queryFn:({signal})=>api!.planning.getCapacitySchedule({query:{weekStartDate:weekStart},signal}),retry:false});
 const create=useMutation({mutationFn:()=>api!.planning.createWeeksByDate({path:{date:weekStart},body:{}}),onSuccess:()=>client.invalidateQueries({queryKey:["weekly-planning",weekStart]}),retry:false});
 if(!api)return <p>{t("unavailable")}</p>;
 return <div className="flex min-w-0 flex-col gap-4"><PageHeader title={t("weeklyPlanning")}/><ProductCard className="gap-3"><RuntimeField label={t("date")}><DatePicker value={dayToLocalDate(day)} onValueChange={d=>setDay(localDateToDay(d))}/></RuntimeField>{hours.error?<RuntimeError error={hours.error} retry={()=>void hours.refetch()}/>:hours.isPending?<LoadingState/>:null}{week.error instanceof ApiHttpError&&week.error.status===404?<Button disabled={create.isPending} onClick={()=>create.mutate()}>{t("createWeekPlan")}</Button>:week.error?<RuntimeError error={week.error} retry={()=>void week.refetch()}/>:week.data?<><h2 className="type-h2">{format.dateHeader(week.data.weekStartDate)}</h2><p className="text-xs text-fg-muted">{t("weekPlanScope")}</p><ul>{week.data.days.map(d=><li key={d.localDate} className="flex flex-wrap justify-between gap-2 rounded-xl p-3"><Button asChild variant="ghost"><Link href={`/personal/my-day?date=${formatDateParam(dayToLocalDate(d.localDate))}`}>{format.dateHeader(d.localDate)}</Link></Button><span>{t("selectionCount",{count:format.number(d.selectionCount),blocked:format.number(d.blockedCount)})}</span></li>)}</ul></>:week.isPending&&hours.data?<LoadingState/>:null}{create.error?<RuntimeError error={create.error}/>:null}{capacity.error?<RuntimeError error={capacity.error} retry={()=>void capacity.refetch()}/>:capacity.data?<><h3 className="font-bold">{t("scheduleCapacity")}</h3><ul>{capacity.data.days.map(d=><li key={d.date} className="text-sm">{format.dateHeader(d.date)} · {t("availableCapacity")} {d.availableMinutes===null?t("unknown"):format.duration(d.availableMinutes)} · {t("reservedCapacity")} {d.reservedMinutes===null?t("unknown"):format.duration(d.reservedMinutes)} · {t("remainingCapacity")} {d.remainingMinutes===null?t("unknown"):format.duration(d.remainingMinutes)}</li>)}</ul></>:null}</ProductCard><ProductCard><WorkingIntervals/></ProductCard><ReviewHistory/></div>;
}
function ReviewHistory(){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const format=useTasksFormat();const[id,setId]=useState("");
 const q=useInfiniteQuery({queryKey:["planning-review-history"],initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.planning.getReviews({query:{kind:"WEEKLY",limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false,gcTime:0});
 return <ProductCard className="gap-3"><h2 className="type-h2">{t("weeklyReviewHistory")}</h2>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.pages.flatMap(p=>p.items).length===0?<p>{t("empty")}</p>:<ul>{q.data?.pages.flatMap(p=>p.items).map(r=><li key={r.id}><Button variant="ghost" onClick={()=>setId(r.id)}>{format.dateHeader(r.localDate)}</Button></li>)}</ul>}{q.hasNextPage?<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}{id?<ReviewDetail key={id} id={id} onRemoved={()=>setId("")}/>:null}</ProductCard>;
}
function ReviewDetail({id,onRemoved}:{id:string;onRemoved():void}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const format=useTasksFormat();const[text,setText]=useState<string|null>(null);
 const q=useQuery({queryKey:["planning-review",id],queryFn:({signal})=>api!.planning.getReviewsById({path:{id},signal}),retry:false,gcTime:0});
 const save=useMutation({mutationFn:(remove:boolean)=>remove?api!.planning.removeReviewsById({path:{id},header:{"If-Match":`"${q.data!.revision}"`},body:{}}):api!.planning.updateReviewsById({path:{id},header:{"If-Match":`"${q.data!.revision}"`},body:{reflection:text??q.data!.reflection}}),onSuccess:async(_,remove)=>{await client.invalidateQueries({queryKey:["planning-review-history"]});if(remove)onRemoved();else await q.refetch();},retry:false});
 return <section className="flex flex-col gap-3 rounded-xl bg-raised p-3">{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:<><h3>{format.dateHeader(q.data!.localDate)}</h3><RuntimeField label={t("reviewReflection")}><Textarea maxLength={10000} value={text??q.data!.reflection} onChange={e=>setText(e.target.value)}/></RuntimeField><div className="flex flex-wrap gap-2"><Button disabled={save.isPending} onClick={()=>save.mutate(false)}>{t("save")}</Button><Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(t("removeReviewHelp")))save.mutate(true);}}>{t("remove")}</Button></div></>}{save.error?<RuntimeError error={save.error} retry={()=>void q.refetch()}/>:null}</section>;
}
