"use client";
import { integrationResourceKey } from "@/features/personal/integration-copy";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import type { NotificationPreferences } from "@/data/personal-services";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import { UtilityField } from "@/design-system/surfaces/utility-card";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { useAccount } from "@/features/auth/account-provider";
import { LoadingState } from "@/components/feedback/state-views";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";

export function TestNotification({prefs}:{prefs:NotificationPreferences}){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const key=useCommandKey();const[channel,setChannel]=useState<"inApp"|"email"|"webPush">("inApp");const[attempt,setAttempt]=useState(0);
  const channels=(["inApp","email","webPush"]as const).filter(c=>prefs.available.includes(c)&&prefs.channels[c]);
  const send=useMutation({mutationFn:()=>api!.notificationTests.create({body:{channel:({inApp:"IN_APP",email:"EMAIL",webPush:"WEB_PUSH"}as const)[channel]},header:{"Idempotency-Key":key({channel,attempt})}}),onSuccess:()=>setAttempt(v=>v+1),retry:false});
  if(!api)return null;
  // The Backend deliberately returns 404 for this diagnostic in production.
  if(process.env.NODE_ENV==="production")return <UtilityField className="flex-col items-stretch gap-2 py-3"><span>{t("testNotification")}</span><p className="text-xs font-normal text-fg-muted">{t("testNotificationProductionUnavailable")}</p></UtilityField>;
  return <UtilityField className="flex-col items-stretch gap-2 py-3"><span>{t("testNotification")}</span><p className="text-xs font-normal text-fg-muted">{t("testNotificationHelp")}</p>{channels.length?<div className="flex flex-wrap gap-2"><Select value={channel} aria-label={t("channel")} onValueChange={v=>setChannel(v as typeof channel)}>{channels.map(c=><SelectItem key={c} value={c}>{t(`channels.${c}`)}</SelectItem>)}</Select><Button disabled={send.isPending||!channels.includes(channel)} onClick={()=>send.mutate()}>{t("sendTest")}</Button></div>:<p>{t("unavailable")}</p>}{send.data?<p role="status">{t("testAccepted")}</p>:null}{send.error?<RuntimeError error={send.error}/>:null}</UtilityField>;
}
export function RetentionSettings(){
  const t=useTranslations("Personal.integration");const {personalGap:api}=useRepositories();
  const account=useAccount();const format=useTasksFormat();const spaceId=account?.space?.id;
  const catalog=useQuery({queryKey:["personal-retention-catalog",account?.session.user.id],enabled:!!api&&!!spaceId,queryFn:({signal})=>api!.retention.getAll({query:{context:"PERSONAL"},signal}),retry:false,gcTime:0});
  const current=useQuery({queryKey:["personal-retention",account?.session.user.id,spaceId],enabled:!!api&&!!spaceId,queryFn:({signal})=>api!.personalRetention.getAll({path:{spaceId:spaceId!},signal}),retry:false,gcTime:0});
  if(!api)return null;
  const policy=current.data?.policy;
  return <UtilityField className="flex-col items-stretch gap-2 py-3"><span>{t("retention")}</span>{!spaceId||current.isPending||catalog.isPending?<LoadingState/>:current.error||catalog.error?<RuntimeError error={current.error??catalog.error} retry={()=>{void current.refetch();void catalog.refetch();}}/>:policy&&"resourceRules"in policy?<><p className="text-sm font-normal">{t("retentionGrace",{days:format.number(policy.accountDeletionGraceDays)})}</p><p className="text-sm font-normal">{t("retentionBackups",{days:format.number(policy.backupExpiryMaximumDays)})}</p><p className="text-xs font-normal text-fg-muted">{t("retentionResourceHelp")}</p><dl className="grid grid-cols-2 gap-2 text-sm font-normal">{policy.resourceRules.map(rule=><div key={rule.resource}><dt>{t(integrationResourceKey(rule.resource))}</dt><dd>{t(`retentionRules.${rule.behavior}`)}{rule.recoveryDays!==null?` · ${t("days",{count:format.number(rule.recoveryDays)})}`:null}</dd></div>)}</dl><p className="text-xs font-normal text-fg-muted">{t("policyVersion",{version:policy.version,revision:format.number(current.data!.revision)})}</p><p className="text-xs font-normal text-fg-muted">{t("singlePolicy")}</p></>:<p>{t("unavailable")}</p>}</UtilityField>;
}
