"use client";
import { usePublicUploadLimit } from "@/features/personal/platform-notice";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { getApiClient } from "@/api/runtime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RuntimeError, useCommandKey } from "@/features/personal-runtime/runtime-ui";
import { encodeVoiceWav } from "./voice-wav";
import { useTasksFormat } from "@/features/tasks/ui/use-tasks-format";

const WORKLET = `class VoicePcm extends AudioWorkletProcessor {process(inputs){const samples=inputs[0]?.[0];if(samples)this.port.postMessage(new Float32Array(samples));return true;}} registerProcessor('planexa-voice-pcm',VoicePcm);`;

export function VoiceRecorder({ onClose }: { onClose(): void }) {
  const t = useTranslations("Personal.runtime");
  const format = useTasksFormat();
  const client = useQueryClient();
  const uploadKey = useCommandKey();
  const captureKey = useCommandKey();
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [audioSrc, setAudioSrc] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<unknown>(null);
  const media = useRef<MediaStream | null>(null);
  const context = useRef<AudioContext | null>(null);
  const worklet = useRef<AudioWorkletNode | null>(null);
  const chunks = useRef<Float32Array[]>([]);
  const url = useRef("");
  const active = useRef(false);
  const mounted = useRef(true);
  const fileId = useRef<string | null>(null);
  const stop = () => {
    active.current = false; setRecording(false);
    media.current?.getTracks().forEach(track => track.stop());
    worklet.current?.disconnect();
    try { if (chunks.current.length && context.current) { const result = encodeVoiceWav(chunks.current, context.current.sampleRate); if(url.current)URL.revokeObjectURL(url.current); url.current=URL.createObjectURL(result); setBlob(result); setAudioSrc(url.current); } } catch (e) { setError(e); }
    void context.current?.close(); context.current = null;
  };
  useEffect(() => { mounted.current=true; return () => { mounted.current=false;active.current=false; media.current?.getTracks().forEach(track=>track.stop());worklet.current?.disconnect();void context.current?.close();if(url.current)URL.revokeObjectURL(url.current); }; }, []);
  const config=usePublicUploadLimit();
  const uploadMax=Math.min(10*1024*1024,config.maxBytes??0);
  const start = async () => {
    if(!config.filesEnabled)return;
    setError(null);
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new Error("Recording unavailable");
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false}); media.current=stream;
      if(!mounted.current){stream.getTracks().forEach(track=>track.stop());return;}
      const ctx=new AudioContext({sampleRate:16000});context.current=ctx;await ctx.resume();
      const moduleUrl=URL.createObjectURL(new Blob([WORKLET],{type:"text/javascript"}));
      try { await ctx.audioWorklet.addModule(moduleUrl); } finally { URL.revokeObjectURL(moduleUrl); }
      chunks.current=[];fileId.current=null;setSeconds(0);setBlob(null);active.current=true;
      const node=new AudioWorkletNode(ctx,"planexa-voice-pcm");worklet.current=node;
      let samples=0;
      node.port.onmessage=(event:MessageEvent<Float32Array>)=>{if(!active.current)return;if((samples+event.data.length)*2+44>uploadMax){stop();return}chunks.current.push(event.data);samples+=event.data.length;setSeconds(Math.floor(samples/ctx.sampleRate));};
      ctx.createMediaStreamSource(stream).connect(node);node.connect(ctx.destination);setRecording(true);
    } catch(e) {active.current=false;media.current?.getTracks().forEach(track=>track.stop());void context.current?.close();context.current=null;setRecording(false);setError(e);}
  };
  const save = useMutation({ mutationFn: async () => {
    if(!blob||!config.filesEnabled||blob.size>uploadMax)throw new Error("Recording unavailable or upload exceeds configured limit");
    const api=getApiClient();
    if(!fileId.current){const body={filename:"voice.wav",mimeType:"audio/wav" as const,expectedSize:blob.size};fileId.current=(await api.request("post","/api/v1/files/voice/uploads",{header:{"Idempotency-Key":uploadKey({body,recording:audioSrc})},body})).data.id;}
    const done=await api.request("post","/api/v1/files/voice/{id}/complete",{path:{id:fileId.current},body:blob});
    if(done.data.status!=="READY")throw new Error("Voice upload not ready");
    const body={type:"VOICE_MEMO" as const,voiceFileId:fileId.current,text:text.trim(),origin:"voice" as const};
    await api.request("post","/api/v1/capture",{header:{"Idempotency-Key":captureKey(body)},body});
  },onSuccess:async()=>{await client.invalidateQueries({queryKey:["inbox"]});onClose();},retry:false});
  return <div className="flex flex-col gap-3" data-voice-recorder><p className="text-sm text-fg-muted">{t("voiceRecordingHelp")}</p><p role="timer">{format.number(seconds)} · {t("seconds")}</p><div className="flex flex-wrap gap-2"><Button disabled={!config.filesEnabled||recording||save.isPending} onClick={()=>void start()}>{t("startRecording")}</Button><Button disabled={!recording} onClick={stop}>{t("stopRecording")}</Button></div>
    <label className="text-sm text-fg-secondary">{t("uploadWav")}<Input type="file" accept="audio/wav,.wav" disabled={recording||save.isPending} onChange={e=>{const file=e.target.files?.[0];if(!file)return;if(file.size<46||file.size>10*1024*1024){setError(new Error("Invalid recording size"));return}if(url.current)URL.revokeObjectURL(url.current);url.current=URL.createObjectURL(file);setAudioSrc(url.current);setBlob(file);fileId.current=null;}} /></label>
    {audioSrc ? <audio controls src={audioSrc} aria-label={t("voicePlayback")} /> : null}<Textarea aria-label={t("voiceOptionalText")} value={text} onChange={e=>setText(e.target.value)} maxLength={50000} />
    {error||save.error ? <RuntimeError error={error??save.error} /> : null}<Button disabled={!config.filesEnabled||!blob||recording||save.isPending} onClick={()=>save.mutate()}>{save.isPending?t("saving"):t("saveRecording")}</Button>
  </div>;
}
