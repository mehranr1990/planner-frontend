"use client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { useAccount } from "@/features/auth/account-provider";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { Button } from "@/components/ui/button";

/** Durable receipts are read for the Capture even when voiceFileId is already null after reload. */
export function VoiceCleanupStatus({captureId}:{captureId:string}) {
  const {personalGap:api}=useRepositories();const actor=useAccount()?.session.user.id;const t=useTranslations("Personal.integration");const key=useCommandKey();const client=useQueryClient();
  const q=useQuery({queryKey:["voice-cleanup",actor,captureId],enabled:!!api,queryFn:({signal})=>api!.captures.getByIdVoiceCleanup({path:{id:captureId},signal}),retry:false,gcTime:0,refetchInterval:query=>query.state.data?.items.some(o=>o.state==="PENDING"||o.state==="RUNNING")&&query.state.dataUpdateCount<13?5000:false});
  const retry=useMutation({mutationFn:(operationId:string)=>api!.captures.createByIdVoiceCleanupByOperationIdRetry({path:{id:captureId,operationId},header:{"Idempotency-Key":key({captureId,operationId})},body:{}}),onSuccess:async data=>{client.setQueryData(["voice-cleanup",actor,captureId],data);key.reset();await client.invalidateQueries({queryKey:["inbox"]});},onError:()=>{void q.refetch();},retry:false});
  if(!api)return null;
  return <section aria-label={t("voiceCleanup")} className="flex flex-col gap-2">{q.error?<RuntimeError error={q.error} retry={()=>void q.refetch()}/>:q.data?.items.map(operation=><div key={operation.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-raised p-3"><p role="status" className="text-sm">{t(`cleanupStates.${operation.state}`)}</p>{operation.state==="FAILED"?<Button disabled={retry.isPending} variant="secondary" onClick={()=>{if(window.confirm(t("retryCleanupConfirm")))retry.mutate(operation.id);}}>{t("retry")}</Button>:null}</div>)}{q.data?.items.length?<Button variant="ghost" disabled={q.isFetching} onClick={()=>void q.refetch()}>{t("refreshStatus")}</Button>:null}{q.data?.truncated?<p>{t("partial")}</p>:null}{retry.error?<RuntimeError error={retry.error}/>:null}</section>;
}
