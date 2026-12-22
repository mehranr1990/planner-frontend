"use client";

import { Archive, ArchiveRestore, BellRing, Pencil, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Segmented } from "@/components/ui/segmented";
import { toast } from "@/components/ui/toast";
import { useBudgetAlerts, useBudgetRows, useSetBudgetArchived } from "@/data/company-budget-queries";
import { barPercent, type BudgetRow } from "@/data/company-budget-repo";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { SignatureCard, SignatureCardAction } from "@/design-system/surfaces/signature-card";
import { useProjectFormat } from "@/features/projects/format";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { CompanyPageHeader } from "../company-page-header";
import { AlertsPanel, ChangesPanel, CommitmentsPanel } from "./budget-panels";
import { ChangeRequestDialog, CreateBudgetDialog } from "./budget-dialogs";
import { budgetErrorKey } from "./budget-errors";
import { useBudgetMoney } from "./budget-money";

/*
 * P06-B · CO-4 Budgets (/companies/[id]/budgets) over the live contract. Each budget shows the server's own limit,
 * spent, reserved and available; the Client computes no variance. One list is read per finance context; the opened
 * budget reads only the tab being looked at. Owner / Org Admin manage every context, a Dept Manager only their own
 * department; the server decides every write and its refusal is explained, never worked around.
 */

type Tab = "commitments" | "changes" | "alerts";
type Filter = "active" | "archived";

export function LiveBudgetsScreen() {
  const t = useTranslations("CompanyBudgetFlow");
  const { company, capabilities, departmentId } = useCompany();
  const writable = useCompanyWritable();
  const rows = useBudgetRows(company.id);
  const [filter, setFilter] = useState<Filter>("active");
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);

  const manageable = (row: BudgetRow) => capabilities.companyBudgets || (row.departmentId !== null && capabilities.managedDepartmentIds.includes(row.departmentId));
  const permitted = (rows.data ?? []).filter(manageable);
  const scoped = permitted.filter((row) => departmentId === null || row.departmentId === departmentId);
  const shown = scoped.filter((row) => row.archived === (filter === "archived"));
  const selected = shown.find((row) => row.id === selectedId) ?? shown[0];
  // One alert read per context shown, shared by the list badges and the opened budget.
  const alerts = useBudgetAlerts(company.id, [...new Set(scoped.map((row) => row.departmentId))], rows.isSuccess);
  const canCreate = (capabilities.companyBudgets || capabilities.managedDepartmentIds.length > 0) && writable;

  const header = (
    <CompanyPageHeader
      module="budgets"
      title={t("title")}
      scope
      actions={
        <>
          <Segmented<Filter>
            label={t("filter.label")}
            value={filter}
            onValueChange={(value) => {
              setFilter(value);
              setSelectedId(undefined);
            }}
            options={[
              { value: "active", label: t("filter.active") },
              { value: "archived", label: t("filter.archived") },
            ]}
          />
          {canCreate ? (
            <Button className="gap-2" onClick={() => setCreating(true)}>
              <Icon icon={Plus} size={16} />
              {t("new")}
            </Button>
          ) : null}
        </>
      }
    />
  );

  if (rows.isError) {
    return (
      <>
        {header}
        <ErrorState onRetry={() => void rows.refetch()} />
      </>
    );
  }
  if (!rows.data) {
    return (
      <>
        {header}
        <AccessLoading />
      </>
    );
  }
  const triggered = (row: BudgetRow) => (alerts.of(row.departmentId) ?? []).some((rule) => rule.budgetId === row.id && rule.triggered && !rule.revoked);

  return (
    <>
      {header}
      {permitted.length === 0 ? (
        <EmptyState title={t("empty.title")} description={capabilities.companyBudgets || capabilities.managedDepartmentIds.length > 0 ? t("empty.body") : t("empty.noAccess")} />
      ) : shown.length === 0 ? (
        <EmptyState title={t(filter === "active" ? "empty.noActive" : "empty.noArchived")} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <BudgetList rows={shown} selectedId={selected?.id} onSelect={setSelectedId} triggered={triggered} />
          {selected ? <BudgetDetail key={selected.id} budget={selected} canManage={manageable(selected)} triggered={triggered(selected)} /> : null}
        </div>
      )}
      {creating ? <CreateBudgetDialog onClose={() => setCreating(false)} onCreated={(budget) => { setFilter("active"); setSelectedId(budget.id); }} /> : null}
    </>
  );
}

function Bar({ budget }: { budget: BudgetRow }) {
  const t = useTranslations("CompanyBudgetFlow");
  const money = useBudgetMoney();
  const spent = barPercent(budget.spent, budget.limit);
  const reserved = Math.min(100 - spent, barPercent(budget.reserved, budget.limit));
  return (
    <div role="img" aria-label={t("barLabel", { spent: money(budget.spent, budget.currency), reserved: money(budget.reserved, budget.currency), limit: money(budget.limit, budget.currency) })} className="flex h-2.5 w-full overflow-hidden rounded-pill bg-subtle">
      <span className="h-full bg-scope-deep" style={{ width: `${spent}%` }} />
      <span className="h-full bg-[repeating-linear-gradient(135deg,var(--scope-dot)_0_4px,transparent_4px_8px)]" style={{ width: `${reserved}%` }} />
    </div>
  );
}

function BudgetList({ rows, selectedId, onSelect, triggered }: { rows: BudgetRow[]; selectedId: string | undefined; onSelect: (id: string) => void; triggered: (row: BudgetRow) => boolean }) {
  const t = useTranslations("CompanyBudgetFlow");
  const money = useBudgetMoney();
  return (
    <ProductCard as="section" aria-label={t("listLabel")} className="gap-2">
      <ul className="flex flex-col gap-2">
        {rows.map((row) => {
          const selected = row.id === selectedId;
          return (
            <li key={row.id}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(row.id)}
                className={cn("flex w-full min-w-0 flex-col gap-2 rounded-row px-3 py-3 text-start", selected ? "bg-scope-soft/50 outline-[1.5px] -outline-offset-[1.5px] outline-scope-deep" : "bg-subtle")}
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <bdi className="min-w-0 truncate text-sm font-bold text-fg">{row.title}</bdi>
                  <span className="flex items-center gap-1.5">
                    {triggered(row) ? (
                      <span className="inline-flex items-center gap-1 rounded-pill bg-danger-soft px-2 py-0.5 text-xs font-bold text-danger-text">
                        <Icon icon={BellRing} size={12} />
                        {t("alerts.triggered")}
                      </span>
                    ) : null}
                    {row.archived ? <span className="rounded-pill bg-subtle px-2 py-0.5 text-xs font-bold text-fg-secondary">{t("archivedTag")}</span> : null}
                  </span>
                </span>
                <span className="text-xs font-medium text-fg-secondary">
                  <bdi>{row.departmentName}</bdi>
                </span>
                <Bar budget={row} />
                <span className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-4">
                  <Figure label={t("figure.limit")} value={money(row.limit, row.currency)} />
                  <Figure label={t("figure.spent")} value={money(row.spent, row.currency)} />
                  <Figure label={t("figure.reserved")} value={money(row.reserved, row.currency)} />
                  <Figure label={t("figure.available")} value={money(row.available, row.currency)} strong />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-fg-muted">{t("footnote")}</p>
    </ProductCard>
  );
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="text-fg-muted">{label}</span>
      <bdi dir="ltr" className={cn("truncate tabular text-start", strong ? "font-bold text-fg" : "font-semibold text-fg")}>
        {value}
      </bdi>
    </span>
  );
}

function BudgetDetail({ budget, canManage, triggered }: { budget: BudgetRow; canManage: boolean; triggered: boolean }) {
  const t = useTranslations("CompanyBudgetFlow");
  const tErr = useTranslations("CompanyBudgetFlow.errors");
  const { company, capabilities } = useCompany();
  const writable = useCompanyWritable();
  const money = useBudgetMoney();
  const { range } = useProjectFormat();
  const archive = useSetBudgetArchived(company.id);
  const [tab, setTab] = useState<Tab>("commitments");
  const [requesting, setRequesting] = useState(false);
  const archived = budget.archived;
  const request = (
    <SignatureCardAction
      icon={Pencil}
      label={t("change.title")}
      disabled={!canManage || !writable || !capabilities.requestBudgetChange || archived}
      onClick={() => {
        setTab("changes");
        setRequesting(true);
      }}
    />
  );
  return (
    <SignatureCard as="section" aria-labelledby="budget-detail-title" action={request} contentClassName="gap-3" className="min-w-0 self-start">
      <div className="flex flex-col gap-1">
        <p className="text-xs font-bold tracking-wide text-scope-deep uppercase">
          <bdi>{budget.departmentName}</bdi>
        </p>
        <h2 id="budget-detail-title" className="type-title text-fg">
          <bdi>{budget.title}</bdi>
        </h2>
        <p className="text-xs font-semibold text-fg-secondary">
          {range(budget.startDate, budget.endDate)} · {budget.timezone}
        </p>
      </div>
      {triggered ? <InlineAlert tone="danger" icon={BellRing} title={t("alerts.triggeredTitle")} description={t("alerts.triggeredBody")} /> : null}
      <dl className="grid grid-cols-2 gap-3 text-sm">
        {(["limit", "spent", "reserved", "available"] as const).map((key) => (
          <div key={key} className="flex min-w-0 flex-col">
            <dt className="text-xs text-fg-muted">{t(`figure.${key}`)}</dt>
            <dd className={cn("tabular", key === "available" ? "font-bold text-fg" : "font-semibold text-fg")}>
              <bdi dir="ltr">{money(budget[key], budget.currency)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      <Bar budget={budget} />
      <p className="text-xs text-fg-muted">{t("figuresNote")}</p>
      {canManage && writable ? (
        <ConfirmDialog
          title={t(archived ? "restoreTitle" : "archiveTitle")}
          description={t(archived ? "restoreBody" : "archiveBody")}
          confirmLabel={t(archived ? "restore" : "archive")}
          cancelLabel={t("cancel")}
          tone={archived ? "default" : "destructive"}
          error={archive.error ? tErr(budgetErrorKey(archive.error)) : undefined}
          onConfirm={() => archive.mutateAsync({ departmentId: budget.departmentId, budgetId: budget.id, archived: !archived }).then(() => toast({ title: t(archived ? "restoredToast" : "archivedToast") }))}
          trigger={
            <Button variant="secondary" size="sm" className="gap-1.5 self-start" disabled={archive.isPending}>
              <Icon icon={archived ? ArchiveRestore : Archive} size={14} />
              {t(archived ? "restore" : "archive")}
            </Button>
          }
        />
      ) : null}
      <Segmented<Tab>
        label={t("tabs.label")}
        value={tab}
        onValueChange={setTab}
        options={[
          { value: "commitments", label: t("tabs.commitments") },
          { value: "changes", label: t("tabs.changes") },
          { value: "alerts", label: t("tabs.alerts") },
        ]}
      />
      {tab === "commitments" ? <CommitmentsPanel budget={budget} canManage={canManage} /> : null}
      {tab === "changes" ? <ChangesPanel budget={budget} canManage={canManage} onRequest={() => setRequesting(true)} /> : null}
      {tab === "alerts" ? <AlertsPanel budget={budget} canManage={canManage} /> : null}
      {requesting ? <ChangeRequestDialog budget={budget} onClose={() => setRequesting(false)} /> : null}
    </SignatureCard>
  );
}
