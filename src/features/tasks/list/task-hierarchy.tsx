"use client";
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { readChildTasks } from "../detail/child-tasks-panel";
import { taskDetailHref } from "@/features/personal/routes";
import { useTasksFormat } from "../ui/use-tasks-format";
import { dayOfInstant } from "@/lib/dates/clock-time";

export function TaskHierarchy({id,ancestors=[]}:{id:string;ancestors?:readonly string[]}){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const[open,setOpen]=useState(false);const format=useTasksFormat();
 const q=useQuery({queryKey:["task-children",id],enabled:!!api&&open&&!ancestors.includes(id),queryFn:({signal})=>readChildTasks(api!,id,signal),retry:false});
 if(!api||ancestors.includes(id))return null;
 return <section className="min-w-0 px-3 py-1"><Button variant="ghost" size="sm" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("subtasks")}</Button>{open?<div className="border-s border-outline ps-3">{q.isPending?<LoadingState/>:q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:!q.data?.length?<p className="text-xs text-fg-muted">{t("empty")}</p>:<ul>{q.data.map(child=><li key={child.id} className="min-w-0 py-2"><Link className="text-sm font-bold underline" href={taskDetailHref(child.id)}><bdi>{child.title}</bdi></Link><p className="text-xs text-fg-muted">{t(`taskStates.${child.status}`)} · {t(`taskPriorities.${child.priority}`)}{child.dueAt?` · ${format.dateHeader(dayOfInstant(child.dueAt))}`:null}{child.context?` · ${t(child.context)}`:null}</p><TaskHierarchy id={child.id} ancestors={[...ancestors,id]}/></li>)}</ul>}</div>:null}</section>;
}
