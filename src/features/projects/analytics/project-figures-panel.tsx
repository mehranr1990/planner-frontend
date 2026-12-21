"use client";

import { useTranslations } from "next-intl";
import { useMemo, type ReactNode } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ErrorState, LoadingState } from "@/components/feedback/state-views";
import { getPlannerNow } from "@/data/clock";
import { useProjectFigures } from "@/data/personal-services-queries";
import { useProjectFormat } from "../format";
import { useProject } from "../project-gate";

/*
 * Server-reported effort and risk (GET reports/current) for the last 30 days. Task counts, completion, timeliness,
 * cycle time, throughput and assignees live in the charts above, from the same server source; nothing is repeated
 * here. The Client computes nothing: an unknown value reads "Unknown". Project workload is a separate module (P04).
 */
const DAY = 86_400_000;

function Tile({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-row bg-subtle px-3 py-2">
      <dt className="text-xs font-semibold text-fg-secondary">{label}</dt>
      <dd className="text-sm font-bold text-fg tabular">{value}</dd>
      {hint ? <dd className="text-xs text-fg-muted">{hint}</dd> : null}
    </div>
  );
}

export function ProjectFiguresPanel() {
  const t = useTranslations("ProjectFigures");
  const { project } = useProject();
  const format = useProjectFormat();
  // One window per mount: a clock read on every render would change the query key and refetch forever.
  const range = useMemo(() => {
    const toAt = getPlannerNow();
    return { fromAt: new Date(Date.parse(toAt) - 30 * DAY).toISOString(), toAt };
  }, []);
  const figures = useProjectFigures(project.id, range);
  const minutes = (value: number | null) => (value === null ? t("unknown") : t("duration", { h: format.number(Math.floor(value / 60)), m: format.number(value % 60) }));
  const data = figures.data;
  return (
    <section aria-labelledby="project-figures" className="flex flex-col gap-3 rounded-[28px] bg-surface p-4">
      <div className="flex flex-col gap-1">
        <h2 id="project-figures" className="text-sm font-bold text-fg">
          {t("title")}
        </h2>
        <p className="text-xs font-medium text-fg-secondary">{t("basis")}</p>
      </div>
      {figures.isPending ? <LoadingState label={t("loading")} /> : null}
      {figures.isError ? <ErrorState title={t("failed")} onRetry={() => void figures.refetch()} /> : null}
      {data && !data.report ? <InlineAlert tone="info" title={t("notServed")} /> : null}
      {data?.report ? (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Tile label={t("estimated")} value={minutes(data.report.estimatedMinutes)} hint={data.report.unknownEstimates > 0 ? t("unknownEstimates", { n: format.number(data.report.unknownEstimates) }) : undefined} />
          <Tile label={t("recorded")} value={minutes(Math.round(data.report.recordedSeconds / 60))} />
          <Tile label={t("risks")} value={format.number(data.report.openRiskCount)} />
          <Tile label={t("issues")} value={format.number(data.report.openIssueCount)} />
        </dl>
      ) : null}
    </section>
  );
}
