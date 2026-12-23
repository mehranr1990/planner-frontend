"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState, type ReactNode } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { ErrorState, UnavailableState } from "@/components/feedback/state-views";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectItem } from "@/components/ui/select";
import type { OrgChartNode } from "@/data/company-governance-repo";
import { useGovernanceAvailable, useOrganizationChart } from "@/data/company-governance-queries";
import { useCompany } from "../company-gate";
import { governanceErrorKey } from "./governance-support";

/*
 * P06-D · the context the governance panels act on (the company or one department / unit), read from the server's
 * organisation chart. Demo mode has no governance operations: the panels show that as unavailable, never as data.
 */

/** Chart nodes in reading order (parents before their children). */
export function orderedNodes(nodes: readonly OrgChartNode[]): { node: OrgChartNode; depth: number }[] {
  const out: { node: OrgChartNode; depth: number }[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const node of nodes.filter((item) => item.parentScopeId === parent)) {
      out.push({ node, depth });
      visit(node.scopeId, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

/**
 * Loads the chart, keeps one chosen context (the company by default) and renders `children` for it. Shows the
 * unavailable / loading / error state itself so each panel stays about its own content.
 */
export function GovernanceContext({
  label,
  children,
  hidePicker = false,
}: {
  label: string;
  children: (context: { node: OrgChartNode; nodes: OrgChartNode[] }) => ReactNode;
  hidePicker?: boolean;
}) {
  const t = useTranslations("CompanyGovernance");
  const { company } = useCompany();
  const available = useGovernanceAvailable();
  const chart = useOrganizationChart(company.id, available);
  const [chosen, setChosen] = useState<string | undefined>();
  const ordered = useMemo(() => orderedNodes(chart.data ?? []), [chart.data]);
  const node = ordered.find((entry) => entry.node.scopeId === chosen)?.node ?? ordered[0]?.node;
  // A context that left the chart (for example a deleted department) falls back to the company, as `node` above.

  if (!available) return <UnavailableState title={t("demo.title")} description={t("demo.body")} titleAs="h3" />;
  if (chart.isError) return <ErrorState description={t(`errors.${governanceErrorKey(chart.error)}`)} onRetry={() => void chart.refetch()} />;
  if (!chart.data) return <AccessLoading />;
  if (!node) return <UnavailableState title={t("context.none")} titleAs="h3" />;
  return (
    <div className="flex flex-col gap-4">
      {hidePicker ? null : (
        <Field className="max-w-md">
          <FieldLabel>{label}</FieldLabel>
          <Select value={node.scopeId} onValueChange={setChosen}>
            {ordered.map(({ node: item, depth }) => (
              <SelectItem key={item.scopeId} value={item.scopeId}>
                <bdi>{`${depth > 0 ? "— ".repeat(depth) : ""}${item.title}`}</bdi>
                {item.kind === "company" ? null : ` · ${t(`context.kind.${item.kind}`)}`}
              </SelectItem>
            ))}
          </Select>
        </Field>
      )}
      {children({ node, nodes: chart.data })}
    </div>
  );
}
