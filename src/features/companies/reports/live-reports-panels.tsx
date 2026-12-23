"use client";

import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState, type ReactNode } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Segmented } from "@/components/ui/segmented";
import { useReportingAnalytics, useReportingOperations } from "@/data/company-reporting-queries";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { LiveKpiPanel } from "./live-kpi-panel";
import { instantRange, reportWindow, ReportingError, useInstantText } from "./reporting-support";

/*
 * P06-D · CO-13 Reports tab (live): the operations report (every figure the contract serves) and the department
 * analytics (counts as served; what the server does not report is said as not available), both for the period
 * chosen here, then the KPI observations. All of it is for the reporting context the screen resolved.
 */

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-row bg-subtle px-3 py-2.5">
      <dt className="text-xs font-semibold text-fg-secondary">{label}</dt>
      <dd className="text-lg font-bold tabular text-fg">{value}</dd>
      {hint ? <dd className="text-xs text-fg-muted">{hint}</dd> : null}
    </div>
  );
}

export function LiveReportsTab({ departmentId, name, canRecord }: { departmentId: string | null; name: string; canRecord: boolean }) {
  const t = useTranslations("CompanyReporting");
  const [period, setPeriod] = useState<Period>(30);
  const [stamp, setStamp] = useState(() => Date.now());
  const span = useMemo(() => reportWindow(period), [period, stamp]); // eslint-disable-line react-hooks/exhaustive-deps -- the stamp re-reads "today" on refresh
  const range = useMemo(() => instantRange(period, stamp), [period, stamp]);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<`${Period}`>
          label={t("window.label")}
          value={`${period}`}
          onValueChange={(next) => setPeriod(Number(next) as Period)}
          options={PERIODS.map((days) => ({ value: `${days}` as const, label: t(`window.last${days}`) }))}
        />
        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setStamp(Date.now())}>
          <Icon icon={RefreshCw} size={14} />
          {t("refresh")}
        </Button>
      </div>
      <OperationsPanel departmentId={departmentId} span={span} />
      <AnalyticsPanel departmentId={departmentId} range={range} />
      <LiveKpiPanel departmentId={departmentId} name={name} canRecord={canRecord} />
    </>
  );
}

function OperationsPanel({ departmentId, span }: { departmentId: string | null; span: ReturnType<typeof reportWindow> }) {
  const t = useTranslations("CompanyReporting.operations");
  const { company } = useCompany();
  const format = useCompanyFormat(null);
  const instant = useInstantText();
  const query = useReportingOperations(company.id, departmentId, span);
  const data = query.data;
  return (
    <ProductCard as="section" aria-labelledby="live-operations" className="gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id="live-operations" className="type-title text-fg">
          {t("title")}
        </h2>
        <p className="text-xs text-fg-secondary">{t("body")}</p>
      </div>
      {query.isError ? <ReportingError error={query.error} /> : null}
      {!data && !query.isError ? <AccessLoading /> : null}
      {data ? (
        <>
          <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label={t("members")} value={format.number(data.memberCount)} />
            <Stat label={t("profiles")} value={format.number(data.profileCount)} />
            <Stat label={t("hours")} value={t("hoursValue", { hours: format.number(Math.round((data.availableMinutes / 60) * 10) / 10) })} />
            <Stat label={t("resources")} value={format.number(data.resourceCount)} />
            <Stat label={t("allocations")} value={format.number(data.activeAllocationCount)} />
            <Stat label={t("knownDays")} value={format.number(data.knownCapacityDays)} />
            <Stat label={t("unknownDays")} value={format.number(data.unknownCapacityDays)} hint={t("unknownNote")} />
          </dl>
          <p className="text-xs text-fg-muted">
            {(data.basis === "CURRENT_ADMISSIONS_AND_EXPLICIT_COMPANY_PLANNING" ? t("basis.CURRENT_ADMISSIONS_AND_EXPLICIT_COMPANY_PLANNING") : data.basis)} · {format.day(data.fromDate)} – {format.day(data.toDate)} · {t("generated", { at: instant(data.generatedAt) })}
          </p>
        </>
      ) : null}
    </ProductCard>
  );
}

function AnalyticsPanel({ departmentId, range }: { departmentId: string | null; range: ReturnType<typeof instantRange> }) {
  const t = useTranslations("CompanyReporting.analytics");
  const { company } = useCompany();
  const format = useCompanyFormat(null);
  const instant = useInstantText();
  const query = useReportingAnalytics(company.id, departmentId, range);
  const data = query.data;
  return (
    <ProductCard as="section" aria-labelledby="live-analytics" className="gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id="live-analytics" className="type-title text-fg">
          {t("title")}
        </h2>
        <p className="text-xs text-fg-secondary">{t("body")}</p>
      </div>
      {query.isError ? <ReportingError error={query.error} /> : null}
      {!data && !query.isError ? <AccessLoading /> : null}
      {data ? (
        <>
          <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label={t("goals")} value={format.number(data.goals)} />
            <Stat label={t("kpis")} value={format.number(data.kpiObservations)} />
            <Stat label={t("members")} value={format.number(data.activeMembers)} />
            <Stat label={t("units")} value={format.number(data.units)} />
            <Stat label={t("resources")} value={format.number(data.resources)} />
            <Stat label={t("transfers")} value={format.number(data.transfers)} />
            <Stat label={t("approved")} value={format.number(data.approvalThroughput.approved)} />
            <Stat label={t("rejected")} value={format.number(data.approvalThroughput.rejected)} />
            <Stat label={t("canceled")} value={format.number(data.approvalThroughput.canceled)} />
            <Stat label={t("reviewsSubmitted")} value={format.number(data.reviewCompletion.submitted)} />
            <Stat label={t("reviewsCompleted")} value={format.number(data.reviewCompletion.completed)} />
            <Stat label={t("reviewsTotal")} value={format.number(data.reviewCompletion.total)} />
          </dl>
          <dl className="grid gap-2 sm:grid-cols-2">
            <Stat label={t("work")} value={<span className="text-sm font-semibold text-fg-secondary">{t("workValue")}</span>} />
            <Stat label={t("finance")} value={<span className="text-sm font-semibold text-fg-secondary">{t("financeValue")}</span>} />
          </dl>
          <p className="text-xs text-fg-muted">
            {t("snapshot", { at: instant(data.snapshotAt) })} · {t("private")}
          </p>
        </>
      ) : null}
    </ProductCard>
  );
}
