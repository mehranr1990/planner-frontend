"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { Segmented } from "@/components/ui/segmented";
import { CompanyPageHeader } from "../company-page-header";
import { LiveAuditTab } from "./live-audit-panel";
import { LiveExportsTab } from "./live-exports-panel";
import { LiveReportsTab } from "./live-reports-panels";
import { useReportingScope } from "./reporting-support";

/*
 * P06-D · CO-13 Reports, exports and audit (live): /companies/[id]/reports?tab=reports · exports · audit. Everything
 * here is for one reporting context (the company root or one department), taken from the header scope chip: the scope
 * narrows, it never widens. The server allows these only to an Owner / Org Admin, or a Dept Manager inside their own
 * department; for anyone else the screen says so and sends no request. There are no invented figures: what the
 * server does not serve is shown as not available.
 */

type Tab = "reports" | "exports" | "audit";

export function LiveReportsScreen() {
  const t = useTranslations("Company.reports");
  const tr = useTranslations("CompanyReporting");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const scope = useReportingScope();
  const raw = params.get("tab");
  const tab: Tab = raw === "exports" || raw === "audit" ? raw : "reports";
  const setTab = (next: Tab) => {
    const search = new URLSearchParams(params.toString());
    search.set("tab", next);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };
  const ok = scope.status === "ok" ? scope : null;
  return (
    <>
      <CompanyPageHeader
        module="reports"
        title={t("title")}
        scope
        actions={
          ok ? (
            <Segmented<Tab>
              label={t("tabs.label")}
              value={tab}
              onValueChange={setTab}
              options={[
                { value: "reports", label: t("tabs.reports") },
                { value: "exports", label: t("tabs.exports") },
                { value: "audit", label: t("tabs.audit") },
              ]}
            />
          ) : undefined
        }
      />
      {scope.status === "loading" ? <AccessLoading /> : null}
      {scope.status === "error" ? <ErrorState onRetry={scope.refetch} /> : null}
      {scope.status === "none" ? <EmptyState title={tr("scope.title")} description={tr("scope.body")} /> : null}
      {scope.status === "forbidden" ? <InlineAlert tone="warning" title={tr("scope.title")} description={tr("scope.forbidden")} /> : null}
      {ok ? (
        <>
          <p className="text-xs font-semibold text-fg-secondary">{ok.fallback ? tr("scope.fallback", { name: ok.context.name }) : tr("scope.shown", { name: ok.context.name })}</p>
          {tab === "reports" ? <LiveReportsTab departmentId={ok.context.departmentId} name={ok.context.name} canRecord={ok.context.manages} /> : null}
          {tab === "exports" ? <LiveExportsTab departmentId={ok.context.departmentId} name={ok.context.name} /> : null}
          {tab === "audit" ? <LiveAuditTab departmentId={ok.context.departmentId} name={ok.context.name} /> : null}
        </>
      ) : null}
    </>
  );
}
