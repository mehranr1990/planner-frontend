"use client";
import { useEffect,useState } from "react";
import type { TaskDraft } from "@/features/tasks/create/create-draft";

type Payload={text?:string;title?:string;taskDraft?:Partial<TaskDraft>};
const drafts=new Map<string,{serial:number;data:Payload}>();let serial=0;
/** Private handoffs exist only in this page's memory, never in URLs or browser storage. */
export function stagePrivateDraft(target:string,data:Payload){if(typeof window!=="undefined")drafts.set(target,{serial:++serial,data});}
export function readPrivateDraft(target:string){return drafts.get(target);}
export function clearPrivateDrafts(){drafts.clear();}
export function usePrivateDraft(target:string){
 const[snapshot]=useState(()=>readPrivateDraft(target));
 useEffect(()=>()=>{if(drafts.get(target)?.serial===snapshot?.serial)drafts.delete(target);},[target,snapshot]);
 return snapshot?.data;
}
