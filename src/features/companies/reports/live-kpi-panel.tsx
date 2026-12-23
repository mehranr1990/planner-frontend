"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { newIdempotencyKey } from "@/api/client";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { toast } from "@/components/ui/toast";
import { useRecordKpiObservation, useReportingKpiObservations } from "@/data/company-reporting-queries";
import { kpiProblem, KPI_METRIC_MAX, KPI_SOURCE_MAX, KPI_UNIT_MAX } from "@/data/company-reporting-repo";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { convertDigits } from "@/lib/locale/digits";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { instantRange, ReportingError } from "./reporting-support";

/*
 * P06-D · CO-13 KPI observations (live): the observations a manager recorded inside the chosen range (cursor pages) and
 * the form that records one. Who may record is the server's rule (Owner / Org Admin, or the department's own manager);
 * the control is hidden for others and the server decides again. An observation can never be edited or removed, so the
 * form says so before it is sent. The period is chosen as two days: it starts at the start of the first day and ends
 * at the end of the last day, or now when that day is today (the server refuses a period that ends in the future).
 */

const PERIODS = [30, 90, 365] as const;
type Period = (typeof PERIODS)[number];

const startOfDay = (day: string) => new Date(`${day}T00:00:00`);

/** [start, end) instants of the two chosen days; the end never passes `now`. */
function periodOf(startDay: string, endDay: string, now: number): { periodStart: string; periodEnd: string } | null {
  if (!startDay || !endDay) return null;
  const start = startOfDay(startDay);
  const after = startOfDay(endDay);
  after.setDate(after.getDate() + 1);
  if (Number.isNaN(start.getTime()) || Number.isNaN(after.getTime())) return null;
  return { periodStart: start.toISOString(), periodEnd: new Date(Math.min(after.getTime(), now)).toISOString() };
}

export function LiveKpiPanel({ departmentId, name, canRecord }: { departmentId: string | null; name: string; canRecord: boolean }) {
  const t = useTranslations("CompanyReporting.kpi");
  const tr = useTranslations("CompanyReporting");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const format = useCompanyFormat(null);
  const [period, setPeriod] = useState<Period>(365);
  const [stamp, setStamp] = useState(() => Date.now());
  const [recording, setRecording] = useState(false);
  const range = useMemo(() => instantRange(period, stamp), [period, stamp]);
  const query = useReportingKpiObservations(company.id, departmentId, range);
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];
  const day = (instant: string) => format.day(instant.slice(0, 10), "short");
  return (
    <ProductCard as="section" aria-labelledby="live-kpi" className="gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="live-kpi" className="type-title text-fg">
            {t("title")}
          </h2>
          <p className="text-xs text-fg-secondary">{t("body")}</p>
        </div>
        {canRecord && writable ? (
          <Button size="sm" className="gap-1.5" onClick={() => setRecording(true)}>
            <Icon icon={Plus} size={14} />
            {t("record")}
          </Button>
        ) : null}
      </div>
      {!canRecord ? <p className="text-xs text-fg-muted">{t("managersOnly")}</p> : !writable ? <p className="text-xs text-fg-muted">{t("readOnly")}</p> : null}
      <Segmented<`${Period}`>
        label={tr("window.label")}
        value={`${period}`}
        onValueChange={(next) => {
          setPeriod(Number(next) as Period);
          setStamp(Date.now());
        }}
        options={PERIODS.map((days) => ({ value: `${days}` as const, label: tr(`window.last${days}`) }))}
        size="sm"
      />
      {query.isError ? <ReportingError error={query.error} /> : null}
      {!query.data && !query.isError ? <AccessLoading /> : null}
      {query.data && rows.length === 0 ? <EmptyState title={t("empty")} description={t("emptyBody")} size="compact" /> : null}
      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">{t("table")}</caption>
            <thead className="text-xs font-semibold text-fg-muted">
              <tr>
                {(["metric", "value", "period", "source", "recordedAt"] as const).map((key) => (
                  <th key={key} scope="col" className={key === "value" ? "pb-2 text-end font-semibold" : "pb-2 text-start font-semibold"}>
                    {t(`col.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-line">
                  <th scope="row" className="py-2.5 pe-3 text-start font-semibold text-fg">
                    <bdi>{row.metric}</bdi>
                  </th>
                  <td className="py-2.5 pe-3 text-end tabular text-fg">
                    <bdi>{convertDigits(row.value, format.digits)}</bdi> <bdi className="text-xs text-fg-secondary">{row.unit}</bdi>
                  </td>
                  <td className="py-2.5 pe-3 text-xs text-fg-secondary">
                    {day(row.periodStart)} – {day(row.periodEnd)}
                  </td>
                  <td className="py-2.5 pe-3 text-fg">
                    <bdi>{row.source}</bdi>
                  </td>
                  <td className="py-2.5 text-xs text-fg-secondary">{day(row.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {query.hasNextPage ? (
        <Button size="sm" variant="secondary" className="self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? tr("loadingMore") : tr("loadMore")}
        </Button>
      ) : null}
      {recording ? (
        <RecordDialog
          departmentId={departmentId}
          name={name}
          onClose={() => setRecording(false)}
          onRecorded={() => {
            setStamp(Date.now());
            setRecording(false);
          }}
        />
      ) : null}
    </ProductCard>
  );
}

function RecordDialog({ departmentId, name, onClose, onRecorded }: { departmentId: string | null; name: string; onClose: () => void; onRecorded: () => void }) {
  const t = useTranslations("CompanyReporting.kpi");
  const { company } = useCompany();
  const record = useRecordKpiObservation(company.id);
  const [metric, setMetric] = useState("");
  const [source, setSource] = useState("");
  const [unit, setUnit] = useState("");
  const [value, setValue] = useState("");
  const [startDay, setStartDay] = useState("");
  const [endDay, setEndDay] = useState("");
  const [touched, setTouched] = useState(false);
  // One id per distinct input: a retry replays the same request (resource id and Idempotency-Key).
  const held = useRef<{ fingerprint: string; id: string } | null>(null);
  const [openedAt] = useState(() => Date.now());
  const draft = (now: number) => {
    const period = periodOf(startDay, endDay, now);
    return { metric, source, unit, value, periodStart: period?.periodStart ?? "", periodEnd: period?.periodEnd ?? "" };
  };
  const problem = kpiProblem(draft(openedAt));
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent title={t("recordTitle")} description={`${name} · ${t("recordBody")}`}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (problem) return;
            const input = draft(Date.now());
            const fingerprint = JSON.stringify(input);
            if (!held.current || held.current.fingerprint !== fingerprint) held.current = { fingerprint, id: newIdempotencyKey() };
            record.mutate(
              { departmentId, input: { actionId: held.current.id, ...input } },
              {
                onSuccess: () => {
                  toast({ title: t("recorded") });
                  onRecorded();
                },
              },
            );
          }}
        >
          <Field invalid={touched && (problem === "metric-required" || problem === "metric-too-long")}>
            <FieldLabel>{t("metric")}</FieldLabel>
            <Input dir="auto" autoFocus maxLength={KPI_METRIC_MAX} value={metric} onChange={(event) => setMetric(event.target.value)} />
            <FieldDescription>{t("metricHint")}</FieldDescription>
            {touched && problem?.startsWith("metric") ? <FieldError>{t(`errors.${problem as "metric-required"}`)}</FieldError> : null}
          </Field>
          <Field invalid={touched && (problem === "source-required" || problem === "source-too-long")}>
            <FieldLabel>{t("source")}</FieldLabel>
            <Input dir="auto" maxLength={KPI_SOURCE_MAX} value={source} onChange={(event) => setSource(event.target.value)} />
            <FieldDescription>{t("sourceHint")}</FieldDescription>
            {touched && problem?.startsWith("source") ? <FieldError>{t(`errors.${problem as "source-required"}`)}</FieldError> : null}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field invalid={touched && (problem === "value-invalid")}>
              <FieldLabel>{t("value")}</FieldLabel>
              <Input dir="ltr" inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} />
              <FieldDescription>{t("valueHint")}</FieldDescription>
              {touched && problem === "value-invalid" ? <FieldError>{t("errors.value-invalid")}</FieldError> : null}
            </Field>
            <Field invalid={touched && (problem === "unit-required" || problem === "unit-too-long")}>
              <FieldLabel>{t("unit")}</FieldLabel>
              <Input dir="auto" maxLength={KPI_UNIT_MAX} value={unit} onChange={(event) => setUnit(event.target.value)} />
              <FieldDescription>{t("unitHint")}</FieldDescription>
              {touched && problem?.startsWith("unit") ? <FieldError>{t(`errors.${problem as "unit-required"}`)}</FieldError> : null}
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field invalid={touched && (problem === "period-required" || problem === "period-order" || problem === "period-future")}>
              <FieldLabel>{t("periodStart")}</FieldLabel>
              <Input type="date" dir="ltr" value={startDay} onChange={(event) => setStartDay(event.target.value)} />
            </Field>
            <Field invalid={touched && (problem === "period-required" || problem === "period-order" || problem === "period-future")}>
              <FieldLabel>{t("periodEnd")}</FieldLabel>
              <Input type="date" dir="ltr" value={endDay} onChange={(event) => setEndDay(event.target.value)} />
              <FieldDescription>{t("periodHint")}</FieldDescription>
              {touched && problem?.startsWith("period") ? <FieldError>{t(`errors.${problem as "period-order"}`)}</FieldError> : null}
            </Field>
          </div>
          <ReportingError error={record.error} />
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={record.isPending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
