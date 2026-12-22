"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ErrorState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useAcknowledgementCorrections, usePaymentAcknowledgements, useReimbursementHistory, useFlowMutation } from "@/data/company-reimbursement-queries";
import type { AcknowledgementCorrection, PaymentAcknowledgement, ReimbursementRequest } from "@/data/company-reimbursement-repo";
import { StatusChip } from "@/design-system/feedback/status-chip";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { isPositiveDecimal, subtractDecimal } from "./decimal-math";
import { RecordDialog } from "./flow-dialogs";
import { flowErrorKey, useActionKeys, useDecimalText } from "./flow-support";

/*
 * Opened on demand for ONE request (so a list never costs a request per row): the money timeline, and — once approved —
 * the payment records. A payment record says "this was paid outside the app"; the beneficiary Acknowledges or Disputes
 * it (no note). Managers other than the beneficiary record, cancel and correct; the beneficiary decides. The server
 * checks every one of these; the buttons only follow who the caller is on this request.
 */

type Tone = "danger" | "warning" | "success" | "info" | "neutral";
const PAYMENT_TONE: Record<PaymentAcknowledgement["state"], Tone> = { proposed: "warning", acknowledged: "success", disputed: "danger", canceled: "neutral", invalidated: "neutral" };
const CORRECTION_TONE: Record<AcknowledgementCorrection["state"], Tone> = { proposed: "warning", acknowledged: "success", declined: "danger", canceled: "neutral" };

export function RequestDetails({ request, manager }: { request: ReimbursementRequest; manager: boolean }) {
  const t = useTranslations("CompanyReimbursementFlow.details");
  const { company } = useCompany();
  const hasPayments = request.state === "approved" || request.state === "closed" || request.state === "invalidated";
  const history = useReimbursementHistory(company.id, request.departmentId, request.id, true);
  const payments = usePaymentAcknowledgements(company.id, request.departmentId, request.id, hasPayments);
  return (
    <div className="flex min-w-0 flex-col gap-4 border-t border-line pt-3">
      <Timeline request={request} history={history} />
      {hasPayments ? (
        <section aria-label={t("paymentsLabel")} className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-bold text-fg">{t("payments")}</h3>
          <p className="text-xs text-fg-secondary">{t("paymentsNote")}</p>
          {payments.isError ? (
            <ErrorState onRetry={() => void payments.refetch()} />
          ) : !payments.data ? (
            <Spinner label={t("loading")} />
          ) : payments.data.length === 0 ? (
            <p className="text-sm text-fg-secondary">{t("noPayments")}</p>
          ) : (
            <ul className="flex min-w-0 flex-col gap-2">
              {payments.data.map((payment) => (
                <PaymentRow key={payment.id} request={request} payment={payment} manager={manager} />
              ))}
            </ul>
          )}
          {manager && !request.mine && request.state === "approved" ? <RecordPayment request={request} /> : null}
        </section>
      ) : null}
    </div>
  );
}

function Timeline({ request, history }: { request: ReimbursementRequest; history: ReturnType<typeof useReimbursementHistory> }) {
  const t = useTranslations("CompanyReimbursementFlow.details");
  const tKind = useTranslations("CompanyReimbursementFlow.details.kind");
  const format = useCompanyFormat(null);
  const text = useDecimalText();
  return (
    <section aria-label={t("historyLabel")} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-bold text-fg">{t("history")}</h3>
      {history.isError ? (
        <ErrorState onRetry={() => void history.refetch()} />
      ) : !history.data ? (
        <Spinner label={t("loading")} />
      ) : history.data.length === 0 ? (
        <p className="text-sm text-fg-secondary">{t("noHistory")}</p>
      ) : (
        <ol className="flex min-w-0 flex-col gap-1.5">
          {history.data.map((effect) => {
            const deltas = (["entitlement", "reserved", "acknowledged", "pending"] as const).filter((key) => isPositiveDecimal(effect[key]));
            return (
              <li key={effect.id} className="flex min-w-0 flex-col rounded-row bg-subtle px-3 py-2 text-xs">
                <span className="font-bold text-fg">
                  {tKind(effect.kind)} · {format.day(effect.createdAt.slice(0, 10))}
                  {effect.by ? (
                    <>
                      {" "}
                      · <bdi>{effect.by}</bdi>
                    </>
                  ) : null}
                </span>
                {deltas.length > 0 ? (
                  <span className="tabular text-fg-secondary">
                    {deltas.map((key) => `${t(`figure.${key}`)} ${text(effect[key], request.currency)}`).join(" · ")}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function RecordPayment({ request }: { request: ReimbursementRequest }) {
  const t = useTranslations("CompanyReimbursementFlow.payment");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const keys = useActionKeys();
  const [open, setOpen] = useState(false);
  const text = useDecimalText();
  const outstanding = subtractDecimal(request.reserved, request.pending);
  const propose = useFlowMutation(company.id, (flow, vars: { amount: string; reference: string }) =>
    flow.proposePaymentAcknowledgement(company.id, request.departmentId, request.id, { amount: vars.amount, reference: vars.reference, actionKey: keys.keyFor(`pay:${request.id}:${vars.amount}:${vars.reference}`) }),
  );
  if (!isPositiveDecimal(outstanding)) return <p className="text-xs text-fg-secondary">{t("nothingOutstanding")}</p>;
  return (
    <>
      <Button className="self-start" variant="secondary" onClick={() => setOpen(true)}>
        {t("record")}
      </Button>
      {open ? (
        <RecordDialog
          title={t("recordTitle")}
          description={t("recordBody", { amount: text(outstanding, request.currency) })}
          amountLabel={t("amount")}
          initialAmount={outstanding}
          max={outstanding}
          currency={request.currency}
          scale={request.scale}
          note={{ kind: "reference", label: t("reference"), required: false }}
          submit={t("recordSubmit")}
          pending={propose.isPending}
          error={propose.error ? tError(flowErrorKey(propose.error)) : undefined}
          onClose={() => {
            propose.reset();
            setOpen(false);
          }}
          onSubmit={({ amount, note }) =>
            propose.mutate(
              { amount, reference: note },
              {
                onSuccess: () => {
                  keys.done(`pay:${request.id}:${amount}:${note}`);
                  toast({ title: t("recorded") });
                  setOpen(false);
                },
              },
            )
          }
        />
      ) : null}
    </>
  );
}

function PaymentRow({ request, payment, manager }: { request: ReimbursementRequest; payment: PaymentAcknowledgement; manager: boolean }) {
  const t = useTranslations("CompanyReimbursementFlow.payment");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const format = useCompanyFormat(null);
  const text = useDecimalText();
  const [disputing, setDisputing] = useState(false);
  const [showCorrections, setShowCorrections] = useState(false);
  const decide = useFlowMutation(company.id, (flow, decision: "acknowledge" | "dispute") => flow.decidePaymentAcknowledgement(company.id, request.departmentId, payment.id, decision));
  const cancel = useFlowMutation<void, unknown>(company.id, (flow) => flow.cancelPaymentAcknowledgement(company.id, request.departmentId, payment.id));
  const proposed = payment.state === "proposed";
  const refusal = decide.error ?? cancel.error;
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-row px-3 py-2.5 inset-ring inset-ring-line">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-bold tabular text-fg">{text(payment.amount, request.currency)}</span>
        <StatusChip tone={PAYMENT_TONE[payment.state]}>{t(`state.${payment.state}`)}</StatusChip>
        <span className="min-w-0 text-xs text-fg-secondary">
          <bdi>{payment.author.name || t("someone")}</bdi> · {format.day(payment.createdAt.slice(0, 10))}
          {payment.reference ? (
            <>
              {" "}
              · {t("referenceShort")} <bdi>{payment.reference}</bdi>
            </>
          ) : null}
        </span>
      </div>
      {refusal ? <InlineAlert tone="danger" title={tError(flowErrorKey(refusal))} /> : null}
      <div className="flex flex-wrap gap-2">
        {proposed && request.mine && request.state === "approved" ? (
          <>
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate("acknowledge", { onSuccess: () => toast({ title: t("acknowledged") }) })}>
              {t("acknowledge")}
            </Button>
            <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => setDisputing(true)}>
              {t("dispute")}
            </Button>
          </>
        ) : null}
        {proposed && payment.authorIsMe && manager ? (
          <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined, { onSuccess: () => toast({ title: t("canceled") }) })}>
            {t("cancel")}
          </Button>
        ) : null}
        {payment.state === "acknowledged" ? (
          <Button size="sm" variant="ghost" aria-expanded={showCorrections} onClick={() => setShowCorrections((open) => !open)}>
            {showCorrections ? t("hideCorrections") : t("corrections")}
          </Button>
        ) : null}
      </div>
      {proposed && request.mine ? <p className="text-xs text-fg-secondary">{t("decideNote")}</p> : null}
      {showCorrections ? <Corrections request={request} payment={payment} manager={manager} /> : null}
      {disputing ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => (open ? undefined : setDisputing(false))}
          title={t("disputeTitle")}
          description={t("disputeBody", { amount: text(payment.amount, request.currency) })}
          confirmLabel={t("dispute")}
          tone="destructive"
          error={decide.error ? tError(flowErrorKey(decide.error)) : undefined}
          onConfirm={async () => {
            await decide.mutateAsync("dispute");
            toast({ title: t("disputed") });
            setDisputing(false);
          }}
        />
      ) : null}
    </li>
  );
}

function Corrections({ request, payment, manager }: { request: ReimbursementRequest; payment: PaymentAcknowledgement; manager: boolean }) {
  const t = useTranslations("CompanyReimbursementFlow.correction");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const keys = useActionKeys();
  const text = useDecimalText();
  const corrections = useAcknowledgementCorrections(company.id, request.departmentId, payment.id, true);
  const [open, setOpen] = useState(false);
  const propose = useFlowMutation(company.id, (flow, vars: { amount: string; reason: string }) =>
    flow.proposeAcknowledgementCorrection(company.id, request.departmentId, payment.id, { amount: vars.amount, reason: vars.reason, actionKey: keys.keyFor(`fix:${payment.id}:${vars.amount}:${vars.reason}`) }),
  );
  const canPropose = manager && !request.mine && !(corrections.data ?? []).some((row) => row.state === "proposed");
  // A correction can only reduce what was acknowledged; the server re-checks against the corrections already proposed or accepted.
  const ceiling = (corrections.data ?? []).reduce((left, row) => (row.state === "proposed" || row.state === "acknowledged" ? subtractDecimal(left, row.amount) : left), payment.amount);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-row bg-subtle px-3 py-2.5">
      <h4 className="text-xs font-bold text-fg">{t("title")}</h4>
      {corrections.isError ? (
        <ErrorState onRetry={() => void corrections.refetch()} />
      ) : !corrections.data ? (
        <Spinner label={t("loading")} />
      ) : corrections.data.length === 0 ? (
        <p className="text-xs text-fg-secondary">{t("none")}</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-2">
          {corrections.data.map((row) => (
            <CorrectionRow key={row.id} request={request} payment={payment} correction={row} manager={manager} />
          ))}
        </ul>
      )}
      {canPropose && corrections.data && isPositiveDecimal(ceiling) ? (
        <Button size="sm" className="self-start" variant="secondary" onClick={() => setOpen(true)}>
          {t("propose")}
        </Button>
      ) : null}
      {open ? (
        <RecordDialog
          title={t("proposeTitle")}
          description={t("proposeBody", { amount: text(payment.amount, request.currency) })}
          amountLabel={t("amount")}
          initialAmount={ceiling}
          max={ceiling}
          currency={request.currency}
          scale={request.scale}
          note={{ kind: "reason", label: t("reason"), required: true }}
          submit={t("proposeSubmit")}
          pending={propose.isPending}
          error={propose.error ? tError(flowErrorKey(propose.error)) : undefined}
          onClose={() => {
            propose.reset();
            setOpen(false);
          }}
          onSubmit={({ amount, note }) =>
            propose.mutate(
              { amount, reason: note },
              {
                onSuccess: () => {
                  keys.done(`fix:${payment.id}:${amount}:${note}`);
                  toast({ title: t("proposed") });
                  setOpen(false);
                },
              },
            )
          }
        />
      ) : null}
    </div>
  );
}

function CorrectionRow({ request, payment, correction, manager }: { request: ReimbursementRequest; payment: PaymentAcknowledgement; correction: AcknowledgementCorrection; manager: boolean }) {
  const t = useTranslations("CompanyReimbursementFlow.correction");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company } = useCompany();
  const text = useDecimalText();
  const decide = useFlowMutation(company.id, (flow, decision: "acknowledge" | "decline") => flow.decideAcknowledgementCorrection(company.id, request.departmentId, payment.id, correction.id, decision));
  const cancel = useFlowMutation<void, unknown>(company.id, (flow) => flow.cancelAcknowledgementCorrection(company.id, request.departmentId, payment.id, correction.id));
  const proposed = correction.state === "proposed";
  const refusal = decide.error ?? cancel.error;
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-bold tabular text-fg">{text(correction.amount, request.currency)}</span>
        <StatusChip tone={CORRECTION_TONE[correction.state]}>{t(`state.${correction.state}`)}</StatusChip>
        <span className="min-w-0 text-xs text-fg-secondary">
          <bdi>{correction.author.name || t("someone")}</bdi>
        </span>
      </div>
      <p className="text-xs text-fg">
        {t("reasonLabel")}: <bdi>{correction.reason}</bdi>
      </p>
      {refusal ? <InlineAlert tone="danger" title={tError(flowErrorKey(refusal))} /> : null}
      <div className="flex flex-wrap gap-2">
        {proposed && request.mine ? (
          <>
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate("acknowledge", { onSuccess: () => toast({ title: t("accepted") }) })}>
              {t("acknowledge")}
            </Button>
            <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate("decline", { onSuccess: () => toast({ title: t("declined") }) })}>
              {t("decline")}
            </Button>
          </>
        ) : null}
        {proposed && correction.authorIsMe && manager ? (
          <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined, { onSuccess: () => toast({ title: t("canceled") }) })}>
            {t("cancel")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

