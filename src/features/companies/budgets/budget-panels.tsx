"use client";

import { Ban, Check, Plus, Undo2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import {
  useBudgetAlerts,
  useBudgetChanges,
  useBudgetCommitments,
  useDecideBudgetChange,
  useReleaseCommitment,
  useRevokeBudgetAlert,
  useWithdrawBudgetChange,
} from "@/data/company-budget-queries";
import type { BudgetAlertRule, BudgetChange, BudgetCommitment, BudgetRow } from "@/data/company-budget-repo";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { BudgetChangeApproval } from "../finance/budget-route";
import { useProjectFormat } from "@/features/projects/format";
import { AlertRuleDialog, CommitmentDialog, RejectChangeDialog } from "./budget-dialogs";
import { budgetErrorKey } from "./budget-errors";
import { useBudgetMoney } from "./budget-money";

/*
 * P06-B · CO-4 panels of the opened budget. Each mounts only while its tab is open, so a budget costs the reads of
 * the part being looked at. Everything the server decides (`canDecide`, `canWithdraw`, a commitment's state, a rule's
 * `triggered`) is shown as sent; nothing here approves a request the server says a chain controls.
 */

function Pill({ tone, children }: { tone: "neutral" | "success" | "danger" | "info"; children: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-pill px-2 py-0.5 text-xs font-bold",
        tone === "success" && "bg-success-soft text-success-text",
        tone === "danger" && "bg-danger-soft text-danger-text",
        tone === "info" && "bg-scope-soft text-scope-deep",
        tone === "neutral" && "bg-subtle text-fg-secondary",
      )}
    >
      {children}
    </span>
  );
}

/** The refusal text for a confirm dialog (it stays open and says why). */
function useErrorText() {
  const t = useTranslations("CompanyBudgetFlow.errors");
  return (error: unknown) => (error ? t(budgetErrorKey(error)) : undefined);
}

function PanelLoading() {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}

function Failure({ error, title }: { error: unknown; title: string }) {
  const t = useTranslations("CompanyBudgetFlow.errors");
  return <InlineAlert tone="danger" title={title} description={t(budgetErrorKey(error))} />;
}

/* ── Commitments ── */

export function CommitmentsPanel({ budget, canManage }: { budget: BudgetRow; canManage: boolean }) {
  const t = useTranslations("CompanyBudgetFlow.commitment");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const money = useBudgetMoney();
  const query = useBudgetCommitments(company.id, budget.departmentId, budget.id);
  const release = useReleaseCommitment(company.id);
  const errorText = useErrorText();
  const [adding, setAdding] = useState(false);
  const rows = query.data ?? [];
  const mayWrite = canManage && writable && !budget.archived;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-fg-secondary">{t("explain")}</p>
      {mayWrite ? (
        <Button size="sm" variant="secondary" className="gap-1.5 self-start" onClick={() => setAdding(true)}>
          <Icon icon={Plus} size={14} />
          {t("add")}
        </Button>
      ) : budget.archived ? (
        <p className="text-xs font-semibold text-fg-secondary">{t("archivedNote")}</p>
      ) : null}
      {release.isError ? <Failure error={release.error} title={t("releaseFailed")} /> : null}
      {query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} />
      ) : !query.data ? (
        <PanelLoading />
      ) : rows.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyBody")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row: BudgetCommitment) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-row bg-subtle px-3 py-2">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-bold tabular" dir="ltr">
                  {money(row.amount, budget.currency)}
                </span>
                <span className="text-xs text-fg-secondary">
                  {t("remaining")}: <bdi className="tabular">{money(row.remaining, budget.currency)}</bdi>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Pill tone={row.state === "active" ? "info" : "neutral"}>{t(row.state === "active" ? "active" : "released")}</Pill>
                {row.state === "active" && canManage && writable ? (
                  <ConfirmDialog
                    title={t("releaseTitle")}
                    description={t("releaseBody", { amount: money(row.remaining, budget.currency) })}
                    confirmLabel={t("release")}
                    cancelLabel={t("cancel")}
                    tone="destructive"
                    error={errorText(release.error)}
                    onConfirm={() => release.mutateAsync({ departmentId: budget.departmentId, commitment: row }).then(() => toast({ title: t("releasedToast") }))}
                    trigger={
                      <Button variant="ghost" size="sm" className="gap-1.5" disabled={release.isPending}>
                        <Icon icon={Undo2} size={14} />
                        {t("release")}
                      </Button>
                    }
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding ? <CommitmentDialog budget={budget} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

/* ── Change requests ── */

const STATE_TONE = { pending: "info", approved: "success", rejected: "danger", withdrawn: "neutral" } as const;

export function ChangesPanel({ budget, canManage, onRequest }: { budget: BudgetRow; canManage: boolean; onRequest: () => void }) {
  const t = useTranslations("CompanyBudgetFlow.change");
  const { company, capabilities } = useCompany();
  const writable = useCompanyWritable();
  const money = useBudgetMoney();
  const { day } = useProjectFormat();
  const query = useBudgetChanges(company.id, budget.departmentId, budget.id);
  const decide = useDecideBudgetChange(company.id);
  const withdraw = useWithdrawBudgetChange(company.id);
  const errorText = useErrorText();
  const [rejecting, setRejecting] = useState<BudgetChange | null>(null);
  const rows = query.data ?? [];
  const hasPending = rows.some((row) => row.state === "pending");
  const mayRequest = canManage && writable && capabilities.requestBudgetChange && !budget.archived && query.isSuccess && !hasPending;
  const actionError = decide.error ?? withdraw.error;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-fg-secondary">{t("explain")}</p>
      {mayRequest ? (
        <Button size="sm" variant="secondary" className="gap-1.5 self-start" onClick={onRequest}>
          <Icon icon={Plus} size={14} />
          {t("request")}
        </Button>
      ) : hasPending ? (
        <p className="text-xs font-semibold text-fg-secondary">{t("onePending")}</p>
      ) : budget.archived ? (
        <p className="text-xs font-semibold text-fg-secondary">{t("archivedNote")}</p>
      ) : null}
      {actionError ? <Failure error={actionError} title={t("actionFailed")} /> : null}
      {query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} />
      ) : !query.data ? (
        <PanelLoading />
      ) : rows.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyBody")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-col gap-2 rounded-row bg-subtle px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold tabular" dir="ltr">
                  {row.direction === "increase" ? "+" : "−"}
                  {money(row.amount, row.currency)}
                </span>
                <Pill tone={STATE_TONE[row.state]}>{t(`state.${row.state}`)}</Pill>
              </div>
              <p className="text-xs text-fg-secondary">
                <bdi>{row.requesterName || t("unknownPerson")}</bdi> · {day(row.createdAt.slice(0, 10))}
              </p>
              {row.reason ? (
                <p className="text-xs text-fg">
                  <bdi>{row.reason}</bdi>
                </p>
              ) : null}
              {row.decisionReason ? (
                <p className="text-xs text-fg-secondary">
                  {t("decisionReason")}: <bdi>{row.decisionReason}</bdi>
                </p>
              ) : null}
              {row.state === "pending" ? (
                <div className="flex flex-col gap-2">
                  <BudgetChangeApproval requestId={row.id} departmentId={budget.departmentId} canSubmit={row.canWithdraw && canManage} />
                  {row.canDecide && canManage && writable ? (
                    <div className="flex flex-wrap gap-2">
                      <ConfirmDialog
                        title={t("approveTitle")}
                        description={t("approveBody", { amount: `${row.direction === "increase" ? "+" : "−"}${money(row.amount, row.currency)}` })}
                        confirmLabel={t("approve")}
                        cancelLabel={t("cancel")}
                        error={errorText(decide.error)}
                        onConfirm={() => decide.mutateAsync({ departmentId: budget.departmentId, requestId: row.id, decision: "approve", reason: null }).then(() => toast({ title: t("approved") }))}
                        trigger={
                          <Button size="sm" className="gap-1.5" disabled={decide.isPending}>
                            <Icon icon={Check} size={14} />
                            {t("approve")}
                          </Button>
                        }
                      />
                      <Button size="sm" variant="secondary" className="gap-1.5" disabled={decide.isPending} onClick={() => setRejecting(row)}>
                        <Icon icon={X} size={14} />
                        {t("reject")}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-xs font-semibold text-fg-secondary">{row.canWithdraw ? t("whyOwn") : t("whyChain")}</p>
                  )}
                  {row.canWithdraw && writable ? (
                    <ConfirmDialog
                      title={t("withdrawTitle")}
                      description={t("withdrawBody")}
                      confirmLabel={t("withdraw")}
                      cancelLabel={t("cancel")}
                      tone="destructive"
                      error={errorText(withdraw.error)}
                      onConfirm={() => withdraw.mutateAsync({ departmentId: budget.departmentId, requestId: row.id }).then(() => toast({ title: t("withdrawn") }))}
                      trigger={
                        <Button size="sm" variant="ghost" className="gap-1.5 self-start" disabled={withdraw.isPending}>
                          <Icon icon={Ban} size={14} />
                          {t("withdraw")}
                        </Button>
                      }
                    />
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {rejecting ? <RejectChangeDialog budget={budget} change={rejecting} onClose={() => setRejecting(null)} /> : null}
    </div>
  );
}

/* ── Alert rules ── */

export function AlertsPanel({ budget, canManage }: { budget: BudgetRow; canManage: boolean }) {
  const t = useTranslations("CompanyBudgetFlow.alerts");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const money = useBudgetMoney();
  const alerts = useBudgetAlerts(company.id, [budget.departmentId]);
  const revoke = useRevokeBudgetAlert(company.id);
  const errorText = useErrorText();
  const [adding, setAdding] = useState(false);
  const all = alerts.of(budget.departmentId);
  const rules = (all ?? []).filter((rule) => rule.budgetId === budget.id).sort((a, b) => Number(a.revoked) - Number(b.revoked));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-fg-secondary">{t("explain")}</p>
      {canManage && writable && !budget.archived ? (
        <Button size="sm" variant="secondary" className="gap-1.5 self-start" onClick={() => setAdding(true)}>
          <Icon icon={Plus} size={14} />
          {t("add")}
        </Button>
      ) : null}
      {revoke.isError ? <Failure error={revoke.error} title={t("revokeFailed")} /> : null}
      {alerts.isError(budget.departmentId) ? (
        <ErrorState onRetry={() => alerts.refetch(budget.departmentId)} />
      ) : !all ? (
        <PanelLoading />
      ) : rules.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyBody")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {rules.map((rule: BudgetAlertRule) => (
            <li key={rule.id} className={cn("flex flex-wrap items-center justify-between gap-2 rounded-row px-3 py-2", rule.triggered && !rule.revoked ? "bg-danger-soft" : "bg-subtle", rule.revoked && "opacity-70")}>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-bold tabular" dir="ltr">
                  {money(rule.threshold, budget.currency)}
                </span>
                <span className="text-xs text-fg-secondary">{t(rule.basis === "spent" ? "basisSpent" : "basisCommitted")}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {rule.triggered ? <Pill tone="danger">{t("triggered")}</Pill> : !rule.revoked ? <Pill tone="neutral">{t("watching")}</Pill> : null}
                {rule.revoked ? <Pill tone="neutral">{t("revoked")}</Pill> : null}
                {!rule.revoked && canManage && writable ? (
                  <ConfirmDialog
                    title={t("revokeTitle")}
                    description={t("revokeBody")}
                    confirmLabel={t("revoke")}
                    cancelLabel={t("cancel")}
                    tone="destructive"
                    error={errorText(revoke.error)}
                    onConfirm={() => revoke.mutateAsync({ departmentId: budget.departmentId, rule }).then(() => toast({ title: t("revokedToast") }))}
                    trigger={
                      <Button variant="ghost" size="sm" disabled={revoke.isPending}>
                        {t("revoke")}
                      </Button>
                    }
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding ? <AlertRuleDialog budget={budget} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}
