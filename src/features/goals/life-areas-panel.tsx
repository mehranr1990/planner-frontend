"use client";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField, useCommandKey } from "@/features/personal-runtime/runtime-ui";

export function LifeAreasPanel(){
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const key=useCommandKey();const[open,setOpen]=useState(false);const[id,setId]=useState("new");const[title,setTitle]=useState("");const[position,setPosition]=useState("0");
 const list=useInfiniteQuery({queryKey:["life-areas-management"],enabled:!!api&&open,initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>api!.lifeAreas.getAll({query:{limit:"100",cursor:pageParam},signal}),getNextPageParam:p=>p.nextCursor??undefined,retry:false});
 const detail=useQuery({queryKey:["life-area",id],enabled:!!api&&open&&id!=="new",queryFn:({signal})=>api!.lifeAreas.getById({path:{id},signal}),retry:false});
 const save=useMutation({mutationFn:(archive:boolean)=>{const body={title:title.trim(),position:Number(position)};return id==="new"?api!.lifeAreas.create({body,header:{"Idempotency-Key":key(body)}}):archive?api!.lifeAreas.removeById({path:{id},header:{"If-Match":`"${detail.data!.revision}"`},body:{}}):api!.lifeAreas.updateById({path:{id},header:{"If-Match":`"${detail.data!.revision}"`},body});},onSuccess:async()=>{setId("new");setTitle("");setPosition("0");await Promise.all([["life-areas-management"],["life-area"],["goals"]].map(queryKey=>client.invalidateQueries({queryKey})));},retry:false});
 if(!api)return null;
 return <ProductCard className="gap-3"><Button variant="secondary" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{t("manageLifeAreas")}</Button>{open?<>{list.isPending?<LoadingState/>:list.error?<RuntimeError error={list.error} retry={()=>void list.refetch()}/>:<Select aria-label={t("lifeArea")} value={id} onValueChange={v=>{const row=list.data?.pages.flatMap(p=>p.items).find(r=>r.id===v);setId(v);setTitle(row?.title??"");setPosition(String(row?.position??0));save.reset();}}><SelectItem value="new">{t("newItem")}</SelectItem>{list.data?.pages.flatMap(p=>p.items).map(r=><SelectItem key={r.id} value={r.id}>{r.title} · {t(r.status==="ARCHIVED"?"archived":"active")}</SelectItem>)}</Select>}{detail.error?<RuntimeError error={detail.error} retry={()=>void detail.refetch()}/>:null}<form method="post" className="flex flex-col gap-2" onSubmit={e=>{e.preventDefault();save.mutate(false);}}><RuntimeField label={t("title")}><Input required maxLength={300} value={title} onChange={e=>setTitle(e.target.value)}/></RuntimeField><RuntimeField label={t("position")}><Input type="number" min={0} max={9999} step={1} required value={position} onChange={e=>setPosition(e.target.value)}/></RuntimeField><div className="flex flex-wrap gap-2"><Button type="submit" disabled={save.isPending||!title.trim()||(id!=="new"&&!detail.data)}>{t("save")}</Button>{detail.data?.status==="ACTIVE"?<Button variant="secondary" disabled={save.isPending} onClick={()=>{if(window.confirm(t("archiveLifeAreaHelp")))save.mutate(true);}}>{t("archive")}</Button>:null}</div></form>{save.error?<RuntimeError error={save.error} retry={()=>void detail.refetch()}/>:null}{list.hasNextPage?<Button disabled={list.isFetchingNextPage} onClick={()=>void list.fetchNextPage()}>{t("more")}</Button>:null}</>:null}</ProductCard>;
}
