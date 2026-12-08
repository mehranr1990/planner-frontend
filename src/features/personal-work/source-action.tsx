"use client";
import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { canonicalDestination } from "./aggregate-model";

/** Opens the existing shell inbox; the event carries only a tab name, never resource content. */
export function CanonicalSourceAction({navigation,id}:{navigation:{method:"GET";path:string};id?:string}){
  const t=useTranslations("Personal.integration");const[unavailable,setUnavailable]=useState(false);const href=canonicalDestination(navigation,id);
  const collection=["/api/v1/project-invitations","/api/v1/team-invitations","/api/v1/company-invitations","/api/v1/conversation-invitations","/api/v1/meeting-invitations","/api/v1/communications/inbox","/api/v1/notifications","/api/v1/messaging/notifications"].includes(navigation.path);
  if(href)return <Button asChild variant="secondary" className="self-start"><Link href={href}>{t("openSource")}</Link></Button>;
  if(collection)return <><Button variant="secondary" className="self-start" onClick={()=>{const nodes=[...document.querySelectorAll<HTMLElement>("[data-notification-source]")];const target=nodes.find(node=>node.getBoundingClientRect().width>0);if(target){target.dispatchEvent(new CustomEvent("planexa-open-notification-source",{detail:navigation.path==="/api/v1/communications/inbox"?"communications":"notifications"}));setUnavailable(false);}else setUnavailable(true);}}>{t("openSource")}</Button>{unavailable?<p className="text-xs text-fg-muted">{t("destinationUnavailable")}</p>:null}</>;
  return <p className="text-xs text-fg-muted">{t("destinationUnavailable")}</p>;
}
