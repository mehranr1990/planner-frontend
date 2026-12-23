"use client";

import { History } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { useAgendaHistory, useAgendaSummary, useSh4b } from "@/data/shared/sh4b-queries";
import { toSh4bError, type AgendaHistoryRow } from "@/data/shared/sh4b";
import { useMsgFormat } from "../../format";

/*
 * SH-4b · Agenda: the server's planned-time summary and a per-entry change history.
 * Both are read from the server only; a refusal is shown as a refusal, never as an empty history.
 */

export function useSh4bErrorText() {
  const t = useTranslations("SharedSh4b.errors");
  return (error: unknown) => {
    const { kind } = toSh4bError(error);
    if (kind === "forbidden") return t("forbidden");
    if (kind === "not-found") return t("notFound");
    if (kind === "conflict") return t("conflict");
    if (kind === "invalid") return t("invalid");
    if (kind === "rate-limited") return t("rateLimited");
    if (kind === "unavailable") return t("unavailable");
    return t("unknown");
  };
}

export function AgendaSummaryLine({ meetingId }: { meetingId: string }) {
  const t = useTranslations("SharedSh4b.summary");
  const f = useMsgFormat();
  const errorText = useSh4bErrorText();
  const summary = useAgendaSummary(meetingId);
  if (!useSh4b() || summary.isPending) return null;
  if (summary.isError)
    return (
      <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
        <span>
          {t("unavailable")} {errorText(summary.error)}
        </span>
        <Button size="sm" variant="ghost" onClick={() => void summary.refetch()}>
          {t("retry")}
        </Button>
      </p>
    );
  const data = summary.data;
  if (!data) return null;
  return (
    <p data-testid="agenda-summary" className="flex flex-wrap items-center gap-x-2 text-xs font-bold text-fg-secondary">
      <span>
        {data.meetingMinutes === null
          ? t("totalNoLength", { planned: f.number(data.totalPlannedMinutes) })
          : t("total", { planned: f.number(data.totalPlannedMinutes), meeting: f.number(Math.round(data.meetingMinutes)) })}
      </span>
      {data.exceedsMeetingLength ? <span className="rounded-pill bg-warning-soft px-2.5 py-0.5 text-warning-text">{t("exceeds")}</span> : null}
    </p>
  );
}

export function AgendaEntryHistoryButton({ meetingId, entryId, title }: { meetingId: string; entryId: string; title: string }) {
  const t = useTranslations("SharedSh4b.history");
  const [open, setOpen] = useState(false);
  if (!useSh4b()) return null;
  return (
    <>
      <Button size="sm" variant="ghost" aria-label={t("openFor", { title })} onClick={() => setOpen(true)}>
        <Icon icon={History} size={16} />
        {t("open")}
      </Button>
      {open ? <HistoryDialog meetingId={meetingId} entryId={entryId} title={title} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function HistoryDialog({ meetingId, entryId, title, onClose }: { meetingId: string; entryId: string; title: string; onClose: () => void }) {
  const t = useTranslations("SharedSh4b.history");
  // One page component per cursor; "Load more" appends the next page below.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t("title", { title })} description={t("description")}>
        <ol className="flex flex-col gap-2">
          {cursors.map((cursor, index) => (
            <HistoryPage key={cursor ?? "first"} meetingId={meetingId} entryId={entryId} cursor={cursor} first={index === 0} last={index === cursors.length - 1} onMore={(next) => setCursors((list) => [...list, next])} />
          ))}
        </ol>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistoryPage({ meetingId, entryId, cursor, first, last, onMore }: { meetingId: string; entryId: string; cursor: string | undefined; first: boolean; last: boolean; onMore: (cursor: string) => void }) {
  const t = useTranslations("SharedSh4b.history");
  const errorText = useSh4bErrorText();
  const page = useAgendaHistory(meetingId, entryId, cursor, true);
  if (page.isPending) return <li className="text-sm text-fg-secondary">{t("loading")}</li>;
  if (page.isError)
    return (
      <li role="alert" className="flex flex-col items-start gap-2 text-sm">
        <span>{errorText(page.error)}</span>
        <Button size="sm" variant="secondary" onClick={() => void page.refetch()}>
          {t("retry")}
        </Button>
      </li>
    );
  const { items, hasMore, nextCursor } = page.data;
  return (
    <>
      {first && items.length === 0 ? <li className="text-sm text-fg-secondary">{t("empty")}</li> : null}
      {items.map((row) => (
        <HistoryRow key={row.id} row={row} />
      ))}
      {last && hasMore && nextCursor ? (
        <li>
          <Button size="sm" variant="secondary" onClick={() => onMore(nextCursor)}>
            {t("more")}
          </Button>
        </li>
      ) : null}
    </>
  );
}

function HistoryRow({ row }: { row: AgendaHistoryRow }) {
  const t = useTranslations("SharedSh4b.history");
  const f = useMsgFormat();
  return (
    <li className="flex flex-col gap-0.5 rounded-2xl bg-subtle p-3 text-sm">
      <span className="font-bold">
        {t("revision", { revision: f.number(row.revision) })}
        {row.updatedAt ? ` · ${f.date(row.updatedAt)} ${f.time(row.updatedAt)}` : ""}
      </span>
      <span className="text-xs text-fg-secondary">{row.updatedBy ? t("by", { name: row.updatedBy }) : t(row.updatedByMemberId === null ? "editorNone" : "editorUnknown")}</span>
      <span>{row.plannedMinutes === null ? t("plannedNone") : t("planned", { minutes: f.number(row.plannedMinutes) })}</span>
      <span>{row.completed ? t("completed") : t("notCompleted")}</span>
      <span dir="auto" className="whitespace-pre-wrap text-fg-secondary">
        {row.notes ? t("notes", { notes: row.notes }) : t("noNotes")}
      </span>
    </li>
  );
}
