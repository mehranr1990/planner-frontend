"use client";
import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { RequestBody, ResponseData } from "@/api/client";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { usePlannerSettings } from "@/features/planner-settings/use-planner-settings";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { ApiHttpError } from "@/api/errors";
import { TimeRecords } from "./time-records";

type Session=ResponseData<"/api/v1/focus/sessions/{id}","get">;
type Action=RequestBody<"/api/v1/focus/sessions/{id}/recovery","post">["action"];
export function FocusRecords(){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const[open,setOpen]=useState(false);const[id,setId]=useState("");
 const list=useInfiniteQuery({queryKey:["focus-records"],enabled:!!api&&open,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.focus.getAll({query:{limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false,refetchOnWindowFocus:true});
 if(!api)return null;
 return <ProductCard className="gap-4"><Button variant="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("focusRecords")}</Button>{open?<><p className="text-sm text-fg-muted">{t("focusRecordsHelp")}</p><CreateServerSession onCreated={setId}/>{list.isPending?<LoadingState/>:list.error?<RuntimeError error={list.error} retry={()=>void list.refetch()}/>:list.data?.pages.flatMap(p=>p.items).length===0?<p>{t("empty")}</p>:<ul className="flex flex-wrap gap-2">{list.data?.pages.flatMap(p=>p.items).map(s=><li key={s.id}><Button variant="secondary" onClick={()=>setId(s.id)}><bdi>{s.title}</bdi> · {t(`focusStates.${s.state}`)}</Button></li>)}</ul>}{list.hasNextPage?<Button disabled={list.isFetchingNextPage} onClick={()=>void list.fetchNextPage()}>{t("more")}</Button>:null}{id?<SessionDetail key={id} id={id}/>:null}<TimeRecords/></>:null}</ProductCard>;
}
function CreateServerSession({onCreated}:{onCreated(id:string):void}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const key=useCommandKey();const settings=usePlannerSettings();const[open,setOpen]=useState(false);const[title,setTitle]=useState("");const[mode,setMode]=useState<"STOPWATCH"|"POMODORO">("STOPWATCH");
 const create=useMutation({mutationFn:()=>{const f=settings.focus;const body={title:title.trim(),mode,timezone:getPlannerTimeZone(),recoverable:true,...(mode==="POMODORO"?{pomodoro:{workMinutes:f.focusMinutes,shortBreakMinutes:f.shortBreakMinutes,longBreakMinutes:f.longBreakMinutes,longBreakEvery:f.cyclesBeforeLongBreak,workIntervals:f.cyclesBeforeLongBreak}}:{})};return api!.focus.create({body,header:{"Idempotency-Key":key(body)}});},onSuccess:async s=>{onCreated(s.id);setOpen(false);setTitle("");await client.invalidateQueries({queryKey:["focus-records"]});},retry:false});
 return <><Button variant="secondary" onClick={()=>setOpen(v=>!v)}>{t("newServerSession")}</Button>{open?<form method="post" className="flex flex-col gap-2" onSubmit={e=>{e.preventDefault();create.mutate();}}><RuntimeField label={t("title")}><Input required maxLength={300} value={title} onChange={e=>setTitle(e.target.value)}/></RuntimeField><RuntimeField label={t("timerMode")}><Select value={mode} onValueChange={v=>setMode(v as typeof mode)}><SelectItem value="STOPWATCH">{t("stopwatch")}</SelectItem><SelectItem value="POMODORO">{t("pomodoro")}</SelectItem></Select></RuntimeField>{mode==="POMODORO"?<p className="text-xs text-fg-muted">{t("pomodoroSettingsHelp")}</p>:null}<Button type="submit" disabled={create.isPending||!title.trim()}>{t("create")}</Button>{create.error?<RuntimeError error={create.error}/>:null}</form>:null}</>;
}
function SessionDetail({id}:{id:string}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const key=useCommandKey();const format=useTasksFormat();const[title,setTitle]=useState("");
 const q=useQuery({queryKey:["focus-session-record",id],queryFn:({signal})=>api!.focus.getById({path:{id},signal}),retry:false,refetchInterval:15000});
 const history=useInfiniteQuery({queryKey:["focus-session-history",id],initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.focus.getByIdHistory({path:{id},query:{limit:"25",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false});
 const refresh=async(next?:Session)=>{if(next)client.setQueryData(["focus-session-record",id],next);await Promise.all([["focus-records"],["focus-session-history",id],["time-records"],["plan"],["tasks"]].map(queryKey=>client.invalidateQueries({queryKey})));};
 const pendingCommand=useRef<{action:Action;revision:number;recoverable:boolean;key:string}|null>(null);
 const command=useMutation({mutationFn:async(action:Action)=>{
   const intent=pendingCommand.current??{action,revision:q.data!.revision,recoverable:!!q.data!.recovery,key:key({id,revision:q.data!.revision,action})};
   pendingCommand.current=intent;
   const header={"If-Match":`"${intent.revision}"`,"Idempotency-Key":intent.key};
   if(intent.recoverable)return api!.focus.createByIdRecovery({path:{id},header,body:{action:intent.action,...(intent.action==="EXTEND"?{minutes:5}:{})}});
   const init={path:{id},header,body:{}};
   if(intent.action==="START")return api!.focus.createByIdStart(init);
   if(intent.action==="PAUSE")return api!.focus.createByIdPause(init);
   if(intent.action==="RESUME")return api!.focus.createByIdResume(init);
   if(intent.action==="FINISH")return api!.focus.createByIdFinish(init);
   if(intent.action==="STOP")return api!.focus.createByIdStop(init);
   throw new Error("unsupported legacy action");
 },onSuccess:async next=>{pendingCommand.current=null;key.reset();await refresh(next);},onError:error=>{if(error instanceof ApiHttpError&&error.status>=400&&error.status<500){pendingCommand.current=null;key.reset();}},retry:false});
 const edit=useMutation({mutationFn:()=>api!.focus.updateById({path:{id},header:{"If-Match":`"${q.data!.revision}"`},body:{title:title.trim()}}),onSuccess:refresh,retry:false});
 const mutate=command.mutate;const s=q.data;const revision=s?.revision;const running=s?.state==="RUNNING"&&!!s.recovery&&s.recoveryState!=="INTERRUPTED"&&!command.isError;
 useEffect(()=>{if(!running)return;const timer=window.setInterval(()=>{if(!command.isPending)mutate("HEARTBEAT");},30000);return()=>window.clearInterval(timer);},[running,revision,mutate,command.isPending]);
 if(q.isPending)return <LoadingState/>;if(q.error)return <RuntimeError error={q.error} retry={()=>void q.refetch()}/>;if(!s)return null;
 const terminal=s.state==="FINISHED"||s.state==="ABANDONED";const interrupted=s.recoveryState==="INTERRUPTED";const busy=command.isPending||edit.isPending;
 const actions:Action[]=terminal?[]:interrupted?["RECOVER"]:[...(s.state==="IDLE"?["START"]as Action[]:[]),...(s.state==="RUNNING"?["PAUSE"]as Action[]:[]),...(s.state==="PAUSED"&&s.phase!=="READY_TO_FINISH"?["RESUME"]as Action[]:[]),...(s.state!=="IDLE"&&(s.mode==="STOPWATCH"||s.phase==="READY_TO_FINISH")?["FINISH"]as Action[]:[]),"STOP",...(s.recovery?["DISCARD"]as Action[]:[]),...(s.recovery&&s.mode==="POMODORO"&&s.phase==="WORK"?["EXTEND"]as Action[]:[])];
 return <section className="flex flex-col gap-3 rounded-xl bg-raised p-3"><h3 className="type-h3" dir="auto">{s.title}</h3><p>{t(s.recovery?"recoverableSession":"legacySession")} · {t(`focusStates.${s.state}`)}</p><dl className="grid grid-cols-2 gap-3 text-sm">{(["workMs","breakMs","activeMs"]as const).map(f=><div key={f}><dt>{t(f)}</dt><dd>{s[f]==null?t("none"):format.duration(Math.floor(s[f]/60000))}</dd></div>)}</dl>{interrupted?<p role="status">{t("focusInterrupted")}</p>:null}{s.recovery?<p className="text-xs text-fg-muted">{t("focusAccountingHelp")}</p>:null}<div className="flex flex-wrap gap-2">{actions.map(action=><Button key={action} disabled={busy||command.isError} variant={action==="DISCARD"?"outline":"secondary"} onClick={()=>{if((action==="STOP"||action==="DISCARD")&&!window.confirm(t(action==="DISCARD"?"discardSessionHelp":"stopSessionHelp")))return;command.mutate(action);}}>{t(`focusActions.${action}`)}</Button>)}</div>{s.state==="IDLE"?<form method="post" className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();edit.mutate();}}><Input aria-label={t("title")} placeholder={s.title} value={title} maxLength={300} onChange={e=>setTitle(e.target.value)}/><Button type="submit" disabled={busy||!title.trim()}>{t("save")}</Button></form>:null}{command.isError&&command.variables&&!(command.error instanceof ApiHttpError&&command.error.status>=400&&command.error.status<500)?<Button variant="secondary" disabled={busy} onClick={()=>command.mutate(command.variables!)}>{t("retrySameCommand")}</Button>:null}{command.error||edit.error?<RuntimeError error={command.error??edit.error} retry={async()=>{const result=await q.refetch();if(result.isSuccess){pendingCommand.current=null;key.reset();command.reset();edit.reset();}}}/>:null}<h4 className="font-bold">{t("history")}</h4>{history.error?<RuntimeError error={history.error} retry={()=>void history.refetch()}/>:history.data?.pages.flatMap(p=>p.items).map(h=><p key={h.revisionId} className="text-sm">{t("revision",{number:format.number(h.revision)})} · {t(`focusStates.${h.state}`)} · {format.duration(Math.floor(h.elapsedMs/60000))}</p>)}{history.hasNextPage?<Button disabled={history.isFetchingNextPage} onClick={()=>void history.fetchNextPage()}>{t("more")}</Button>:null}</section>;
}
