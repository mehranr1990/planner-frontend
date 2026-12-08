"use client";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useEffectiveConfiguration } from "./use-effective-configuration";

export function TaskAvailabilityNotice(){
  const config=useEffectiveConfiguration();const t=useTranslations("Personal.integration");
  if(config.tasksEnabled)return null;
  return <div role="status" className="rounded-row bg-raised p-3 text-sm text-fg-muted">{t(config.known?"tasksDisabled":"configurationUnknown")}{!config.known?<Button variant="ghost" onClick={()=>void config.refetch()}>{t("retry")}</Button>:null}</div>;
}
/** Creation controls cannot submit through keyboard or native form activation while restricted. */
export function TaskWriteBoundary({children}:{children:ReactNode}){
  const config=useEffectiveConfiguration();
  return <><TaskAvailabilityNotice/><fieldset disabled={!config.tasksEnabled} className="min-w-0 border-0 p-0">{children}</fieldset></>;
}
