"use client";

import { LockKeyhole } from "lucide-react";
import { useTranslations } from "next-intl";
import { AccessLoading } from "@/components/feedback/access-state";
import { ErrorState } from "@/components/feedback/state-views";
import { Icon } from "@/components/ui/icon";
import type { Department } from "@/data/company-domain";
import type { OrgChartNode } from "@/data/company-governance-repo";
import { useOrganizationChart } from "@/data/company-governance-queries";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { cn } from "@/lib/cn";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { governanceErrorKey } from "../settings/governance-support";

/*
 * P06-D · the organisation chart as the server states it (GET organization-chart). An administrator also sees the
 * contexts they may not read, as "Restricted" cards with no counts or managers; nothing hidden is inferred. The chart
 * carries no display names, so a manager is named from the department list when it knows them, otherwise counted.
 */

export function LiveOrgChart({ departments }: { departments: Department[] }) {
  const t = useTranslations("CompanyGovernance.chart");
  const tErr = useTranslations("CompanyGovernance.errors");
  const { company } = useCompany();
  const chart = useOrganizationChart(company.id);
  if (chart.isError) return <ErrorState description={tErr(governanceErrorKey(chart.error))} onRetry={() => void chart.refetch()} />;
  if (!chart.data) return <AccessLoading />;
  const nodes = chart.data;
  const root = nodes.find((node) => node.parentScopeId === null);
  return (
    <ProductCard as="section" aria-label={t("label")} className="items-center gap-6 overflow-x-auto">
      {root ? <Card node={root} departments={departments} tone="root" /> : null}
      <ul className="flex w-full flex-wrap justify-center gap-3">
        {root
          ? nodes
              .filter((node) => node.parentScopeId === root.scopeId)
              .map((node) => (
                <li key={node.scopeId} className="flex min-w-36 flex-col items-center gap-2">
                  <Card node={node} departments={departments} tone="department" />
                  <Branch parent={node.scopeId} nodes={nodes} departments={departments} />
                </li>
              ))
          : null}
      </ul>
      <p className="text-xs text-fg-muted">{t("note")}</p>
    </ProductCard>
  );
}

function Branch({ parent, nodes, departments }: { parent: string; nodes: OrgChartNode[]; departments: Department[] }) {
  const kids = nodes.filter((node) => node.parentScopeId === parent);
  if (kids.length === 0) return null;
  return (
    <ul className="flex w-full flex-col items-center gap-2">
      {kids.map((node) => (
        <li key={node.scopeId} className="flex w-full flex-col items-center gap-2">
          <Card node={node} departments={departments} tone="unit" />
          <Branch parent={node.scopeId} nodes={nodes} departments={departments} />
        </li>
      ))}
    </ul>
  );
}

function Card({ node, departments, tone }: { node: OrgChartNode; departments: Department[]; tone: "root" | "department" | "unit" }) {
  const t = useTranslations("CompanyGovernance.chart");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const named = departments.find((dept) => dept.id === node.scopeId)?.managerName ?? node.managers.map((manager) => manager.name).filter(Boolean).join(", ");
  const managers = named || (node.managers.length > 0 ? t("managers", { n: format.number(node.managers.length) }) : "");
  return (
    <div
      className={cn(
        "w-full rounded-card-sm px-4 py-3 text-center",
        tone === "root" ? "w-auto bg-scope-deep text-on-accent" : tone === "department" ? "bg-scope-soft text-scope-deep" : "rounded-row bg-subtle px-3 py-2 text-fg",
      )}
    >
      <p className={cn("flex items-center justify-center gap-1.5 font-bold", tone === "unit" ? "text-xs" : "text-sm")}>
        {node.restricted ? <Icon icon={LockKeyhole} size={13} className="shrink-0" /> : null}
        <bdi>{node.title}</bdi>
      </p>
      <p className="text-xs">
        {node.restricted ? (
          t("restricted")
        ) : (
          <>
            {managers ? <bdi>{managers}</bdi> : t("noManagers")} · {node.memberCount === null ? "—" : t("people", { n: format.number(node.memberCount) })}
          </>
        )}
      </p>
    </div>
  );
}
