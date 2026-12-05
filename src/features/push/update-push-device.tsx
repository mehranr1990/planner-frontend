"use client";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import type { PushDevice } from "@/data/personal-services";
import { serviceKeys } from "@/data/personal-services-queries";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { currentSubscription, readLocalDevice, writeLocalDevice } from "./browser-push";

export function UpdatePushDevice({device}:{device:PushDevice}){
 const command=useCommandKey();
 const t=useTranslations("Personal.runtime");const {personalGap:api}=useRepositories();const client=useQueryClient();const[label,setLabel]=useState(device.label??"");const[open,setOpen]=useState(false);
 const update=useMutation({mutationFn:async()=>{const subscription=await currentSubscription();if(!subscription||readLocalDevice()?.id!==device.id)throw new Error("browser subscription unavailable");const json=subscription.toJSON();if(!json.endpoint||!json.keys?.auth||!json.keys.p256dh)throw new Error("subscription proof missing");const result=await api!.push.updateById({path:{id:device.id},header:{"If-Match":`"${device.revision}"`,"Idempotency-Key":command({id:device.id,revision:device.revision,label,endpoint:json.endpoint})},body:{endpoint:json.endpoint,keys:{auth:json.keys.auth,p256dh:json.keys.p256dh},label:label.trim()||null}});writeLocalDevice({id:result.id,endpoint:json.endpoint});},onSuccess:()=>client.invalidateQueries({queryKey:serviceKeys.push}),retry:false});
 if(!api)return null;
 return <section className="flex flex-col gap-2"><Button variant="ghost" onClick={()=>setOpen(v=>!v)}>{t("updatePushDevice")}</Button>{open?<form method="post" className="flex flex-col gap-2" onSubmit={e=>{e.preventDefault();update.mutate();}}><Input aria-label={t("deviceLabel")} maxLength={200} value={label} onChange={e=>setLabel(e.target.value)}/><Button type="submit" disabled={update.isPending}>{t("syncBrowserSubscription")}</Button>{update.error?<RuntimeError error={update.error} retry={()=>void client.invalidateQueries({queryKey:serviceKeys.push})}/>:null}{update.isSuccess?<p role="status">{t("saved")}</p>:null}</form>:null}</section>;
}
