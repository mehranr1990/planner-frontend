"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MessagingError } from "@/data/messaging-repositories";
import { useNoticeDeliveries, useSh3Available } from "@/data/shared/sh3-queries";

/*
 * SH-3 · delivery records of one messaging notice (`/messaging-notifications/{noticeId}/deliveries`), opened from a
 * row of the notification bell. Rows are exactly what the server recorded (state, attempts, scheduled time and
 * code); an empty list says so and implies nothing about delivery. Only my own notices have records (other
 * ids answer 404).
 */
export function NoticeDeliveries({ noticeId }: { noticeId: string }) {
  const t = useTranslations("SharedSh3");
  const available = useSh3Available();
  const [open, setOpen] = useState(false);
  if (!available) return null;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`deliveries-${noticeId}`}
        aria-label={t("deliveries.toggleAria")}
        onClick={() => setOpen((value) => !value)}
        className="self-start text-xs font-semibold text-fg-secondary underline hover:text-fg"
      >
        {t("deliveries.toggle")}
      </button>
      <div id={`deliveries-${noticeId}`}>{open ? <Records noticeId={noticeId} /> : null}</div>
    </div>
  );
}

function Records({ noticeId }: { noticeId: string }) {
  const t = useTranslations("SharedSh3");
  const format = useFormatter();
  const records = useNoticeDeliveries(noticeId, true);
  if (records.isPending)
    return (
      <p role="status" className="text-xs text-fg-secondary">
        {t("errors.loading")}
      </p>
    );
  if (records.isError)
    return (
      <div className="flex flex-col items-start gap-1">
        <p role="alert" className="text-xs">
          {records.error instanceof MessagingError && (records.error.code === "not-found" || records.error.code === "forbidden") ? t("deliveries.forbidden") : t("deliveries.error")}
        </p>
        <Button size="sm" variant="ghost" onClick={() => void records.refetch()}>
          {t("errors.retry")}
        </Button>
      </div>
    );
  if (!records.data.length) return <p className="text-xs text-fg-secondary">{t("deliveries.empty")}</p>;
  return (
    <ul aria-label={t("deliveries.title")} className="flex flex-col gap-1 rounded-xl bg-subtle p-2">
      {records.data.map((row) => (
        <li key={row.id} className="flex flex-col text-xs">
          <span className="font-bold">{t(`deliveries.states.${row.state}`)}</span>
          <span className="text-fg-secondary">
            {t("deliveries.attempts", { count: row.attempts })} · {t("deliveries.notBefore", { time: format.dateTime(new Date(row.notBefore), { dateStyle: "medium", timeStyle: "short" }) })}
            {row.code ? ` · ${t("deliveries.code", { code: row.code })}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}
