"use client";
import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useRepositories } from "@/data/provider";
import { toast } from "@/components/ui/toast";
import { readChildTasks } from "./detail/child-tasks-panel";

/** Completion entry points outside Task Detail still review independent child Tasks. */
export function useConfirmTaskCompletion(){
 const {personalGap:api}=useRepositories();const t=useTranslations("Personal.runtime");
 return useCallback(async(id:string)=>{
  if(!api)return true;
  try{const children=await readChildTasks(api,id);return !children.some(c=>c.status!=="DONE"&&c.status!=="CANCELED")||window.confirm(t("unfinishedChildren"));}
  catch{toast({tone:"danger",title:t("failed")});return false;}
 },[api,t]);
}
