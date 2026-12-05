"use client";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { RuntimeError, useCommandKey } from "./runtime-ui";
import { saveBlob } from "@/data/personal-services-queries";
import { usePublicUploadLimit } from "@/features/personal/platform-notice";

export const EVIDENCE_TYPES = ["text/plain", "image/png", "image/jpeg", "application/pdf"] as const;
export type EvidenceUpload = { filename: string; mediaType: typeof EVIDENCE_TYPES[number]; base64: string };
export async function encodeEvidence(file: File): Promise<EvidenceUpload> {
  if (!EVIDENCE_TYPES.includes(file.type as EvidenceUpload["mediaType"]) || file.size < 1 || file.size > 5 * 1024 * 1024 || file.name.length > 200) throw new RangeError("invalid evidence");
  const buffer = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buffer.length; i += 8192) binary += String.fromCharCode(...buffer.subarray(i, i + 8192));
  return { filename: file.name, mediaType: file.type as EvidenceUpload["mediaType"], base64: btoa(binary) };
}
export function EvidencePanel({ items, upload, download, onSaved }: { items: { id: string; filename: string; size: number }[]; upload(body: EvidenceUpload, key: string): Promise<unknown>; download(id: string): Promise<Blob>; onSaved(): Promise<unknown> }) {
  const t = useTranslations("Personal.runtime");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const command = useCommandKey();
  const config = usePublicUploadLimit();
  const send = useMutation({ mutationFn: async () => { if (config.live && (config.isPending || config.error || (config.maxBytes !== null && file!.size > config.maxBytes))) throw new RangeError("upload configuration unavailable or file too large"); const body = await encodeEvidence(file!); return upload(body, command(body)); }, onSuccess: async () => { setFile(null); setConsent(false); await onSaved(); }, retry: false });
  const read = useMutation({ mutationFn: async (item: typeof items[number]) => saveBlob(await download(item.id), item.filename), retry: false });
  return <section className="flex min-w-0 flex-col gap-3"><h3 className="type-h3">{t("evidence")}</h3><p className="text-xs text-fg-muted">{t("evidenceHelp")}</p><ul>{items.map(item => <li key={item.id}><Button variant="ghost" disabled={read.isPending} onClick={() => read.mutate(item)}><bdi className="break-all">{item.filename}</bdi></Button></li>)}</ul><Input type="file" aria-label={t("chooseEvidence")} accept={EVIDENCE_TYPES.join(",")} disabled={send.isPending} onChange={e => { setFile(e.target.files?.[0] ?? null); setConsent(false); send.reset(); }} /><label className="flex items-start gap-2 text-sm"><Checkbox checked={consent} disabled={!file || send.isPending} onCheckedChange={v => setConsent(v === true)} />{t("evidenceConsent")}</label><Button disabled={!file || !consent || send.isPending} onClick={() => send.mutate()}>{t(send.isPending ? "uploadingEvidence" : "uploadEvidence")}</Button>{send.error ? <RuntimeError error={send.error} /> : null}{read.error ? <RuntimeError error={read.error} /> : null}{send.isSuccess ? <p role="status">{t("saved")}</p> : null}</section>;
}
