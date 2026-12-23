"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { PillGroup } from "@/components/ui/pills";
import { useReportingAudit } from "@/data/company-reporting-queries";
import type { AuditKind } from "@/data/company-reporting-repo";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { ReportingError, useInstantText } from "./reporting-support";

/*
 * P06-D · CO-13 Audit tab (live). The server returns audit events as cursor pages with no filter, so the kind filter
 * narrows only the rows already loaded (said on screen) and older events come from "Load more". Actor names and
 * resource ids are shown as served; an event with no named actor says so. Read-only: nothing here edits the log.
 */

type Filter = "all" | AuditKind;
const KINDS: AuditKind[] = ["export", "report", "policy", "file", "approval", "ownership", "other"];

export function LiveAuditTab({ departmentId, name }: { departmentId: string | null; name: string }) {
  const t = useTranslations("CompanyReporting.audit");
  const tr = useTranslations("CompanyReporting");
  const { company } = useCompany();
  const format = useCompanyFormat(null);
  const instant = useInstantText();
  const audit = useReportingAudit(company.id, departmentId);
  const [filter, setFilter] = useState<Filter>("all");
  if (audit.isError) return <ReportingError error={audit.error} />;
  if (!audit.data) return <AccessLoading />;
  const all = audit.data.pages.flatMap((page) => page.items);
  const rows = all.filter((row) => filter === "all" || row.kind === filter);
  return (
    <ProductCard as="section" aria-label={t("title")} className="gap-3 overflow-x-auto">
      <div className="flex flex-col gap-0.5">
        <h2 className="type-title text-fg">
          {t("title")} · {name}
        </h2>
        <p className="text-xs text-fg-secondary">{t("note")}</p>
      </div>
      {all.length === 0 ? (
        <EmptyState title={t("empty")} size="compact" />
      ) : (
        <>
          <PillGroup<Filter>
            label={t("filter")}
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: "all", label: t("all"), count: all.length },
              ...KINDS.map((key) => ({ value: key, label: t(`kind.${key}`), count: all.filter((row) => row.kind === key).length })),
            ]}
          />
          {rows.length === 0 ? (
            <p className="text-sm text-fg-secondary">{t("noMatch")}</p>
          ) : (
            <table className="w-full min-w-[36rem] text-sm">
              <caption className="sr-only">{t("title")}</caption>
              <thead className="text-xs font-semibold text-fg-muted">
                <tr>
                  {(["when", "who", "action", "subject"] as const).map((key) => (
                    <th key={key} scope="col" className="pb-2 text-start font-semibold">
                      {t(`col.${key}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t border-line">
                    <td className="py-2.5 pe-3 text-xs text-fg-secondary">{instant(row.at)}</td>
                    <td className="py-2.5 pe-3 text-fg">{row.who ? <bdi>{row.who}</bdi> : <span className="text-fg-muted">{t("noActor")}</span>}</td>
                    <td className="py-2.5 pe-3 text-fg">
                      <bdi>{row.action}</bdi>
                    </td>
                    <td className="py-2.5 text-xs text-fg-secondary">
                      <bdi dir="ltr">{row.subject ?? ""}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-fg-muted">{t("loaded", { n: format.number(all.length) })}</span>
        {audit.hasNextPage ? (
          <Button size="sm" variant="secondary" disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
            {audit.isFetchingNextPage ? tr("loadingMore") : tr("loadMore")}
          </Button>
        ) : null}
      </div>
    </ProductCard>
  );
}
