"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState, UnavailableState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useGovernanceAvailable, useTransferHistory } from "@/data/company-governance-queries";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { governanceErrorKey, isGovernanceRefusal } from "../settings/governance-support";

/*
 * P06-D · department transfer history (Owner / Org Admin; the server refuses everyone else). A seat is moved from the
 * person's file; this lists what the server recorded. The server orders by id, so rows are ordered here by their
 * effective date, newest first, and shown in steps.
 */

const STEP = 20;

export function TransferHistoryPanel() {
  const t = useTranslations("CompanyGovernance.transfers");
  const tErr = useTranslations("CompanyGovernance.errors");
  const tRoles = useTranslations("CompanyGovernance.visibility.roles");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const available = useGovernanceAvailable();
  const history = useTransferHistory(company.id, available);
  const [shown, setShown] = useState(STEP);
  const rows = [...(history.data ?? [])].sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt));
  return (
    <ProductCard as="section" aria-labelledby="transfer-history" className="gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="transfer-history" className="type-title text-fg">
          {t("title")}
        </h2>
        <span className="text-xs font-semibold text-fg-secondary">{t("hint")}</span>
      </div>
      {!available ? (
        <UnavailableState title={t("demo.title")} description={t("demo.body")} titleAs="h3" />
      ) : history.isError ? (
        <ErrorState variant="bare" description={tErr(isGovernanceRefusal(history.error) ? "forbidden" : governanceErrorKey(history.error))} onRetry={() => void history.refetch()} />
      ) : !history.data ? (
        <AccessLoading />
      ) : rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} />
      ) : (
        <>
          <ul className="flex flex-col gap-1.5" aria-label={t("title")}>
            {rows.slice(0, shown).map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-row bg-subtle px-3 py-2 text-sm">
                <bdi className="min-w-0 flex-1 basis-40 font-semibold text-fg">{row.employeeName || t("unnamed")}</bdi>
                <span className="inline-flex items-center gap-1.5 text-fg">
                  <bdi>{row.fromName || t("unknownContext")}</bdi>
                  <Icon icon={ArrowRight} size={13} mirror className="text-fg-muted" />
                  <bdi>{row.toName || t("unknownContext")}</bdi>
                </span>
                <span className="text-xs text-fg-secondary">{tRoles(row.role)}</span>
                <span className="text-xs text-fg-secondary">{format.day(row.effectiveAt)}</span>
              </li>
            ))}
          </ul>
          {rows.length > shown ? (
            <Button variant="secondary" size="sm" className="self-start" onClick={() => setShown((count) => count + STEP)}>
              {t("more")}
            </Button>
          ) : null}
        </>
      )}
    </ProductCard>
  );
}
