"use client";

import { Download, FileDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useReportingExport, useReportingExports, useRequestReportingExport } from "@/data/company-reporting-queries";
import { REPORTING_DATASETS, REPORTING_FORMATS, type ExportPublication, type ReportingDataset, type ReportingExportResult, type ReportingFormat } from "@/data/company-reporting-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { useCompany } from "../company-gate";
import { reportWindow, ReportingError, useInstantText } from "./reporting-support";

/*
 * P06-D · CO-13 Exports tab (live). An export is requested for one dataset, format and period (at most 93 days). The
 * server builds it from what the caller may read and returns the file in that same response, so the Client saves the
 * real response once and keeps that copy in memory only. The history lists what the server says (published, and that
 * no download is offered) and each row can read its own status on demand; nothing is polled because the contract has
 * one state. There is never a "download" for a history row.
 */

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];

function saveFile(file: { blob: Blob; name: string }) {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  URL.revokeObjectURL(url);
}

const sizeLabel = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);

export function LiveExportsTab({ departmentId, name }: { departmentId: string | null; name: string }) {
  const t = useTranslations("CompanyReporting.exports");
  const tr = useTranslations("CompanyReporting");
  const { company } = useCompany();
  const request = useRequestReportingExport(company.id);
  const history = useReportingExports(company.id, departmentId);
  const [dataset, setDataset] = useState<ReportingDataset>("OPERATIONS");
  const [format, setFormat] = useState<ReportingFormat>("CSV");
  const [period, setPeriod] = useState<Period>(30);
  const [latest, setLatest] = useState<ReportingExportResult | null>(null);
  const rows = history.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <ProductCard as="section" aria-labelledby="live-export-new" className="gap-3">
        <h2 id="live-export-new" className="type-title text-fg">
          {t("newTitle")}
        </h2>
        <p className="rounded-row bg-subtle px-3 py-2 text-xs text-fg">{t("rules")}</p>
        <form
          method="post"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            request.mutate(
              { departmentId, input: { dataset, format, window: reportWindow(period) } },
              {
                onSuccess: (result) => {
                  setLatest(result);
                  saveFile(result.file);
                  toast({ title: t("created"), description: t("createdBody") });
                },
              },
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>{t("dataset")}</FieldLabel>
              <Select value={dataset} onValueChange={(next) => setDataset(next as ReportingDataset)}>
                {REPORTING_DATASETS.map((key) => (
                  <SelectItem key={key} value={key}>
                    {t(`datasets.${key}`)}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            <Field>
              <FieldLabel>{t("format")}</FieldLabel>
              <Select value={format} onValueChange={(next) => setFormat(next as ReportingFormat)}>
                {REPORTING_FORMATS.map((key) => (
                  <SelectItem key={key} value={key}>
                    {t(`formats.${key}`)}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          </div>
          <Segmented<`${Period}`>
            label={tr("window.label")}
            value={`${period}`}
            onValueChange={(next) => setPeriod(Number(next) as Period)}
            options={PERIODS.map((days) => ({ value: `${days}` as const, label: tr(`window.last${days}`) }))}
          />
          {format === "JSON" ? <p className="text-xs text-fg-muted">{t("jsonNote")}</p> : null}
          <ReportingError error={request.error} />
          <Button type="submit" className="gap-1.5 self-start" disabled={request.isPending}>
            <Icon icon={Download} size={14} />
            {request.isPending ? t("creating") : t("create")}
          </Button>
        </form>
        {latest ? (
          <div className="flex flex-wrap items-center gap-3 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
            <Icon icon={FileDown} size={15} className="shrink-0 text-fg-secondary" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-bold text-fg">{t("latest")}</span>
              <span className="text-xs text-fg-secondary">
                <bdi>{t("latestBody", { name: latest.file.name, size: sizeLabel(latest.file.blob.size) })}</bdi>
              </span>
            </div>
            <Button size="sm" variant="secondary" onClick={() => saveFile(latest.file)}>
              {t("saveAgain")}
            </Button>
          </div>
        ) : null}
      </ProductCard>
      <ProductCard as="section" aria-labelledby="live-export-history" className="gap-3">
        <h2 id="live-export-history" className="type-title text-fg">
          {t("history")} · {name}
        </h2>
        {history.isError ? <ReportingError error={history.error} /> : null}
        {!history.data && !history.isError ? <AccessLoading /> : null}
        {history.data && rows.length === 0 ? <EmptyState title={t("empty")} description={t("emptyBody")} size="compact" /> : null}
        {rows.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {rows.map((row) => (
              <HistoryRow key={row.id} row={row} departmentId={departmentId} />
            ))}
          </ul>
        ) : null}
        {history.hasNextPage ? (
          <Button size="sm" variant="secondary" className="self-start" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? tr("loadingMore") : tr("loadMore")}
          </Button>
        ) : null}
      </ProductCard>
    </>
  );
}

function HistoryRow({ row, departmentId }: { row: ExportPublication; departmentId: string | null }) {
  const t = useTranslations("CompanyReporting.exports");
  const { company } = useCompany();
  const instant = useInstantText();
  const [asked, setAsked] = useState(false);
  const status = useReportingExport(company.id, departmentId, row.id, asked);
  const shortId = row.id.slice(0, 8);
  return (
    <li className="flex flex-col gap-2 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
      <div className="flex flex-wrap items-center gap-3">
        <Icon icon={Download} size={15} className="shrink-0 text-fg-secondary" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-bold text-fg">
            <bdi>{t("idLabel", { id: shortId })}</bdi>
          </span>
          <span className="text-xs text-fg-secondary">{t("publishedAt", { at: instant(row.publishedAt) })}</span>
        </div>
        <StatusChip tone="success">{t("published")}</StatusChip>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("checkLabel", { id: shortId })}
          disabled={status.isFetching}
          onClick={() => (asked ? void status.refetch() : setAsked(true))}
        >
          {status.isFetching ? t("checking") : t("check")}
        </Button>
      </div>
      {!row.downloadAvailable ? <p className="text-xs text-fg-muted">{t("noDownload")}</p> : null}
      {status.data ? <p className="text-xs text-fg-secondary">{t("checked", { state: t("published"), at: instant(status.data.publishedAt) })}</p> : null}
      {status.isError ? <ReportingError error={status.error} /> : null}
    </li>
  );
}
