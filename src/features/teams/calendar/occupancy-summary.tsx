"use client";

import { useTranslations } from "next-intl";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Skeleton } from "@/components/ui/skeleton";
import { useOccupancy } from "@/data/team-work-queries";
import { useProjectFormat } from "@/features/projects/format";
import { useWorkError } from "@/features/projects/work/task-work-panels";

/*
 * P05 · TM-2 · how much of the shown range the Team's calendars occupy, as the server counts it over the events the
 * viewer may see. It states minutes, never titles or who is busy. Intervals the server could not place are named
 * and are never treated as free time.
 */
export function OccupancySummary({ teamId, from, to }: { teamId: string; from: string; to: string }) {
  const t = useTranslations("TeamCal.occupancy");
  const format = useProjectFormat();
  const message = useWorkError();
  const query = useOccupancy(teamId, from, to);
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2 rounded-[28px] bg-surface p-5">
      <h2 className="text-sm font-bold text-fg">{t("title")}</h2>
      {query.isPending ? <Skeleton className="h-12 rounded-row" /> : null}
      {query.isError ? <InlineAlert tone="warning" title={message(query.error)} /> : null}
      {query.data ? (
        <>
          <p className="text-sm text-fg">
            {t("summary", { events: format.number(query.data.visibleEvents), hours: format.number(Math.round((query.data.occupiedMinutes / 60) * 10) / 10) })}
          </p>
          {query.data.unknownIntervals > 0 ? <p className="text-xs font-medium text-fg-secondary">{t("unknown", { n: format.number(query.data.unknownIntervals) })}</p> : null}
          <p className="text-xs font-medium text-fg-muted">{t("private")}</p>
        </>
      ) : null}
    </section>
  );
}
