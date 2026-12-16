"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { ModerationReport, ReportReason } from "@/data/messaging-domain";
import { useConversationReports, useMessagingMutation } from "@/data/messaging-queries";
import { MessagingError } from "@/data/messaging-repositories";
import { useMsgFormat } from "../format";
import { errorText } from "../message-dialogs";

/*
 * SEC-6 · Reports (conversation info, moderators only — ADR 0046, server-
 * enforced). Conversation and message reports, open first: reason, time,
 * state and, for a message report, a link to the message inside my own
 * history window. Resolve once (optional note; required for a message
 * report). Removing a message stays the existing Moderate action on the
 * message. Reporters stay anonymous, as the report dialog promises.
 */

const REASONS: readonly ReportReason[] = ["spam", "harassment", "other"];

/** `canModerate`: the Moderate action exists on this conversation's messages (the hint points to it only then). */
export function ReportsTab({ conversationId, messageHref, canModerate }: { conversationId: string; messageHref: (messageId: string) => string; canModerate: boolean }) {
  const t = useTranslations("Msg.info.reports");
  const tMsg = useTranslations("Msg");
  const reports = useConversationReports(conversationId);
  if (reports.isPending) return <p className="text-sm text-fg-secondary">{t("loading")}</p>;
  if (reports.isError) {
    const refused = reports.error instanceof MessagingError && (reports.error.code === "forbidden" || reports.error.code === "not-found");
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-fg-secondary">{refused ? t("forbidden") : errorText(tMsg as never, reports.error)}</p>
        {!refused ? (
          <Button size="sm" variant="secondary" onClick={() => void reports.refetch()}>
            {t("retry")}
          </Button>
        ) : null}
      </div>
    );
  }
  if (reports.data.length === 0) return <p className="text-sm text-fg-secondary">{t("empty")}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {reports.data.map((report) => (
        <ReportRow key={report.id} conversationId={conversationId} report={report} messageHref={messageHref} canModerate={canModerate} />
      ))}
    </ul>
  );
}

function ReportRow({ conversationId, report, messageHref, canModerate }: { conversationId: string; report: ModerationReport; messageHref: (messageId: string) => string; canModerate: boolean }) {
  const t = useTranslations("Msg.info.reports");
  const tReasons = useTranslations("Msg.report.reasons");
  const tMsg = useTranslations("Msg");
  const f = useMsgFormat();
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  const resolve = useMessagingMutation((repo, resolution: string) => repo.conversations.resolveReport(conversationId, report, resolution));
  const needsNote = report.kind === "message";
  const missing = needsNote && !note.trim();
  const reason = report.reason && (REASONS as readonly string[]).includes(report.reason) ? tReasons(report.reason as ReportReason) : report.reason;
  return (
    <li className="flex flex-col gap-2 rounded-2xl bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{report.kind === "message" ? t("aboutMessage") : t("aboutConversation")}</span>
        <span className={report.state === "open" ? "rounded-pill bg-warning-soft px-2 text-xs font-semibold text-warning-text" : "rounded-pill bg-success-soft px-2 text-xs font-semibold text-success-text"}>
          {report.state === "open" ? t("open") : t("resolved")}
        </span>
        <span className="ms-auto text-xs text-fg-secondary">{f.listTime(report.at)}</span>
      </div>
      {reason ? (
        <p className="text-xs text-fg-secondary">
          {t("reason")}: <bdi>{reason}</bdi>
        </p>
      ) : null}
      {report.messageId ? (
        <Link href={messageHref(report.messageId)} className="self-start text-xs font-bold text-fg underline">
          {t("openMessage")}
        </Link>
      ) : null}
      {report.state === "resolved" && report.resolution ? (
        <p className="text-xs text-fg-secondary">
          {t("resolution")}: <bdi>{report.resolution}</bdi>
        </p>
      ) : null}
      {report.state === "open" && !resolving ? (
        <Button size="sm" variant="secondary" className="self-start" onClick={() => setResolving(true)}>
          {t("resolve")}
        </Button>
      ) : null}
      {report.state === "open" && resolving ? (
        <form
          method="post"
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (missing || resolve.isPending) return;
            resolve.mutate(note, {
              onSuccess: () => {
                toast({ title: t("done") });
                setResolving(false);
              },
              onError: (error) => toast({ title: errorText(tMsg as never, error), tone: "danger" }),
            });
          }}
        >
          <Field invalid={touched && missing}>
            <FieldLabel>{needsNote ? t("noteRequired") : t("noteOptional")}</FieldLabel>
            <Textarea dir="auto" maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
            {touched && missing ? <FieldError>{t("noteMissing")}</FieldError> : <FieldDescription>{report.messageId && canModerate ? t("moderateHint") : t("noteHint")}</FieldDescription>}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={resolve.isPending}>
              {t("resolve")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setResolving(false)}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}
