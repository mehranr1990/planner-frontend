"use client";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import type { NotificationPreferences } from "@/data/personal-services";
import { Button } from "@/components/ui/button";
import { Select, SelectItem } from "@/components/ui/select";
import { UtilityField } from "@/design-system/surfaces/utility-card";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";

export function TestNotification({prefs}:{prefs:NotificationPreferences}){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const key=useCommandKey();const[channel,setChannel]=useState<"inApp"|"email"|"webPush">("inApp");const[attempt,setAttempt]=useState(0);
  const channels=(["inApp","email","webPush"]as const).filter(c=>prefs.available.includes(c)&&prefs.channels[c]);
  const send=useMutation({mutationFn:()=>api!.notificationTests.create({body:{channel:({inApp:"IN_APP",email:"EMAIL",webPush:"WEB_PUSH"}as const)[channel]},header:{"Idempotency-Key":key({channel,attempt})}}),onSuccess:()=>setAttempt(v=>v+1),retry:false});
  if(!api)return null;
  return <UtilityField className="flex-col items-stretch gap-2 py-3"><span>{t("testNotification")}</span><p className="text-xs font-normal text-fg-muted">{t("testNotificationHelp")}</p>{channels.length?<div className="flex flex-wrap gap-2"><Select value={channel} aria-label={t("channel")} onValueChange={v=>setChannel(v as typeof channel)}>{channels.map(c=><SelectItem key={c} value={c}>{t(`channels.${c}`)}</SelectItem>)}</Select><Button disabled={send.isPending||!channels.includes(channel)} onClick={()=>send.mutate()}>{t("sendTest")}</Button></div>:<p>{t("unavailable")}</p>}{send.data?<p role="status">{t("testAccepted")}</p>:null}{send.error?<RuntimeError error={send.error}/>:null}</UtilityField>;
}
export function RetentionSettings(){
  const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();
  if(!api)return null;
  // The published union excludes PERSONAL. Do not query or mutate a Shared space as a substitute.
  return <UtilityField className="flex-col items-stretch gap-2 py-3"><span>{t("retention")}</span><p className="text-xs font-normal text-fg-muted">{t("personalRetentionUnavailable")}</p><p className="text-sm font-normal text-fg-secondary">{t("retentionCatalogScope")}</p></UtilityField>;
}
