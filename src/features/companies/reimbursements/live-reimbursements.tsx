"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useFlowMutation, useReimbursableExpenses, useReimbursementRequests } from "@/data/company-reimbursement-queries";
import type { ReimbursementRequest } from "@/data/company-reimbursement-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { companyHref } from "@/features/navigation/contexts";
import { useCompany, useCompanyWritable } from "../company-gate";
import { CompanyPageHeader } from "../company-page-header";
import { useCompanyFormat } from "../format";
import { RecordDialog } from "./flow-dialogs";
import { flowErrorKey, useDecimalText, useFlowContexts, type FlowContext } from "./flow-support";
import { NewRequestDialog } from "./new-request-dialog";
import { RequestDetails } from "./request-details";
import { RequestRoutePanel } from "./request-route-panel";
import { RunsPanel } from "./runs-panel";

/*
 * P06-B · CO-3 Reimbursements on the real Backend (/companies/[id]/expenses/reimbursements). Live mode never falls back to
 * demo data. Flow: an approved "I paid" expense → the payer requests a reimbursement (draft) → sends it for approval
 * (by policy, else a chosen chain) → once approved, a manager records the payment made OUTSIDE the app (alone or through
 * a payment run) → the payer Acknowledges or Disputes it. Every figure is the server's own exact decimal; the app moves no
 * money and has no bank link.
 */

type Tab = "requests" | "runs";
type Scope = "all" | "mine";
type Tone = "danger" | "warning" | "success" | "info" | "neutral";
const STATE_TONE: Record<ReimbursementRequest["state"], Tone> = { draft: "neutral", submitted: "warning", approved: "success", rejected: "danger", canceled: "neutral", closed: "info", invalidated: "warning" };
const SETTLEMENT_TONE: Record<ReimbursementRequest["settlement"], Tone> = { unacknowledged: "neutral", partial: "warning", full: "success" };

export function LiveReimbursementsScreen() {
  const t = useTranslations("CompanyReimbursementFlow");
  const contexts = useFlowContexts();
  const [contextKey, setContextKey] = useState<string | null>(null);
  const context = contexts.find((entry) => entry.key === contextKey) ?? contexts[0]!;
  const [tab, setTab] = useState<Tab>("requests");
  const active: Tab = tab === "runs" && context.manager ? "runs" : "requests";
  const [creating, setCreating] = useState(false);
  const writable = useCompanyWritable();
  const { company } = useCompany();
  const requests = useReimbursementRequests(company.id, context.departmentId);

  const header = (
    <CompanyPageHeader
      module="expenses"
      title={t("title")}
      resource={t("title")}
      actions={
        <>
          {context.manager ? (
            <Segmented<Tab>
              label={t("tabs.label")}
              value={active}
              onValueChange={setTab}
              options={[
                { value: "requests", label: t("tabs.requests") },
                { value: "runs", label: t("tabs.runs") },
              ]}
            />
          ) : null}
          {active === "requests" ? (
            <Button className="gap-2" disabled={!writable} onClick={() => setCreating(true)}>
              <Icon icon={Plus} size={16} />
              {t("newRequest")}
            </Button>
          ) : null}
        </>
      }
    />
  );

  return (
    <>
      {header}
      <div className="flex min-w-0 flex-col gap-4">
        <InlineAlert tone="info" title={t("noMoneyTitle")} description={t("noMoney")} />
        {contexts.length > 1 ? (
          <Field className="max-w-sm">
            <FieldLabel>{t("context.label")}</FieldLabel>
            <Select value={context.key} onValueChange={setContextKey}>
              {contexts.map((entry) => (
                <SelectItem key={entry.key} value={entry.key}>
                  {entry.name}
                </SelectItem>
              ))}
            </Select>
          </Field>
        ) : null}
        {requests.isError ? (
          <ErrorState onRetry={() => void requests.refetch()} />
        ) : !requests.data ? (
          <AccessLoading />
        ) : active === "runs" ? (
          <RunsPanel context={context} requests={requests.data} />
        ) : (
          <RequestsPanel context={context} requests={requests.data} onNew={() => setCreating(true)} />
        )}
      </div>
      {creating ? (
        <NewRequestDialog
          context={context}
          requests={requests.data ?? []}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setTab("requests");
            setCreating(false);
          }}
        />
      ) : null}
    </>
  );
}

function RequestsPanel({ context, requests, onNew }: { context: FlowContext; requests: ReimbursementRequest[]; onNew: () => void }) {
  const t = useTranslations("CompanyReimbursementFlow");
  const { company } = useCompany();
  const [scope, setScope] = useState<Scope>("all");
  const hasMine = requests.some((request) => request.mine);
  // Titles of the caller's own requests come from their expenses (one list read per context, cached).
  const expenses = useReimbursableExpenses(company.id, context.departmentId, hasMine);
  const shown = context.manager && scope === "mine" ? requests.filter((request) => request.mine) : requests;
  const sorted = [...shown].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <section aria-label={t("listLabel")} className="flex min-w-0 flex-col gap-3">
      {context.manager ? (
        <Segmented<Scope>
          label={t("scope.label")}
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "all", label: t("scope.all") },
            { value: "mine", label: t("scope.mine") },
          ]}
        />
      ) : null}
      {sorted.length === 0 ? (
        <ProductCard>
          <EmptyState title={t("empty.title")} description={t("empty.body")} size="compact" primaryAction={<Button onClick={onNew}>{t("newRequest")}</Button>} />
        </ProductCard>
      ) : (
        <ul className="flex min-w-0 flex-col gap-3">
          {sorted.map((request) => (
            <li key={request.id} className="min-w-0">
              <RequestCard request={request} context={context} title={expenses.data?.find((row) => row.effectiveVersionId === request.expenseVersionId)?.title ?? ""} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RequestCard({ request, context, title }: { request: ReimbursementRequest; context: FlowContext; title: string }) {
  const t = useTranslations("CompanyReimbursementFlow.request");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const format = useCompanyFormat(null);
  const text = useDecimalText();
  const [open, setOpen] = useState(false);
  const [routing, setRouting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<"cancel" | "close" | null>(null);
  const edit = useFlowMutation(company.id, (flow, amount: string) => flow.updateReimbursementAmount(company.id, request.departmentId, request.id, amount));
  const cancel = useFlowMutation<void, unknown>(company.id, (flow) => flow.cancelReimbursement(company.id, request.departmentId, request.id));
  const close = useFlowMutation<void, unknown>(company.id, (flow) => flow.closeReimbursement(company.id, request.departmentId, request.id));
  const mine = request.mine;
  const settled = request.state === "approved" || request.state === "closed";
  const pendingNothing = !/[1-9]/.test(request.pending);
  const label = title || t("untitled");
  return (
    <ProductCard as="article" aria-label={t("aria", { title: label, amount: text(request.amount, request.currency) })} className="gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 basis-48 flex-col">
          <bdi className="truncate text-base font-bold text-fg">{label}</bdi>
          <span className="text-xs text-fg-secondary">
            {mine ? t("yours") : <bdi>{request.beneficiary.name || t("someone")}</bdi>} · {format.day(request.createdAt.slice(0, 10))}
          </span>
        </div>
        <span className="text-base font-bold tabular text-fg">{text(request.amount, request.currency)}</span>
        <StatusChip tone={STATE_TONE[request.state]}>{t(`state.${request.state}`)}</StatusChip>
        {settled ? <StatusChip tone={SETTLEMENT_TONE[request.settlement]}>{t(`settlement.${request.settlement}`)}</StatusChip> : null}
      </div>
      {request.state === "approved" || request.state === "closed" ? (
        <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4" aria-label={t("figuresLabel")}>
          {(["reserved", "pending", "acknowledged"] as const).map((key) => (
            <div key={key} className="flex min-w-0 flex-col">
              <dt className="text-fg-secondary">{t(`figure.${key}`)}</dt>
              <dd className="font-bold tabular text-fg">{text(request[key], request.currency)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {request.state === "submitted" ? (
        <p className="text-xs text-fg-secondary">
          {t("waiting")}{" "}
          <Link href={companyHref(company.id, "approvals")} className="font-bold text-scope-deep hover:underline">
            {t("openApprovals")}
          </Link>
        </p>
      ) : null}
      {request.state === "invalidated" ? <InlineAlert tone="warning" title={t("invalidatedTitle")} description={t("invalidated")} /> : null}
      {cancel.error || close.error ? <InlineAlert tone="danger" title={tError(flowErrorKey(cancel.error ?? close.error))} /> : null}
      <div className="flex flex-wrap gap-2">
        {mine && request.state === "draft" ? (
          <>
            {routing ? null : (
              <Button size="sm" disabled={!writable} onClick={() => setRouting(true)}>
                {t("send")}
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={!writable} onClick={() => setEditing(true)}>
              {t("editAmount")}
            </Button>
          </>
        ) : null}
        {mine && (request.state === "draft" || request.state === "submitted") ? (
          <Button size="sm" variant="ghost" disabled={!writable || cancel.isPending} onClick={() => setConfirm("cancel")}>
            {t("cancel")}
          </Button>
        ) : null}
        {mine && request.state === "approved" ? (
          <Button size="sm" variant="secondary" disabled={!writable || !pendingNothing || close.isPending} onClick={() => setConfirm("close")}>
            {t("close")}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? t("hideDetails") : t("details")}
        </Button>
      </div>
      {mine && request.state === "approved" && !pendingNothing ? <p className="text-xs text-fg-secondary">{t("closeBlocked")}</p> : null}
      {routing && request.state === "draft" ? <RequestRoutePanel request={request} onSubmitted={() => setRouting(false)} /> : null}
      {open ? <RequestDetails request={request} manager={context.manager} /> : null}
      {editing ? (
        <RecordDialog
          title={t("editTitle")}
          description={t("editBody")}
          amountLabel={t("amountLabel", { currency: request.currency })}
          initialAmount={request.amount}
          currency={request.currency}
          scale={request.scale}
          submit={t("editSubmit")}
          pending={edit.isPending}
          error={edit.error ? tError(flowErrorKey(edit.error)) : undefined}
          onClose={() => {
            edit.reset();
            setEditing(false);
          }}
          onSubmit={({ amount }) =>
            edit.mutate(amount, {
              onSuccess: () => {
                toast({ title: t("edited") });
                setEditing(false);
              },
            })
          }
        />
      ) : null}
      {confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => {
            if (next) return;
            cancel.reset();
            close.reset();
            setConfirm(null);
          }}
          title={confirm === "cancel" ? t("cancelTitle") : t("closeTitle")}
          description={confirm === "cancel" ? t("cancelBody") : t("closeBody")}
          confirmLabel={confirm === "cancel" ? t("cancel") : t("close")}
          tone={confirm === "cancel" ? "destructive" : "default"}
          error={(confirm === "cancel" ? cancel.error : close.error) ? tError(flowErrorKey(confirm === "cancel" ? cancel.error : close.error)) : undefined}
          onConfirm={async () => {
            if (confirm === "cancel") await cancel.mutateAsync();
            else await close.mutateAsync();
            toast({ title: confirm === "cancel" ? t("canceled") : t("closed") });
            setConfirm(null);
          }}
        />
      ) : null}
    </ProductCard>
  );
}
