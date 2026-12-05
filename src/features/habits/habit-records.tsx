"use client";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField } from "@/features/personal-runtime/runtime-ui";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay, dayToLocalDate, localDateToDay } from "@/lib/dates/clock-time";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { usePreferences } from "@/features/preferences/use-preferences";
import { convertDigits } from "@/lib/locale/digits";

export function HabitRecords({ id }: { id: string }) {
  const t = useTranslations("Personal.runtime");
  const { personalGap: api } = useRepositories();
  const format = useTasksFormat();
  const { digits } = usePreferences();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(addDaysToDay(getPlannerToday(), -29));
  const [to, setTo] = useState(getPlannerToday());
  const [entryId, setEntryId] = useState("");
  const [value, setValue] = useState("");
  const enabled = !!api && open && from <= to;
  const habit = useQuery({ queryKey: ["habit-records", id, "detail"], enabled, queryFn: ({ signal }) => api!.habits.getById({ path: { id }, signal }), retry: false });
  const stats = useQuery({ queryKey: ["habit-records", id, "stats", from, to], enabled, queryFn: ({ signal }) => api!.statistics.getHabitsByIdStats({ path:{id},query:{from,to,asOfDate:getPlannerToday()},signal }), retry:false });
  const water = useQuery({ queryKey: ["habit-records", id, "water", from, to], enabled: enabled && habit.data?.unit === "ML", queryFn: ({ signal }) => api!.habits.getWaterSummary({ query:{from,to,habitId:id},signal }), retry:false });
  const schedules = useInfiniteQuery({ queryKey:["habit-records",id,"schedules"],enabled,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.habits.getByIdSchedules({path:{id},query:{limit:"100",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false });
  const entries = useInfiniteQuery({ queryKey:["habit-records",id,"entries",from,to],enabled,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.habits.getByIdEntries({path:{id},query:{from,to,limit:"100",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false });
  const entry = useQuery({ queryKey:["habit-records",id,entryId],enabled:enabled&&!!entryId,queryFn:({signal})=>api!.habits.getByIdEntriesByEntryId({path:{id,entryId},signal}),retry:false });
  const history = useInfiniteQuery({ queryKey:["habit-records",id,entryId,"history"],enabled:enabled&&!!entryId,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.habits.getByIdEntriesByEntryIdHistory({path:{id,entryId},query:{limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false });
  const correction=useMutation({mutationFn:(voidEntry:boolean)=>api!.habits.updateByIdEntriesByEntryId({path:{id,entryId},header:{"If-Match":`"${entry.data!.revision}"`},body:{habitRevision:habit.data!.revision,...(voidEntry?{void:true}:{value})}}),onSuccess:()=>Promise.all([client.invalidateQueries({queryKey:["habit-records",id]}),client.invalidateQueries({queryKey:["habits"]})]),retry:false});
  if(!api)return null;
  return <ProductCard className="gap-3"><Button variant="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("habitRecords")}</Button>{open?<>
    <div className="grid gap-3 sm:grid-cols-2"><RuntimeField label={t("from")}><DatePicker value={dayToLocalDate(from)} onValueChange={d=>setFrom(localDateToDay(d))}/></RuntimeField><RuntimeField label={t("to")}><DatePicker value={dayToLocalDate(to)} onValueChange={d=>setTo(localDateToDay(d))}/></RuntimeField></div>
    {from>to?<p role="alert">{t("invalidRange")}</p>:stats.isPending?<LoadingState/>:stats.error?<RuntimeError error={stats.error} retry={()=>void stats.refetch()}/>:stats.data?<dl className="grid grid-cols-2 gap-2 text-sm">{(["currentStreak","longestStreak","due","completed","skipped","missed","pending"]as const).map(field=><div key={field}><dt className="text-fg-muted">{t(field)}</dt><dd className="font-bold">{format.number(stats.data![field])}</dd></div>)}<div><dt>{t("completionRate")}</dt><dd>{format.number(stats.data.completionRate.numerator)} / {format.number(stats.data.completionRate.denominator)}</dd></div></dl>:null}
    {water.error?<RuntimeError error={water.error} retry={()=>void water.refetch()}/>:water.data?<p className="text-sm">{t("waterTotal")} · {convertDigits(water.data.totalML,digits)} {water.data.unit}</p>:null}
    <h3 className="type-h3">{t("effectiveSchedules")}</h3>{schedules.error?<RuntimeError error={schedules.error} retry={()=>void schedules.refetch()}/>:schedules.data?.pages.flatMap(p=>p.items).map(s=><p key={s.id} className="rounded-xl bg-raised p-3 text-sm">{format.dateHeader(s.effectiveFrom)} · {convertDigits(s.target,digits)} · {s.timezone} · {t(`states.${s.status}`)} · {t(`scheduleRules.${s.schedule.rule.kind}`)}<span className="block">{t("scheduleStarts")} {format.dateHeader(s.schedule.startDate)}{s.schedule.rule.kind==="WEEKDAYS"?` · ${s.schedule.rule.weekdays.map(d=>format.weekdayShort(addDaysToDay("2026-11-30",d-1))).join(" · ")}`:s.schedule.rule.kind==="INTERVAL"?` · ${t("scheduleInterval",{count:format.number(s.schedule.rule.days)})}`:""}</span></p>)}{schedules.hasNextPage?<Button disabled={schedules.isFetchingNextPage} onClick={()=>void schedules.fetchNextPage()}>{t("more")}</Button>:null}
    <h3 className="type-h3">{t("entryHistory")}</h3>{entries.error?<RuntimeError error={entries.error} retry={()=>void entries.refetch()}/>:<ul className="flex flex-wrap gap-2">{entries.data?.pages.flatMap(p=>p.items).map(e=><li key={e.id}><Button variant="secondary" aria-pressed={entryId===e.id} onClick={()=>{setEntryId(e.id);setValue(e.value??"");correction.reset();}}>{format.dayMonth(e.localDate)} · {t(`entryKinds.${e.kind}`)}</Button></li>)}</ul>}{entries.hasNextPage?<Button disabled={entries.isFetchingNextPage} onClick={()=>void entries.fetchNextPage()}>{t("more")}</Button>:null}
    {entry.error?<RuntimeError error={entry.error} retry={()=>void entry.refetch()}/>:entry.data?<section className="flex flex-col gap-2"><p className="text-sm">{format.dateHeader(entry.data.localDate)} · {t(`entryKinds.${entry.data.kind}`)} · {entry.data.value===null?t("none"):convertDigits(entry.data.value,digits)}</p><p className="text-xs text-fg-muted">{t("restNeutral")}</p>{entry.data.kind!=="REST"&&entry.data.kind!=="SKIP"?<RuntimeField label={t("correctedValue")}><Input inputMode="decimal" value={value} onChange={e=>setValue(e.target.value)}/><Button disabled={correction.isPending||!habit.data||entry.data.state!=="RECORDED"} onClick={()=>correction.mutate(false)}>{t("save")}</Button></RuntimeField>:null}<Button variant="secondary" disabled={correction.isPending||!habit.data||entry.data.state!=="RECORDED"} onClick={()=>{if(window.confirm(t("voidEntryHelp")))correction.mutate(true);}}>{t("voidEntry")}</Button>{correction.error?<RuntimeError error={correction.error} retry={()=>{void habit.refetch();void entry.refetch();}}/>:null}</section>:null}
    {history.error?<RuntimeError error={history.error} retry={()=>void history.refetch()}/>:history.data?.pages.flatMap(p=>p.items).map(e=><p key={e.revisionId} className="text-xs text-fg-muted">{t("revision",{number:format.number(e.revision)})} · {t(`entryKinds.${e.kind}`)} · {e.value===null?t("none"):convertDigits(e.value,digits)}</p>)}{history.hasNextPage?<Button disabled={history.isFetchingNextPage} onClick={()=>void history.fetchNextPage()}>{t("more")}</Button>:null}
  </>:null}</ProductCard>;
}
