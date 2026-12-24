"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { TeamEventDetail } from "@/data/team-domain";
import { useRsvpSummary, useTeamMeetingTools } from "@/data/team-work-queries";
import { useTeamWritable } from "../team-gate";
import { RepositoryError } from "@/data/repositories";
import { useProjectFormat } from "@/features/projects/format";

/*
 * P05 · TM-2 · meeting depth on the event card (live mode: the event carries its meeting). The RSVP summary is the
 * server's count (never re-derived), invitations can be revoked by whoever may edit the event, and a recurring
 * meeting can be canceled from this occurrence on. Every action is a real server write that reports its outcome.
 */

interface Reasons {
  conflict: string;
  forbidden: string;
  failed: string;
}
const reason = (error: unknown, texts: Reasons): string =>
  error instanceof RepositoryError && error.code === "conflict" ? texts.conflict : error instanceof RepositoryError && error.code === "forbidden" ? texts.forbidden : texts.failed;

export function RsvpSummaryLine({ teamId, event }: { teamId: string; event: TeamEventDetail }) {
  const t = useTranslations("TeamCal.meeting");
  const format = useProjectFormat();
  const summary = useRsvpSummary(teamId, event.meeting?.id ?? null, event.meeting?.recurrenceKey ?? null);
  if (!event.meeting) return null;
  if (summary.isPending) return <span className="text-xs font-medium text-fg-muted">{t("loading")}</span>;
  if (summary.isError || !summary.data) return <span className="text-xs font-medium text-fg-muted">{t("summaryUnavailable")}</span>;
  const data = summary.data;
  return (
    <span className="text-xs font-medium text-fg-secondary">
      {t("summary", { accepted: format.number(data.accepted), maybe: format.number(data.maybe), declined: format.number(data.declined), pending: format.number(data.pending) })}
    </span>
  );
}

/** Who was invited and what they answered; whoever may edit the event can revoke an invitation. */
export function InvitationList({ teamId, event }: { teamId: string; event: TeamEventDetail }) {
  const t = useTranslations("TeamCal.meeting");
  const tRsvp = useTranslations("TeamCal.rsvp");
  const tools = useTeamMeetingTools(teamId);
  const writable = useTeamWritable();
  const [error, setError] = useState<string | null>(null);
  const invitees = event.invitees.filter((invitee) => invitee.invitationId);
  // Individual answers belong to the organizer and work managers (the server also returns only your own to anyone else).
  if (!event.meeting || !event.can.edit || invitees.length === 0) return null;
  const meetingId = event.meeting.id;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("invitations")}</h3>
      <ul className="flex flex-col divide-y divide-hairline">
        {invitees.map((invitee) => (
          <li key={invitee.invitationId} className="flex min-h-11 items-center gap-2 text-sm text-fg">
            <bdi className="min-w-0 flex-1 truncate font-semibold">{invitee.person.name}</bdi>
            <span className="shrink-0 text-xs text-fg-secondary">{invitee.rsvp ? tRsvp(invitee.rsvp) : t("waiting")}</span>
            {writable && event.can.edit ? (
              <ConfirmDialog
                tone="destructive"
                title={t("revoke.title")}
                description={t("revoke.body", { name: invitee.person.name })}
                confirmLabel={t("revoke.confirm")}
                cancelLabel={t("revoke.keep")}
                error={error}
                onOpenChange={(open) => (open ? undefined : setError(null))}
                onConfirm={async () => {
                  setError(null);
                  try {
                    await tools.revoke.mutateAsync({ meetingId, invitationId: invitee.invitationId! });
                    toast({ title: t("revoke.done", { name: invitee.person.name }) });
                  } catch (cause) {
                    setError(reason(cause, { conflict: t("revoke.conflict"), forbidden: t("revoke.forbidden"), failed: t("revoke.failed") }));
                    throw cause;
                  }
                }}
                trigger={
                  <Button variant="ghost" size="sm" disabled={tools.revoke.isPending} aria-label={t("revoke.aria", { name: invitee.person.name })}>
                    {t("revoke.action")}
                  </Button>
                }
              />
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Recurring meeting: cancel this occurrence and every later one; earlier occurrences stay. */
export function CancelFutureButton({ teamId, event }: { teamId: string; event: TeamEventDetail }) {
  const t = useTranslations("TeamCal.meeting.future");
  const tools = useTeamMeetingTools(teamId);
  const writable = useTeamWritable();
  const [error, setError] = useState<string | null>(null);
  if (!writable || !event.can.cancelFuture || !event.meeting?.recurrenceKey) return null;
  const { eventId, recurrenceKey } = event.meeting;
  return (
    <ConfirmDialog
      tone="destructive"
      title={t("title")}
      description={t("body", { title: event.title })}
      confirmLabel={t("confirm")}
      cancelLabel={t("keep")}
      error={error}
      onOpenChange={(open) => (open ? undefined : setError(null))}
      onConfirm={async () => {
        setError(null);
        try {
          await tools.cancelFuture.mutateAsync({ eventId, recurrenceKey: recurrenceKey! });
          toast({ title: t("done") });
        } catch (cause) {
          setError(reason(cause, { conflict: t("conflict"), forbidden: t("forbidden"), failed: t("failed") }));
          throw cause;
        }
      }}
      trigger={
        <Button variant="ghost" size="sm" className="self-start" disabled={tools.cancelFuture.isPending}>
          {t("action")}
        </Button>
      }
    />
  );
}
