"use client";

import { Check, Plus, Zap } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { EmptyState, ErrorState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useEligiblePaymentItems, useFlowMutation, usePaymentRunRecords } from "@/data/company-reimbursement-queries";
import type { PaymentRunRecord, ReimbursementRequest } from "@/data/company-reimbursement-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { SignatureCard, SignatureCardAction } from "@/design-system/surfaces/signature-card";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { addDecimal } from "./decimal-math";
import { TextDialog } from "./flow-dialogs";
import { flowErrorKey, useActionKeys, useDecimalText, type FlowContext } from "./flow-support";

/*
 * Payment runs (managers). A run is an internal batch RECORD over approved reimbursements: the app moves no money and has
 * no bank link. Confirming a run (by a manager other than its creator) records one payment per request, which each
 * person then acknowledges or disputes. Cancelling an open run frees its requests for another run.
 */

const RUN_TONE = { open: "warning", confirmed: "success", canceled: "neutral" } as const;

export function RunsPanel({ context, requests }: { context: FlowContext; requests: ReimbursementRequest[] }) {
  const t = useTranslations("CompanyReimbursementFlow.runs");
  const { company } = useCompany();
  const eligible = useEligiblePaymentItems(company.id, context.departmentId, true);
  const runs = usePaymentRunRecords(company.id, context.departmentId, true);
  if (eligible.isError || runs.isError) {
    return (
      <ErrorState
        onRetry={() => {
          void eligible.refetch();
          void runs.refetch();
        }}
      />
    );
  }
  if (!eligible.data || !runs.data) return <Spinner label={t("loading")} />;
  return (
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <section aria-label={t("listLabel")} className="flex min-w-0 flex-col gap-3">
        {runs.data.length === 0 ? (
          <ProductCard>
            <EmptyState icon={Check} title={t("empty")} description={t("emptyBody")} size="compact" />
          </ProductCard>
        ) : (
          runs.data.map((run) => <RunCard key={run.id} run={run} context={context} requests={requests} />)
        )}
      </section>
      <NewRun context={context} items={eligible.data} />
    </div>
  );
}

function NewRun({ context, items }: { context: FlowContext; items: { reimbursementId: string; beneficiaryName: string; amount: string; currency: string }[] }) {
  const t = useTranslations("CompanyReimbursementFlow.runs");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const text = useDecimalText();
  const keys = useActionKeys();
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [label, setLabel] = useState("");
  const [touched, setTouched] = useState(false);
  const chosen = items.filter((item) => checked.has(item.reimbursementId));
  const currencies = [...new Set(chosen.map((item) => item.currency))];
  const total = chosen.reduce((sum, item) => addDecimal(sum, item.amount), "0");
  const create = useFlowMutation(company.id, (flow, vars: { label: string; ids: string[] }) =>
    flow.createPaymentRun(company.id, context.departmentId, { label: vars.label, reimbursementIds: vars.ids, actionKey: keys.keyFor(`run:${vars.label}:${[...vars.ids].sort().join(",")}`) }),
  );
  const mixed = currencies.length > 1;
  const labelMissing = !label.trim();
  const action = (
    <SignatureCardAction
      icon={Plus}
      label={t("create")}
      disabled={!writable || chosen.length === 0 || mixed || create.isPending}
      onClick={() => {
        setTouched(true);
        if (labelMissing) return;
        const ids = chosen.map((item) => item.reimbursementId);
        create.mutate(
          { label: label.trim(), ids },
          {
            onSuccess: () => {
              keys.done(`run:${label.trim()}:${[...ids].sort().join(",")}`);
              setChecked(new Set());
              setLabel("");
              setTouched(false);
              toast({ title: t("created") });
            },
          },
        );
      }}
    />
  );
  return (
    <SignatureCard as="section" aria-labelledby="new-run-title" action={action} contentClassName="gap-3" className="self-start">
      <div className="flex flex-col gap-1">
        <p className="text-xs font-bold tracking-wide text-scope-deep uppercase">{t("kickerNew")}</p>
        <h2 id="new-run-title" className="text-3xl font-semibold tabular text-fg">
          {mixed ? t("mixed") : text(total, currencies[0])}
        </h2>
        <p className="text-xs font-semibold text-fg-secondary">{t("selected", { n: chosen.length })}</p>
      </div>
      <p className="text-sm text-fg">{t("outside")}</p>
      {items.length === 0 ? (
        <p className="text-xs text-fg-secondary">{t("noneEligible")}</p>
      ) : (
        <ul aria-label={t("eligibleLabel")} className="flex min-w-0 flex-col gap-1.5">
          {items.map((item) => (
            <li key={item.reimbursementId} className="flex min-w-0 items-center gap-3 rounded-row px-3 py-2 inset-ring inset-ring-line">
              <Checkbox
                aria-label={t("select", { name: item.beneficiaryName || t("someone") })}
                checked={checked.has(item.reimbursementId)}
                disabled={!writable}
                onCheckedChange={(value) =>
                  setChecked((current) => {
                    const next = new Set(current);
                    if (value === true) next.add(item.reimbursementId);
                    else next.delete(item.reimbursementId);
                    return next;
                  })
                }
              />
              <bdi className="min-w-0 flex-1 truncate text-sm font-bold text-fg">{item.beneficiaryName || t("someone")}</bdi>
              <span className="text-sm font-bold tabular text-fg">{text(item.amount, item.currency)}</span>
            </li>
          ))}
        </ul>
      )}
      {mixed ? <InlineAlert tone="warning" title={t("mixedTitle")} description={t("mixedBody")} /> : null}
      <Field invalid={touched && labelMissing}>
        <FieldLabel>{t("label")}</FieldLabel>
        <Input dir="auto" value={label} placeholder={t("labelPlaceholder")} onChange={(event) => setLabel(event.target.value)} />
        {touched && labelMissing ? <FieldError>{t("labelRequired")}</FieldError> : null}
      </Field>
      {create.error ? <InlineAlert tone="danger" title={tError(flowErrorKey(create.error))} /> : null}
    </SignatureCard>
  );
}

function RunCard({ run, context, requests }: { run: PaymentRunRecord; context: FlowContext; requests: ReimbursementRequest[] }) {
  const t = useTranslations("CompanyReimbursementFlow.runs");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const writable = useCompanyWritable();
  const format = useCompanyFormat(null);
  const text = useDecimalText();
  const [confirming, setConfirming] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const confirm = useFlowMutation(company.id, (flow, reference: string) => flow.confirmPaymentRun(company.id, context.departmentId, run.id, reference));
  const cancel = useFlowMutation<void, unknown>(company.id, (flow) => flow.cancelPaymentRun(company.id, context.departmentId, run.id));
  const nameOf = (reimbursementId: string) => requests.find((request) => request.id === reimbursementId)?.beneficiary.name || t("someone");
  return (
    <ProductCard as="article" aria-label={run.label} className="gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 flex-1 basis-40 truncate text-base font-bold text-fg">
          <bdi>{run.label}</bdi>
        </h3>
        <StatusChip tone={RUN_TONE[run.state]}>{t(`state.${run.state}`)}</StatusChip>
        <span className="text-sm font-bold tabular text-fg">{text(run.total, run.currency)}</span>
      </div>
      <p className="text-xs text-fg-secondary">
        {t("meta", { n: format.number(run.items.length), date: format.day(run.createdAt.slice(0, 10)) })}
        {run.reference ? (
          <>
            {" "}
            · {t("reference")} <bdi>{run.reference}</bdi>
          </>
        ) : null}
      </p>
      <ul className="flex min-w-0 flex-col gap-1">
        {run.items.map((item) => (
          <li key={item.reimbursementId} className="flex min-w-0 items-center justify-between gap-3 rounded-row bg-subtle px-3 py-1.5 text-xs">
            <bdi className="min-w-0 truncate font-semibold text-fg">{nameOf(item.reimbursementId)}</bdi>
            <span className="tabular text-fg-secondary">{text(item.amount, run.currency)}</span>
          </li>
        ))}
      </ul>
      {run.state === "open" ? (
        <>
          {!run.can.confirm ? <p className="text-xs text-fg-secondary">{t("ownRun")}</p> : null}
          {run.can.confirm ? (
            <p className="flex items-start gap-2 rounded-row bg-warning-soft px-3 py-2 text-xs font-semibold text-warning-text">
              <Icon icon={Zap} size={14} className="mt-0.5 shrink-0" />
              {t("confirmNote")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!writable || !run.can.confirm || confirm.isPending} onClick={() => setConfirming(true)}>
              {t("confirm")}
            </Button>
            <Button size="sm" variant="ghost" disabled={!writable || !run.can.cancel || cancel.isPending} onClick={() => setCanceling(true)}>
              {t("cancel")}
            </Button>
          </div>
        </>
      ) : null}
      {run.state === "confirmed" ? <p className="text-xs text-fg-secondary">{t("confirmedNote")}</p> : null}
      {run.state === "canceled" ? <p className="text-xs text-fg-secondary">{t("canceledNote")}</p> : null}
      {confirming ? (
        <TextDialog
          title={t("confirmTitle", { label: run.label })}
          description={t("confirmBody", { total: text(run.total, run.currency) })}
          label={t("referenceLabel")}
          placeholder={t("referencePlaceholder")}
          required
          submit={t("confirm")}
          pending={confirm.isPending}
          error={confirm.error ? tError(flowErrorKey(confirm.error)) : undefined}
          onClose={() => {
            confirm.reset();
            setConfirming(false);
          }}
          onSubmit={(reference) =>
            confirm.mutate(reference, {
              onSuccess: () => {
                toast({ title: t("confirmed"), description: t("confirmedBody") });
                setConfirming(false);
              },
            })
          }
        />
      ) : null}
      {canceling ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (open) return;
            cancel.reset();
            setCanceling(false);
          }}
          title={t("cancelTitle", { label: run.label })}
          description={t("cancelBody")}
          confirmLabel={t("cancel")}
          tone="destructive"
          error={cancel.error ? tError(flowErrorKey(cancel.error)) : undefined}
          onConfirm={async () => {
            await cancel.mutateAsync();
            toast({ title: t("canceled") });
            setCanceling(false);
          }}
        />
      ) : null}
    </ProductCard>
  );
}
