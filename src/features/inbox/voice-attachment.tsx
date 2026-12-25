"use client";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { getApiClient } from "@/api/runtime";
import { isLocalTree } from "@/api/local-tree";
import { Button } from "@/components/ui/button";
import { RuntimeError } from "@/features/personal-runtime/runtime-ui";
import { VoiceCleanupStatus } from "./voice-cleanup-status";

// P16: on-device recordings live in the local store (play + remove locally, no API, no worker). Loaded only in the local tree.
const LocalVoiceAttachmentHost = lazy(() => import("@/local/routes/screens/voice-attachment-local"));

export function VoiceAttachmentHost(props:{captureId:string;fileId?:string}) {
  return isLocalTree() ? <Suspense fallback={null}><LocalVoiceAttachmentHost {...props}/></Suspense> : <OnlineVoiceAttachmentHost {...props}/>;
}

function OnlineVoiceAttachmentHost({captureId,fileId}:{captureId:string;fileId?:string}) {
  const [retained,setRetained]=useState(fileId??null);const[seen,setSeen]=useState(fileId);
  if(fileId!==seen){setSeen(fileId);if(fileId)setRetained(fileId);}
  return <>{retained?<VoiceAttachment key={retained} captureId={captureId} fileId={retained} onRemoved={()=>setRetained(null)}/>:null}<VoiceCleanupStatus captureId={captureId}/></>;
}

export function VoiceAttachment({ captureId, fileId, onRemoved }: { captureId: string; fileId: string; onRemoved?():void }) {
  const t = useTranslations("Personal.runtime");
  const client = useQueryClient();
  const [src, setSrc] = useState("");
  const url = useRef("");
  const attemptedDetach=useRef(false);const[detached,setDetached]=useState(false);
  useEffect(() => () => { if(url.current)URL.revokeObjectURL(url.current); }, []);
  const load = useMutation({ mutationFn: async () => {
    const api=getApiClient();const metadata=(await api.request("post","/api/v1/files/voice/{id}/complete",{path:{id:fileId},body:{}})).data;
    if(metadata.status!=="READY"||!metadata.download)throw new Error("Voice file is not ready");
    const link=new URL(metadata.download.url,window.location.origin);const expires=link.searchParams.get("expires");const signature=link.searchParams.get("signature");
    if(!expires||!signature)throw new Error("Invalid download proof");
    const blob=(await api.request("get","/api/v1/files/voice/{id}/download",{path:{id:fileId},query:{expires,signature}})).data as Blob;
    if(url.current)URL.revokeObjectURL(url.current);url.current=URL.createObjectURL(blob);setSrc(url.current);
  },retry:false});
  const remove = useMutation({ mutationFn: async () => {
    const api=getApiClient();const capture=(await api.request("get","/api/v1/capture/{id}",{path:{id:captureId}})).data;
    if(capture.voiceFileId!==fileId && !(attemptedDetach.current && capture.voiceFileId===null))throw new Error("Capture attachment changed");
    if(capture.voiceFileId===fileId){attemptedDetach.current=true;await api.request("patch","/api/v1/capture/{id}",{path:{id:captureId},header:{"If-Match":`"${capture.revision}"`},body:{voiceFileId:null}});}
    setDetached(true);
    // The detach transaction creates the durable cleanup intent; the worker owns physical deletion.
  },onSuccess:async()=>{await Promise.all([client.invalidateQueries({queryKey:["inbox"]}),client.invalidateQueries({queryKey:["voice-cleanup"]})]);onRemoved?.();},onError:()=>{void client.invalidateQueries({queryKey:["voice-cleanup"]});void client.invalidateQueries({queryKey:["inbox"]});},retry:false});
  return <section aria-label={t("voicePlayback")} className="flex flex-col gap-2 rounded-xl bg-surface p-3"><div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={detached||load.isPending||remove.isPending} onClick={()=>load.mutate()}>{t("voicePlayback")}</Button><Button variant="secondary" disabled={load.isPending||remove.isPending} onClick={()=>{if(window.confirm(t("removeVoiceHelp")))remove.mutate();}}>{t("removeRecording")}</Button></div>{src?<><audio controls src={src} aria-label={t("voicePlayback")} /><a className="text-sm underline" href={src} download="voice.wav">{t("downloadRecording")}</a></>:null}{detached&&remove.error?<p role="status">{t("voiceDetachedPartial")}</p>:null}{load.error||remove.error?<RuntimeError error={load.error??remove.error}/>:null}</section>;
}
