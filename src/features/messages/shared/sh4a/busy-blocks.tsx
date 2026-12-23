"use client";

import { CalendarOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { Icon } from "@/components/ui/icon";
import type { MsgSource } from "@/data/messaging-domain";
import { Sh4aError } from "@/data/shared/sh4a";
import { useSh4aBusy } from "@/data/shared/sh4a-queries";
import { useShared } from "@/data/shared/use-shared";
import { instantAtTime } from "@/lib/dates/clock-time";
import { useMsgFormat } from "../../format";
import { useSh4aErrorText } from "./sh4a-error-text";

/*
 * SH-4a · OD-12 free/busy in a source calendar. One-off timed busy blocks are merged into the calendar's
 * meeting list by the repository (as anonymous "Busy" rows); this adds what that list cannot show: all-day
 * blocks and recurring series (named, not expanded), and an honest error when the busy read fails.
 * The server serves only schedule + recurrence — there is never a title, description or attendee to show.
 */
export function Sh4aBusyBlocks({ source, from, to }: { source: MsgSource; from: string; to: string }) {
  const t = useTranslations("SharedSh4a.busyCalendar");
  const text = useSh4aErrorText();
  const f = useMsgFormat();
  const shared = useShared();
  const busy = useSh4aBusy(source, shared !== undefined);
  if (!shared || source.kind === "personal") return null;
  if (busy.isError) {
    // 403 / 404: this person may not read the source's free/busy — nothing to say. Anything else is reported.
    if (busy.error instanceof Sh4aError && (busy.error.status === 403 || busy.error.status === 404)) return null;
    return <InlineAlert tone="warning" title={t("failed")} description={text(busy.error)} action={<InlineAlertAction onClick={() => void busy.refetch()}>{t("retry")}</InlineAlertAction>} className="mt-2" />;
  }
  const blocks = busy.data ?? [];
  const allDay = blocks.filter((block) => block.kind === "ALL_DAY" && !block.recurring && block.start && block.end && instantAtTime(block.start, "00:00") < to && instantAtTime(block.end, "23:59") > from);
  const recurring = blocks.filter((block) => block.recurring).length;
  if (allDay.length === 0 && recurring === 0) return null;
  return (
    <ul aria-label={t("label")} className="mt-2 flex flex-col gap-1.5">
      {allDay.map((block, index) => (
        <li key={`${block.start}-${index}`} className="flex items-center gap-2 rounded-2xl bg-subtle px-3 py-2 text-sm text-fg-secondary">
          <Icon icon={CalendarOff} size={16} />
          <span>{t("allDay", { start: f.date(instantAtTime(block.start!, "12:00"), "short"), end: f.date(instantAtTime(block.end!, "12:00"), "short") })}</span>
        </li>
      ))}
      {recurring > 0 ? (
        <li className="flex items-center gap-2 rounded-2xl bg-subtle px-3 py-2 text-sm text-fg-secondary">
          <Icon icon={CalendarOff} size={16} />
          <span>{t("recurring", { count: f.number(recurring) })}</span>
        </li>
      ) : null}
    </ul>
  );
}
