"use client";
import { useEffectiveConfiguration } from "@/features/personal/use-effective-configuration";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type { RequestBody } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import { useRepositories } from "@/data/provider";
import type { InboxItem } from "@/data/domain";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { DatePicker } from "@/components/ui/date-picker";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/feedback/state-views";
import { RuntimeError, RuntimeField } from "@/features/personal-runtime/runtime-ui";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay, dayToLocalDate, localDateToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { InboxTarget } from "./domain/inbox";

type Destination = "task" | "note" | "journal" | "event" | "reminder" | "brain-dump";
export function CaptureConvertDialog({ items, target, onClose, onConverted }: { items: readonly InboxItem[]; target: InboxTarget; onClose(): void; onConverted(id: string, target: Destination): void }) {
  const t = useTranslations("Personal.runtime");
  const [index, setIndex] = useState(0);
  const item = items[index];
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent title={t("convertCapture")} size="lg">{item ? <ConversionForm key={item.id} item={item} initial={target} onDone={destination => { onConverted(item.id, destination); if (index + 1 === items.length) onClose(); else setIndex(i => i + 1); }} /> : null}</DialogContent></Dialog>;
}

function ConversionForm({ item, initial, onDone }: { item: InboxItem; initial: InboxTarget; onDone(destination: Destination): void }) {
  const t = useTranslations("Personal.runtime");
  const ti = useTranslations("Inbox.target");
  const { personalGap: api, inbox } = useRepositories();
  const client = useQueryClient();const config=useEffectiveConfiguration();
  const [destination, setDestination] = useState<Destination>(initial as Destination);
  const [mode, setMode] = useState("create");
  const [title, setTitle] = useState(item.text.split("\n")[0]!.slice(0, 300));
  const [day, setDay] = useState(getPlannerToday());
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [targetId, setTargetId] = useState("");
  const parse=useMutation({mutationFn:()=>api!.captures.createParse({body:{text:item.text,timezone:getPlannerTimeZone()}}),retry:false});
  const needsTarget = mode === "link" || mode === "append";
  const targets = useInfiniteQuery({ queryKey: ["capture-conversion-targets", destination], enabled: !!api && needsTarget && destination !== "brain-dump", initialPageParam: undefined as string | undefined, queryFn: async ({ pageParam, signal }) => {
    const query = { cursor: pageParam, limit: "100" };
    if (destination === "task") { const p = await api!.taskRecords.getAll({ query, signal }); return { items: p.items.filter(r => !r.deletedAt && r.status !== "CANCELED").map(r => ({ id: r.id, title: r.title, revision: r.revision })), nextCursor: p.nextCursor }; }
    if (destination === "note") { const p = await api!.notes.getAll({ query: { ...query, state: "ACTIVE" }, signal }); return { items: p.items.map(r => ({ id: r.id, title: r.title, revision: r.revision })), nextCursor: p.nextCursor }; }
    if (destination === "journal") { const p = await api!.journal.getAll({ query, signal }); return { items: p.items.filter(r => !r.deleted).map(r => ({ id: r.id, title: r.title ?? r.localDate, revision: r.revision })), nextCursor: p.nextCursor }; }
    if (destination === "event") { const p = await api!.calendar.getEvents({ query, signal }); return { items: p.items.filter(r => r.status === "ACTIVE").map(r => ({ id: r.id, title: r.title, revision: r.revision })), nextCursor: p.nextCursor }; }
    const p = await api!.reminders.getAll({ query, signal }); return { items: p.items.map(r => ({ id: r.id, title: r.title, revision: r.revision })), nextCursor: p.nextCursor };
  }, getNextPageParam: p => p.nextCursor ?? undefined, retry: false, gcTime: 0 });
  const convert = useMutation({ mutationFn: async () => {
    if(destination==="task"&&!config.tasksEnabled)throw new Error("FEATURE_DISABLED");
    let body: RequestBody<"/api/v1/capture/{id}/triage", "post">;
    const content = { format: "MARKDOWN" as const, version: 1 as const, content: item.text };
    if (destination === "brain-dump") {
      let revision = 0;
      try { revision = (await api!.brainDump.getPagesByPeriod({ path: { period: day } })).revision; }
      catch (error) { if (!(error instanceof ApiHttpError && error.status === 404)) throw error; }
      body = { action: mode === "link" ? "LINK_BRAIN_DUMP" : "CREATE_BRAIN_DUMP", day, targetRevision: revision };
    } else if (needsTarget) {
      const selected = targets.data?.pages.flatMap(p => p.items).find(r => r.id === targetId);
      if (!selected) throw new Error("Target required");
      const target = { targetId: selected.id, targetRevision: selected.revision };
      body = mode === "append" && destination === "journal" ? { action: "APPEND_JOURNAL", journalId: selected.id, targetRevision: selected.revision, content } : destination === "task" ? { action: "LINK_TASK", ...target } : destination === "note" ? { action: "LINK_NOTE", ...target } : destination === "journal" ? { action: "LINK_JOURNAL", ...target } : destination === "event" ? { action: "LINK_EVENT", ...target } : { action: "LINK_REMINDER", ...target };
    } else if (destination === "task") body = { action: "CREATE_TASK", task: { title: title.trim(), description: content, scheduledDate: day } };
    else if (destination === "note") body = { action: "CREATE_NOTE", note: { title: title.trim(), content } };
    else if (destination === "journal") body = { action: "CREATE_JOURNAL", journal: { title: title.trim(), content, localDate: day, timezone: getPlannerTimeZone() } };
    else if (destination === "event") {
      if (item.text.length > 20000 || (!allDay && (!start || !end || end <= start))) throw new Error("Invalid event details");
      body = { action: "CREATE_EVENT", event: { title: title.trim(), description: item.text, schedule: allDay ? { kind: "ALL_DAY", timezone: getPlannerTimeZone(), startDate: day, endDate: addDaysToDay(day, 1) } : { kind: "TIMED", timezone: getPlannerTimeZone(), localStart: `${day}T${start}`, localEnd: `${day}T${end}` } } };
    } else {
      if (!start || item.text.length > 2000) throw new Error("Invalid reminder details");
      body = { action: "CREATE_REMINDER", reminder: { title: title.trim(), body: item.text, rule: { version: 1, kind: "LOCAL", startDate: day, time: start }, timezoneMode: "ACCOUNT", channels: ["IN_APP"] } };
    }
    if (!inbox.convert) throw new Error("Atomic conversion unavailable");
    return inbox.convert(item.id, body, item.text);
  }, onSuccess: async () => { await Promise.all([["inbox"], ["tasks"], ["blocks"], ["journal"], ["brain-dump"], ["personal-notes"], ["personal-content-search"], ["reminders"]].map(queryKey => client.invalidateQueries({ queryKey }))); onDone(destination); }, retry: false });
  return <form method="post" onSubmit={e => { e.preventDefault(); if (!convert.isPending) convert.mutate(); }} className="flex flex-col gap-3">
    <p dir="auto" className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-raised p-3 text-sm">{item.text}</p>
    {destination==="task"&&mode==="create"?<div className="flex flex-col gap-2"><Button variant="secondary" disabled={parse.isPending} onClick={()=>parse.mutate()}>{t("parseCapture")}</Button>{parse.data?<><p className="text-sm" dir="auto">{parse.data.title}</p><p className="text-xs">{parse.data.recognized?t("parseRecognized"):t("parseUnrecognized")}</p><Button variant="secondary" onClick={()=>{if(parse.data!.timezone!==getPlannerTimeZone())return;setTitle(parse.data!.title);if(parse.data!.scheduledDate)setDay(parse.data!.scheduledDate);}}>{t("useParsedFields")}</Button></>:null}{parse.error?<RuntimeError error={parse.error}/>:null}</div>:null}
    <Select aria-label={t("destination")} value={destination} onValueChange={v => { setDestination(v as Destination); setMode("create"); setTargetId(""); convert.reset(); }}>{(["task", "note", "journal", "event", "reminder", "brain-dump"] as const).map(d => <SelectItem disabled={d==="task"&&!config.tasksEnabled} key={d} value={d}>{ti(d)}</SelectItem>)}</Select>
    <Select aria-label={t("conversionMode")} value={mode} onValueChange={v => { setMode(v); setTargetId(""); }}><SelectItem value="create">{destination === "brain-dump" ? t("appendBrainDump") : t("createNew")}</SelectItem><SelectItem value="link">{t("linkExisting")}</SelectItem>{destination === "journal" ? <SelectItem value="append">{t("appendJournal")}</SelectItem> : null}</Select>
    {!needsTarget && destination !== "brain-dump" ? <RuntimeField label={t("title")}><Input value={title} required maxLength={300} onChange={e => setTitle(e.target.value)} /></RuntimeField> : null}
    {needsTarget && destination !== "brain-dump" ? targets.isPending ? <LoadingState /> : targets.error ? <RuntimeError error={targets.error} retry={() => void targets.refetch()} /> : <><Select aria-label={t("destination")} value={targetId} onValueChange={setTargetId}>{targets.data?.pages.flatMap(p => p.items).map(r => <SelectItem key={r.id} value={r.id}>{r.title}</SelectItem>)}</Select>{targets.hasNextPage ? <Button disabled={targets.isFetchingNextPage} onClick={() => void targets.fetchNextPage()}>{t("more")}</Button> : null}</> : null}
    {!needsTarget || destination === "brain-dump" ? <DatePicker value={dayToLocalDate(day)} onValueChange={d => setDay(localDateToDay(d))} /> : null}
    {destination === "event" && !needsTarget ? <Switch label={t("allDay")} checked={allDay} onCheckedChange={setAllDay} /> : null}
    {!needsTarget && ((destination === "event" && !allDay) || destination === "reminder") ? <RuntimeField label={t("startTime")}><Input type="time" required value={start} onChange={e => setStart(e.target.value)} /></RuntimeField> : null}
    {destination === "event" && !needsTarget && !allDay ? <RuntimeField label={t("endTime")}><Input type="time" required value={end} onChange={e => setEnd(e.target.value)} /></RuntimeField> : null}
    <p className="text-xs text-fg-muted">{t("immutableConversion")}</p>
    {convert.error ? <RuntimeError error={convert.error} retry={() => void targets.refetch()} /> : null}
    <Button type="submit" disabled={(destination==="task"&&!config.tasksEnabled)||convert.isPending || (needsTarget && destination !== "brain-dump" && !targetId)}>{convert.isPending ? t("saving") : t("convertCapture")}</Button>
  </form>;
}
