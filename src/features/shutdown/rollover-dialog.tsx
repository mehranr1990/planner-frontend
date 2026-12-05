"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { ApiHttpError } from "@/api/errors";
import type { Task } from "@/data/domain";
import { useRepositories } from "@/data/provider";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";

export function RolloverDialog({fromDate,groups,tasks,onClose,onComplete}:{fromDate:string;groups:{toDate:string;ids:string[]}[];tasks:readonly Task[];onClose():void;onComplete(ids:readonly string[],revisions:Readonly<Record<string,number>>):Promise<void>}){
  const [revisions,setRevisions]=useState<Record<string,number>>({});
  const t=useTranslations("Personal.runtime");const[index,setIndex]=useState(0);const[applied,setApplied]=useState<string[]>([]);const group=groups[index];
  return <Dialog open onOpenChange={open=>{if(!open)onClose();}}><DialogContent title={t("rolloverPreview")} size="lg">{group?<RolloverGroup key={index} fromDate={fromDate} toDate={group.toDate} ids={group.ids} tasks={tasks} onDone={(ids,currentRevisions)=>{const next=[...applied,...ids];const nextRevisions={...revisions,...currentRevisions};setRevisions(nextRevisions);setApplied(next);if(index+1===groups.length)void onComplete(next,nextRevisions);else setIndex(i=>i+1);}}/>:null}</DialogContent></Dialog>;
}

function RolloverGroup({fromDate,toDate,ids,tasks,onDone}:{fromDate:string;toDate:string;ids:readonly string[];tasks:readonly Task[];onDone(ids:string[],revisions:Record<string,number>):void}){
  const t=useTranslations("Personal.runtime");const format=useTasksFormat();const {personalGap:api,invalidatePlanning}=useRepositories();const client=useQueryClient();const key=useCommandKey();
  const [selected,setSelected]=useState<Set<string>>(new Set());const[seen,setSeen]=useState("");
  const preview=useQuery({queryKey:["rollover-preview",fromDate,toDate],queryFn:()=>api!.rollover.createPlanningRolloverPreview({body:{fromDate,toDate}}),retry:false,staleTime:0});
  const fingerprint=preview.data?JSON.stringify(preview.data):"";
  if(fingerprint&&seen!==fingerprint){setSeen(fingerprint);setSelected(new Set(preview.data!.items.filter(item=>ids.includes(item.taskId)&&item.disposition==="READY"&&item.taskRevision!==null).map(item=>item.taskId)));}
  const prepare=useMutation({mutationFn:async()=>{
    let plan;
    try {plan=await api!.planning.getDaysByDate({path:{date:fromDate}});}catch(error){if(!(error instanceof ApiHttpError&&error.status===404))throw error;plan=await api!.planning.createDaysByDate({path:{date:fromDate},body:{}});}
    for(const id of ids){const task=await api!.taskRecords.getById({path:{id}});const current=plan.items.find(item=>item.taskId===id);if(current&&current.selectedTaskRevision===task.revision)continue;plan=await api!.planning.setDaysByDateItemsByTaskId({path:{date:fromDate,taskId:id},header:{"If-Match":`"${plan.revision}"`},body:{taskRevision:task.revision,plannedMinutes:tasks.find(t=>t.id===id)?.durationMinutes??null}});}
  },onSuccess:async()=>{invalidatePlanning?.();await client.invalidateQueries({queryKey:["rollover-preview",fromDate,toDate]});},retry:false});
  const commit=useMutation({mutationFn:async()=>{
    const p=preview.data!;const items=p.items.filter(item=>selected.has(item.taskId)&&ids.includes(item.taskId)&&item.taskRevision!==null).map(item=>({taskId:item.taskId,taskRevision:item.taskRevision!,itemRevision:item.itemRevision}));
    const body={fromDate,toDate,sourceRevision:p.sourceRevision,targetRevision:p.targetRevision,settingsRevision:p.settingsRevision,mode:"MOVE" as const,items};
    return api!.rollover.createPlanningRolloverCommit({header:{"Idempotency-Key":key(body)},body});
  },onSuccess:async()=>{invalidatePlanning?.();await Promise.all([["plans"],["plan"],["tasks"],["blocks"]].map(queryKey=>client.invalidateQueries({queryKey})));},retry:false});
  const names=(id:string)=>tasks.find(task=>task.id===id)?.title??t("unavailableTask");
  const busy=prepare.isPending||commit.isPending;
  const missing=ids.filter(id=>!preview.data?.items.some(item=>item.taskId===id));
  return <div className="flex flex-col gap-3"><p className="text-sm font-bold">{format.dateHeader(fromDate)} → {format.dateHeader(toDate)}</p><p className="text-sm text-fg-muted">{t("rolloverHelp")}</p>
    {preview.isPending?<LoadingState/>:preview.error?<RuntimeError error={preview.error} retry={()=>void preview.refetch()}/>:<><p className="text-sm">{t("rolloverDestinationImpact",{count:format.number(selected.size)})}</p><ul className="flex flex-col gap-2">{preview.data?.items.filter(item=>ids.includes(item.taskId)).map(item=><li key={item.taskId} className="flex items-center gap-2 rounded-xl bg-raised p-3"><Checkbox checked={selected.has(item.taskId)} disabled={busy||!!commit.data||item.disposition!=="READY"||item.taskRevision===null} aria-label={names(item.taskId)} onCheckedChange={on=>setSelected(current=>{const next=new Set(current);if(on)next.add(item.taskId);else next.delete(item.taskId);return next;})}/><span className="min-w-0 flex-1"><bdi dir="auto">{names(item.taskId)}</bdi><span className="block text-xs text-fg-muted">{t(`rolloverReasons.${item.disposition}`)}{item.plannedMinutes===null?null:` · ${format.duration(item.plannedMinutes)}`}</span></span></li>)}</ul></>}
    {missing.length&&!commit.data?<><p className="text-sm text-warning-text">{t("rolloverMissingPlan")}</p><ul>{missing.map(id=><li key={id}><bdi dir="auto">{names(id)}</bdi></li>)}</ul><Button variant="secondary" disabled={busy} onClick={()=>prepare.mutate()}>{t("includeSourcePlan")}</Button></>:null}
    {prepare.error?<RuntimeError error={prepare.error} retry={()=>void preview.refetch()}/>:null}
    {commit.error?<><RuntimeError error={commit.error}/><Button variant="secondary" disabled={busy} onClick={()=>{commit.reset();void preview.refetch();}}>{t("refreshRolloverPreview")}</Button></>:null}
    {commit.data?<><ul className="flex flex-col gap-1">{commit.data.items.map(item=><li key={item.taskId} className="text-sm"><bdi dir="auto">{names(item.taskId)}</bdi> · {t(`rolloverOutcomes.${item.outcome}`)}{item.reason?` · ${t(`rolloverReasons.${item.reason}`)}`:null}</li>)}</ul><Button disabled={busy} onClick={()=>{const ids=commit.data!.items.filter(item=>item.outcome==="APPLIED").map(item=>item.taskId);onDone(ids,Object.fromEntries(preview.data!.items.filter(item=>ids.includes(item.taskId)&&item.taskRevision!==null).map(item=>[item.taskId,item.taskRevision!])));}}>{t("continueShutdown")}</Button></>:<Button disabled={busy||!preview.data||selected.size===0} onClick={()=>{if(window.confirm(t("confirmRollover")))commit.mutate();}}>{t("commitRollover")}</Button>}
    {!commit.data ? <Button variant="ghost" disabled={busy} onClick={()=>onDone([],{} )}>{t("keepOnSource")}</Button> : null}
  </div>;
}
