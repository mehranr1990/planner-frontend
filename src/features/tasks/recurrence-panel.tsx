"use client";
import { useEffectiveConfiguration } from "@/features/personal/use-effective-configuration";
import Link from "next/link";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { usePanelServices } from "@/features/personal-runtime/panel-services";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import { EmptyState, LoadingState } from "@/components/feedback/state-views";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { useTasksFormat } from "./ui/use-tasks-format";
import { taskDetailHref } from "@/features/personal/routes";
import { DatePicker } from "@/components/ui/date-picker";
import { Switch } from "@/components/ui/switch";
import { dayToLocalDate,localDateToDay } from "@/lib/dates/clock-time";
import { getPlannerToday } from "@/data/clock";
import type { ResponseData } from "@/api/client";

export function RecurrencePanel({initialSeriesId,initialOccurrenceId}:{initialSeriesId?:string;initialOccurrenceId?:string}={}) {
  const t = useTranslations("Personal.runtime");
  const api = usePanelServices();
  const client = useQueryClient();const config=useEffectiveConfiguration();
  const format = useTasksFormat();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState(initialSeriesId??"");
  const [occurrenceId, setOccurrenceId] = useState(initialOccurrenceId??"");
  const series = useInfiniteQuery({ queryKey: ["recurrence-management", "list"], enabled: !!api && open, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.recurrence.getAll({ query: { limit: "100", cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const detail = useQuery({ queryKey: ["recurrence-management", id], enabled: !!api && open && !!id, queryFn: ({ signal }) => api!.recurrence.getById({ path: { id }, signal }), retry: false });
  const occurrences = useInfiniteQuery({ queryKey: ["recurrence-management", id, "occurrences"], enabled: !!api && open && !!id, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.recurrence.getByIdOccurrences({ path: { id }, query: { limit: "100", cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const occurrence = useQuery({ queryKey: ["recurrence-management", "occurrence", occurrenceId], enabled: !!api && open && !!occurrenceId, queryFn: ({ signal }) => api!.occurrences.getById({ path: { id: occurrenceId }, signal }), retry: false });
  const action = useMutation({ mutationFn: async (kind: "series" | "complete" | "skip" | "cancel") => {
    if(!config.tasksEnabled)throw new Error("FEATURE_DISABLED");
    if (kind === "series") return api!.recurrence.removeById({ path: { id }, header: { "If-Match": `"${detail.data!.revision}"` } });
    const item = occurrence.data!;
    const task = item.taskId ? await api!.taskRecords.getById({ path: { id: item.taskId } }) : undefined;
    if (!task) throw new Error("Occurrence has no task");
    const init = { path: { id: item.id }, header: { "If-Match": `"${item.revision}"` }, body: { taskRevision: task.revision } };
    if (kind === "complete") {
      if (!task) throw new Error("Occurrence has no task");
      return api!.occurrences.createByIdComplete({ ...init, body: { taskRevision: task.revision } });
    }
    return kind === "skip" ? api!.occurrences.createByIdSkip(init) : api!.occurrences.createByIdCancel(init);
  }, onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ["recurrence-management"] }), client.invalidateQueries({ queryKey: ["tasks"] }), client.invalidateQueries({ queryKey: ["blocks"] })]), retry: false });
  if (!api) return null;
  return <ProductCard className="mt-4 gap-3"><Button variant="secondary" aria-expanded={open} onClick={() => setOpen(v => !v)}>{t("recurringTasks")}</Button>{open ? <>
    {series.isPending ? <LoadingState /> : series.error ? <RuntimeError error={series.error} retry={() => void series.refetch()} /> : !series.data?.pages.some(p => p.items.length) ? <EmptyState title={t("noSeries")} description={null} /> : <Select aria-label={t("series")} value={id} onValueChange={value => { setId(value); setOccurrenceId(""); action.reset(); }}>{series.data.pages.flatMap(p => p.items).map(s => <SelectItem key={s.id} value={s.id}>{format.dayMonth(s.definition.startDate)} · {format.clock(s.definition.localTime)}</SelectItem>)}</Select>}
    {series.hasNextPage ? <Button onClick={() => void series.fetchNextPage()} disabled={series.isFetchingNextPage}>{t("more")}</Button> : null}
    {detail.error ? <RuntimeError error={detail.error} retry={() => void detail.refetch()} /> : detail.data ? <><Link className="text-sm underline" href={taskDetailHref(detail.data.masterTaskId)}>{t("seriesTask")}</Link><p className="text-sm text-fg-muted">{detail.data.definition.timezone} · {format.clock(detail.data.definition.localTime)}</p><Button variant="secondary" disabled={!config.tasksEnabled||action.isPending || !!detail.data.retiredAt} onClick={() => { if (window.confirm(t("cancelSeriesHelp"))) action.mutate("series"); }}>{t("cancelSeries")}</Button></> : null}
    {detail.data&&!detail.data.retiredAt?<SeriesWindow key={id} series={detail.data}/>:null}{occurrences.error ? <RuntimeError error={occurrences.error} retry={() => void occurrences.refetch()} /> : <ul className="flex flex-wrap gap-2">{occurrences.data?.pages.flatMap(p => p.items).map(o => <li key={o.id}><Button variant="secondary" aria-pressed={occurrenceId === o.id} onClick={() => { setOccurrenceId(o.id); action.reset(); }}>{format.dayMonth(o.localDate)}</Button></li>)}</ul>}
    {occurrences.hasNextPage ? <Button disabled={occurrences.isFetchingNextPage} onClick={() => void occurrences.fetchNextPage()}>{t("more")}</Button> : null}
    {occurrence.error ? <RuntimeError error={occurrence.error} retry={() => void occurrence.refetch()} /> : occurrence.data ? <div className="flex flex-wrap gap-2"><p className="w-full text-sm text-fg-muted">{t("thisOccurrence")} · {t(`occurrenceStates.${occurrence.data.state}`)}</p>{occurrence.data.taskId ? <Button asChild variant="secondary"><Link href={taskDetailHref(occurrence.data.taskId)}>{t("openTask")}</Link></Button> : null}{(["complete", "skip", "cancel"] as const).map(kind => <Button key={kind} variant="secondary" disabled={action.isPending || occurrence.data?.state !== "PENDING" || (kind === "complete" && !occurrence.data.taskId)} onClick={() => action.mutate(kind)}>{t(kind)}</Button>)}</div> : null}
    {action.error ? <RuntimeError error={action.error} retry={() => { void detail.refetch(); void occurrence.refetch(); }} /> : null}
  </> : null}</ProductCard>;
}

function SeriesWindow({series}:{series:ResponseData<"/api/v1/task-recurrences/{id}","get">}){
 const t=useTranslations("Personal.runtime");const api=usePanelServices();const client=useQueryClient();const config=useEffectiveConfiguration();const[bounded,setBounded]=useState(!!series.definition.endDate);const[day,setDay]=useState(series.definition.endDate??getPlannerToday());
 const save=useMutation({mutationFn:()=>{if(!config.tasksEnabled)throw new Error("FEATURE_DISABLED");return api!.recurrence.updateById({path:{id:series.id},header:{"If-Match":`"${series.revision}"`},body:{scope:"ENTIRE_SERIES",definition:{...series.definition,endDate:bounded?day:null}}});},onSuccess:()=>Promise.all([["recurrence-management"],["tasks"],["blocks"]].map(queryKey=>client.invalidateQueries({queryKey}))),retry:false});
 return <section className="flex flex-col gap-2"><Switch label={t("seriesEndDate")} checked={bounded} onCheckedChange={setBounded}/>{bounded?<DatePicker value={dayToLocalDate(day)} onValueChange={d=>setDay(localDateToDay(d))}/>:null}<Button variant="secondary" disabled={!config.tasksEnabled||save.isPending||(bounded&&day<series.definition.startDate)} onClick={()=>{if(window.confirm(t("editTaskSeriesHelp")))save.mutate();}}>{t("saveEntireSeries")}</Button>{save.error?<RuntimeError error={save.error} retry={()=>void client.invalidateQueries({queryKey:["recurrence-management",series.id]})}/>:null}{save.isSuccess?<p role="status">{t("saved")}</p>:null}</section>;
}
