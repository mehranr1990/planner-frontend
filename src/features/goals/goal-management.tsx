"use client";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DatePicker } from "@/components/ui/date-picker";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { addDaysToDay, dayToLocalDate, localDateToDay, dayOfInstant } from "@/lib/dates/clock-time";
import { getPlannerToday } from "@/data/clock";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";

type Kind = "milestones" | "metrics" | "tasks" | "habits";
type Row = { id: string; title: string; weight: string; contributes: boolean; unit?: string; baseline?: string; target?: string; current?: string; sourceId?: string; from?: string; to?: string; targetDate?: string | null };
const empty = (): Row => ({ id: "new", title: "", weight: "1", contributes: false, unit: "", baseline: "0", target: "", current: "0", from: getPlannerToday(), to: addDaysToDay(getPlannerToday(), 30), targetDate: null });

export function GoalManagement({ id }: { id: string }) {
  const t = useTranslations("Personal.runtime");
  const { personalGap: api } = useRepositories();
  const format = useTasksFormat();
  const client = useQueryClient();
  const key = useCommandKey();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("milestones");
  const [draft, setDraft] = useState<Row>(empty);
  const [reflection, setReflection] = useState("");
  const goal = useQuery({ queryKey: ["goal-management", id, "detail"], enabled: !!api && open, queryFn: ({ signal }) => api!.goals.getById({ path: { id }, signal }), retry: false });
  const tasks = useInfiniteQuery({ queryKey: ["goal-management", "task-catalog"], enabled: !!api && open && kind === "tasks", initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.taskRecords.getAll({ query: { limit: "100", cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const habits = useInfiniteQuery({ queryKey: ["goal-management", "habit-catalog"], enabled: !!api && open && kind === "habits", initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.habits.getAll({ query: { limit: "100", cursor: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false });
  const rows = useQuery({ queryKey: ["goal-management", id, kind], enabled: !!api && open, queryFn: async ({ signal }): Promise<Row[]> => {
    const init = { path: { id }, signal };
    if(kind === "milestones") return (await api!.goals.getByIdMilestones(init)).items.map(r => ({ ...r, title:r.title }));
    if(kind === "metrics") return (await api!.goals.getByIdMetrics(init)).items.map(r => ({ ...r, title:r.title }));
    if(kind === "tasks") return (await api!.goals.getByIdLinksTasks(init)).items.map(r => ({ ...r, title:"", sourceId:r.taskId }));
    return (await api!.goals.getByIdLinksHabits(init)).items.map(r => ({ ...r, title:"", sourceId:r.habitId }));
  }, retry:false });
  const reviews = useInfiniteQuery({ queryKey: ["goal-management", id, "reviews"], enabled: !!api && open, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.goals.getByIdReviews({ path:{id},query:{limit:"25",cursor:pageParam},signal }), getNextPageParam:p=>p.nextCursor??undefined,retry:false });
  const history = useInfiniteQuery({ queryKey: ["goal-management", id, "target-history"], enabled: !!api && open, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.goals.getByIdTargetHistory({ path:{id},query:{limit:"25",cursor:pageParam},signal }), getNextPageParam:p=>p.nextCursor??undefined,retry:false });
  const catalog = kind === "tasks" ? tasks.data?.pages.flatMap(p=>p.items).map(r=>({id:r.id,title:r.title,revision:r.revision})) ?? [] : habits.data?.pages.flatMap(p=>p.items).map(r=>({id:r.id,title:r.title,revision:r.revision})) ?? [];
  const refresh = () => Promise.all([client.invalidateQueries({queryKey:["goal-management",id]}),client.invalidateQueries({queryKey:["goals"]}),client.invalidateQueries({queryKey:["tasks"]})]);
  const save = useMutation({ mutationFn: async (remove:boolean) => {
    const header={"If-Match":`"${goal.data!.revision}"`}; const path={id,childId:draft.id};
    const weight={weight:draft.weight,contributes:draft.contributes};
    const commandHeader={...header,"Idempotency-Key":key({id,kind,draft})};
    if(kind === "milestones") {if(remove)return api!.goals.removeByIdMilestonesByChildId({path,header,body:{}});const body={title:draft.title.trim(),targetDate:draft.targetDate,...weight};return draft.id === "new" ? api!.goals.createByIdMilestones({path:{id},header:commandHeader,body}) : api!.goals.updateByIdMilestonesByChildId({path,header,body});}
    if(kind === "metrics") {if(remove)return api!.goals.removeByIdMetricsByChildId({path,header,body:{}});const body={title:draft.title.trim(),unit:draft.unit!,baseline:draft.baseline!,target:draft.target!,current:draft.current!,...weight};return draft.id === "new" ? api!.goals.createByIdMetrics({path:{id},header:commandHeader,body}) : api!.goals.updateByIdMetricsByChildId({path,header,body});}
    const source=catalog.find(r=>r.id===draft.sourceId);
    if(kind === "tasks") {if(remove)return api!.goals.removeByIdLinksTasksByChildId({path,header,body:{}});if(draft.id !== "new")return api!.goals.updateByIdLinksTasksByChildId({path,header,body:weight});if(!source)throw new Error("Task required");return api!.goals.createByIdLinksTasks({path:{id},header:commandHeader,body:{taskId:source.id,sourceRevision:source.revision,...weight}});}
    if(remove)return api!.goals.removeByIdLinksHabitsByChildId({path,header,body:{}});
    const range={from:draft.from!,to:draft.to!,...weight};
    if(draft.id!=="new")return api!.goals.updateByIdLinksHabitsByChildId({path,header,body:range});
    if(!source)throw new Error("Habit required");return api!.goals.createByIdLinksHabits({path:{id},header:commandHeader,body:{habitId:source.id,sourceRevision:source.revision,...range}});
  },onSuccess:async()=>{setDraft(empty());await refresh();},retry:false});
  const review = useMutation({mutationFn:()=>api!.goals.createByIdReviews({path:{id},header:{"If-Match":`"${goal.data!.revision}"`,"Idempotency-Key":key({id,reflection})},body:{reflection:reflection.trim()}}),onSuccess:async()=>{setReflection("");await refresh();},retry:false});
  const progress = useMutation({mutationFn:()=>api!.goals.createByIdProgress({path:{id},header:{"If-Match":`"${goal.data!.revision}"`,"Idempotency-Key":key({id,revision:goal.data!.revision,action:"snapshot"})},body:{}}),onSuccess:refresh,retry:false});
  if(!api)return null;
  const busy=save.isPending||review.isPending||progress.isPending;
  return <ProductCard className="gap-3"><Button variant="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("goalManagement")}</Button>{open?<>
    {goal.isPending?<LoadingState/>:goal.error?<RuntimeError error={goal.error} retry={()=>void goal.refetch()}/>:<>
      <Button variant="secondary" disabled={busy} onClick={()=>progress.mutate()}>{t("recordProgress")}</Button>
      {progress.error?<RuntimeError error={progress.error} retry={()=>void goal.refetch()}/>:null}
      <Select aria-label={t("goalPart")} value={kind} onValueChange={v=>{setKind(v as Kind);setDraft(empty());save.reset();}}>{(["milestones","metrics","tasks","habits"]as const).map(v=><SelectItem key={v} value={v}>{t(v)}</SelectItem>)}</Select>
      {rows.isPending?<LoadingState/>:rows.error?<RuntimeError error={rows.error} retry={()=>void rows.refetch()}/>:<ul className="flex flex-wrap gap-2">{rows.data?.map(r=><li key={r.id}><Button variant="secondary" aria-pressed={draft.id===r.id} onClick={()=>{setDraft({...empty(),...r});save.reset();}}><bdi dir="auto">{r.title||catalog.find(c=>c.id===r.sourceId)?.title||t("linkedItem")}</bdi></Button></li>)}</ul>}
      <Button variant="secondary" onClick={()=>setDraft(empty())}>{t("newItem")}</Button>
      <form method="post" onSubmit={e=>{e.preventDefault();if(!busy)save.mutate(false);}} className="flex flex-col gap-3">
        {kind==="milestones"||kind==="metrics"?<RuntimeField label={t("title")}><Input required value={draft.title} maxLength={300} onChange={e=>setDraft(d=>({...d,title:e.target.value}))}/></RuntimeField>:<><Select aria-label={t("linkedItem")} value={draft.sourceId??""} disabled={draft.id!=="new"} onValueChange={sourceId=>setDraft(d=>({...d,sourceId}))}>{catalog.map(c=><SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>)}</Select>{tasks.error||habits.error?<RuntimeError error={tasks.error??habits.error}/>:null}{(kind==="tasks"?tasks:habits).hasNextPage?<Button disabled={(kind==="tasks"?tasks:habits).isFetchingNextPage} onClick={()=>void(kind==="tasks"?tasks:habits).fetchNextPage()}>{t("more")}</Button>:null}</>}
        {kind==="milestones"?<DatePicker value={draft.targetDate?dayToLocalDate(draft.targetDate):null} onValueChange={d=>setDraft(v=>({...v,targetDate:localDateToDay(d)}))}/>:null}
        {kind==="metrics"?(["unit","baseline","target","current"]as const).map(field=><RuntimeField key={field} label={t(field)}><Input value={draft[field]??""} required inputMode={field==="unit"?"text":"decimal"} onChange={e=>setDraft(d=>({...d,[field]:e.target.value}))}/></RuntimeField>):null}
        {kind==="habits"?<><RuntimeField label={t("from")}><DatePicker value={dayToLocalDate(draft.from!)} onValueChange={d=>setDraft(v=>({...v,from:localDateToDay(d)}))}/></RuntimeField><RuntimeField label={t("to")}><DatePicker value={dayToLocalDate(draft.to!)} onValueChange={d=>setDraft(v=>({...v,to:localDateToDay(d)}))}/></RuntimeField></>:null}
        <Switch label={t("contributes")} checked={draft.contributes} onCheckedChange={contributes=>setDraft(d=>({...d,contributes}))}/><RuntimeField label={t("weight")}><Input inputMode="decimal" required value={draft.weight} onChange={e=>setDraft(d=>({...d,weight:e.target.value}))}/></RuntimeField>
        <div className="flex gap-2"><Button type="submit" disabled={busy}>{t("save")}</Button>{draft.id!=="new"?<Button variant="secondary" disabled={busy} onClick={()=>{if(window.confirm(t("removeGoalPartHelp")))save.mutate(true);}}>{t("remove")}</Button>:null}</div>
        {save.error?<RuntimeError error={save.error} retry={()=>void refresh()}/>:null}
      </form>
      <form method="post" onSubmit={e=>{e.preventDefault();if(!busy&&reflection.trim())review.mutate();}} className="flex flex-col gap-2"><RuntimeField label={t("goalReview")}><Textarea required value={reflection} maxLength={10000} onChange={e=>setReflection(e.target.value)}/></RuntimeField><Button type="submit" disabled={busy||!reflection.trim()}>{t("saveReview")}</Button>{review.error?<RuntimeError error={review.error} retry={()=>void goal.refetch()}/>:null}</form>
    </>}
    <h3 className="type-h3">{t("goalReviews")}</h3>{reviews.error?<RuntimeError error={reviews.error} retry={()=>void reviews.refetch()}/>:reviews.data?.pages.flatMap(p=>p.items).map(r=><p key={r.id} dir="auto" className="whitespace-pre-wrap break-words rounded-xl bg-raised p-3 text-sm">{r.reflection??t("progressSnapshot")}</p>)}{reviews.hasNextPage?<Button disabled={reviews.isFetchingNextPage} onClick={()=>void reviews.fetchNextPage()}>{t("more")}</Button>:null}
    <h3 className="type-h3">{t("targetHistory")}</h3>{history.error?<RuntimeError error={history.error} retry={()=>void history.refetch()}/>:history.data?.pages.flatMap(p=>p.items).map(r=><p key={r.id} dir="auto" className="rounded-xl bg-raised p-3 text-sm">{format.dateHeader(dayOfInstant(r.recordedAt))} · {r.targetText??t("clearedTarget")}</p>)}{history.hasNextPage?<Button disabled={history.isFetchingNextPage} onClick={()=>void history.fetchNextPage()}>{t("more")}</Button>:null}
  </>:null}</ProductCard>;
}
