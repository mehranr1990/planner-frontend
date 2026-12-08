"use client";
import { useSearchParams } from "next/navigation";
import { integrationStateKey } from "@/features/personal/integration-copy";
import { CanonicalSourceAction } from "./source-action";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/shell/page-header";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { DatePicker } from "@/components/ui/date-picker";
import { Checkbox } from "@/components/ui/checkbox";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField } from "@/features/personal-runtime/runtime-ui";
import { useRepositories } from "@/data/provider";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay, dayToLocalDate, localDateToDay } from "@/lib/dates/clock-time";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";
import { RESOURCE_KINDS, RESOURCE_TYPES, SOURCE_KINDS, uniqueWorkItems, workIdentity, type WorkItem, type WorkQuery } from "./aggregate-model";
import { useUnifiedWork, useUnifiedWorkload } from "./aggregate-queries";

export function WorkResourceList({items}:{items:WorkItem[]}) {
  const t=useTranslations("Personal.integration");const f=useTasksFormat();
  return <ul className="flex min-w-0 flex-col gap-3">{uniqueWorkItems(items).map(item=>{return <li key={workIdentity(item)} className="flex min-w-0 flex-col gap-2 rounded-row bg-raised p-3">
    <p className="text-xs font-semibold text-fg-muted">{t(`contexts.${item.source.kind}`)} · {t(`resources.${item.resourceType}`)}{item.source.displayName?<> · <bdi>{item.source.displayName}</bdi></>:null}</p>
    <h3 className="break-words font-bold" dir="auto">{item.title&&!(item.resourceKind==="NOTIFICATION"&&/^[A-Z_]+$/.test(item.title))?item.title:t(`resources.${item.resourceType}`)}</h3><p className="text-sm">{t(integrationStateKey(item.state))}{item.actionRequired?` · ${t("actionRequired")}`:null}</p>
    {item.localDate?<p className="text-sm">{f.dateHeader(item.localDate)}</p>:null}{item.dateKind?<p className="text-xs text-fg-muted">{t(`dateKinds.${item.dateKind}`)}</p>:null}
    {item.progress!==null?<p className="text-sm">{t("goalProgress",{value:f.number(item.progress)})}</p>:null}{item.resourceKind==="TASK"?<p className="text-xs text-fg-muted">{item.estimatedMinutes===null?t("unknownEstimate"):t("minutes",{count:f.number(item.estimatedMinutes)})}</p>:null}
    <details className="text-xs text-fg-muted"><summary>{t("sourceIdentity")}</summary><dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-1"><dt>{t("resourceId")}</dt><dd className="break-all"><bdi>{item.id}</bdi></dd><dt>{t("contextId")}</dt><dd className="break-all"><bdi>{item.source.contextId}</bdi></dd>{item.source.spaceId?<><dt>{t("workspaceId")}</dt><dd className="break-all"><bdi>{item.source.spaceId}</bdi></dd></>:null}{item.source.parentContextId?<><dt>{t("parentContext")}</dt><dd className="break-all"><bdi>{item.source.parentContextId}</bdi></dd></>:null}</dl></details>
    <p className="text-xs text-fg-muted">{t("readOnlyProjection")}</p><CanonicalSourceAction navigation={item.navigation} id={item.id}/>
  </li>;})}</ul>;
}

export function WorkloadCard({from,to}:{from:string;to:string}) {
  const {personalGap:api}=useRepositories();const q=useUnifiedWorkload(from,to);const t=useTranslations("Personal.integration");const f=useTasksFormat();
  if(!api)return null;const data=q.error?undefined:q.data;
  return <ProductCard className="gap-3"><h2 className="type-h2">{t("workload")}</h2><p className="text-xs text-fg-muted">{t("rangeExclusive",{from:f.dateHeader(from),to:f.dateHeader(to)})}</p>{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:data?<><dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">{(["eligibleTaskCount","scheduledTaskCount","unscheduledTaskCount","estimatedTaskCount","unestimatedTaskCount","estimatedMinutes","reservedMinutes"]as const).map(key=><div key={key}><dt className="text-xs text-fg-muted">{t(`workloadFields.${key}`)}</dt><dd className="text-lg font-bold tabular">{f.number(data[key])}</dd></div>)}</dl><p className="text-sm text-fg-muted">{t("workloadHelp")}</p></>:null}</ProductCard>;
}

export function UnifiedWorkScreen(){
  const t=useTranslations("Personal.integration");const {personalGap:api}=useRepositories();
  const initial=useSearchParams().get("resourceKind");
  const [family,setFamily]=useState<WorkQuery["resourceKind"]>(RESOURCE_KINDS.includes(initial as WorkQuery["resourceKind"])?initial as WorkQuery["resourceKind"]:"TASK"),[source,setSource]=useState("all"),[type,setType]=useState("all"),[status,setStatus]=useState("all"),[action,setAction]=useState("all"),[relevance,setRelevance]=useState("all"),[contextId,setContextId]=useState(""),[workspaceId,setWorkspaceId]=useState("");
  const [ranged,setRanged]=useState(false),[from,setFrom]=useState(getPlannerToday()),[to,setTo]=useState(()=>addDaysToDay(getPlannerToday(),7)),[dateKind,setDateKind]=useState("all");
  const [scope,setScope]=useState({contextId:"",workspaceId:""});
  const valid=!ranged||(to>from&&Date.parse(to)-Date.parse(from)<=93*86400000);
  const filters:WorkQuery={resourceKind:family,limit:25,...(source!=="all"?{sourceKind:source as WorkQuery["sourceKind"]}:{}),...(type!=="all"?{resourceType:type as WorkQuery["resourceType"]}:{}),...(status!=="all"?{status}:{}),...(action!=="all"?{actionRequired:action as "true"|"false"}:{}),...(relevance!=="all"?{relevance:relevance as "ASSIGNED"|"RELEVANT"}:{}),...(scope.contextId?{contextId:scope.contextId}:{}),...(scope.workspaceId?{workspaceId:scope.workspaceId}:{}),...(ranged&&valid?{from,to}:{}),...(dateKind!=="all"?{dateKind:dateKind as WorkQuery["dateKind"]}:{})};
  const q=useUnifiedWork(filters,valid);
  if(!api)return <p>{t("liveRequired")}</p>;
  return <div className="flex min-w-0 flex-col gap-4"><PageHeader title={t("workTitle")}/><p className="text-sm text-fg-muted">{t("workHelp")}</p><ProductCard className="gap-3"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
    <RuntimeField label={t("context")}><Select value={source} onValueChange={setSource}><SelectItem value="all">{t("all")}</SelectItem>{SOURCE_KINDS.map(k=><SelectItem key={k} value={k}>{t(`contexts.${k}`)}</SelectItem>)}</Select></RuntimeField>
    <RuntimeField label={t("resourceKind")}><Select value={family} onValueChange={v=>{setFamily(v as typeof family);setType("all");setStatus("all");}}>{RESOURCE_KINDS.map(k=><SelectItem key={k} value={k}>{t(`families.${k}`)}</SelectItem>)}</Select></RuntimeField>
    <RuntimeField label={t("resourceType")}><Select value={type} onValueChange={setType}><SelectItem value="all">{t("all")}</SelectItem>{RESOURCE_TYPES.map(k=><SelectItem key={k} value={k}>{t(`resources.${k}`)}</SelectItem>)}</Select></RuntimeField>
    <RuntimeField label={t("status")}><Select value={status} onValueChange={setStatus}><SelectItem value="all">{t("all")}</SelectItem>{(["OPEN","ACTIVE","PENDING","DONE","COMPLETED","ARCHIVED","UNAVAILABLE"]as const).map(k=><SelectItem key={k} value={k}>{t(`states.${k}`)}</SelectItem>)}</Select></RuntimeField>
    <RuntimeField label={t("actionRequired")}><Select value={action} onValueChange={setAction}><SelectItem value="all">{t("all")}</SelectItem><SelectItem value="true">{t("required")}</SelectItem><SelectItem value="false">{t("notRequired")}</SelectItem></Select></RuntimeField>
    <RuntimeField label={t("relevance")}><Select value={relevance} onValueChange={setRelevance}><SelectItem value="all">{t("all")}</SelectItem><SelectItem value="ASSIGNED">{t("assigned")}</SelectItem><SelectItem value="RELEVANT">{t("relevant")}</SelectItem></Select></RuntimeField>
  </div><details><summary className="text-sm font-semibold">{t("rangeAndSource")}</summary><div className="mt-3 flex flex-col gap-3"><label className="flex items-center gap-2 text-sm"><Checkbox checked={ranged} onCheckedChange={v=>setRanged(v===true)}/>{t("useRange")}</label>{ranged?<div className="grid gap-3 sm:grid-cols-2"><DatePicker title={t("from")} value={dayToLocalDate(from)} onConfirm={date=>setFrom(localDateToDay(date))}/><DatePicker title={t("toExclusive")} value={dayToLocalDate(to)} onConfirm={date=>setTo(localDateToDay(date))}/></div>:null}<RuntimeField label={t("taskDate")}><Select value={dateKind} onValueChange={setDateKind}><SelectItem value="all">{t("all")}</SelectItem>{(["PLANNED","DUE","SCHEDULED_DATE"]as const).map(k=><SelectItem key={k} value={k}>{t(`dateKinds.${k}`)}</SelectItem>)}</Select></RuntimeField><form method="post" className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();setScope({contextId,workspaceId});}}><Input aria-label={t("contextId")} placeholder={t("contextId")} value={contextId} onChange={e=>setContextId(e.target.value)} pattern="[0-9a-fA-F-]{36}"/><Input aria-label={t("workspaceId")} placeholder={t("workspaceId")} value={workspaceId} onChange={e=>setWorkspaceId(e.target.value)} pattern="[0-9a-fA-F-]{36}"/><Button type="submit">{t("applySource")}</Button></form></div></details></ProductCard>
    {!valid?<p role="alert">{t("invalidRange")}</p>:<ProductCard className="gap-3">{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.pages.some(p=>p.items.length)?<WorkResourceList items={q.data.pages.flatMap(p=>p.items)}/>:<p>{t("empty")}</p>}{!q.error&&q.hasNextPage?<Button disabled={q.isFetchingNextPage} onClick={()=>void q.fetchNextPage()}>{t("more")}</Button>:null}</ProductCard>}
    {valid?<WorkloadCard from={ranged?from:getPlannerToday()} to={ranged?to:addDaysToDay(getPlannerToday(),7)}/>:null}
  </div>;
}
