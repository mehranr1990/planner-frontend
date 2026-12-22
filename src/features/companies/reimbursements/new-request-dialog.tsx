"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useFlowMutation, useReimbursableExpenses, useReimbursementBalances } from "@/data/company-reimbursement-queries";
import type { ReimbursableExpense, ReimbursementBalance, ReimbursementRequest } from "@/data/company-reimbursement-repo";
import { parseDecimalInput } from "@/lib/locale/decimal";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";
import { compareDecimal, isPositiveDecimal } from "./decimal-math";
import { flowErrorKey, REQUEST_ACTIVE, useActionKeys, useDecimalText, type FlowContext } from "./flow-support";

/*
 * Create a reimbursement request (always a DRAFT: sending it for approval is a separate step on the card). The caller picks
 * one of THEIR approved expenses; the amount defaults to what the server says is still available (managers read the
 * balance; for anyone else the Backend does not show it, so the default is the expense amount and the server checks).
 */

/** The balance row that is the caller's: the only one, else the one named like them. */
function balanceFor(rows: ReimbursementBalance[] | null | undefined, name: string): ReimbursementBalance | null {
  if (!rows || rows.length === 0) return null;
  if (rows.length === 1) return rows[0]!;
  return rows.find((row) => row.beneficiaryName === name) ?? null;
}

export function NewRequestDialog({ context, requests, onClose, onCreated }: { context: FlowContext; requests: ReimbursementRequest[]; onClose: () => void; onCreated: (request: ReimbursementRequest) => void }) {
  const t = useTranslations("CompanyReimbursementFlow.create");
  const tError = useTranslations("CompanyReimbursementFlow.errors");
  const { company, me } = useCompany();
  const format = useCompanyFormat(null);
  const text = useDecimalText();
  const keys = useActionKeys();
  const expenses = useReimbursableExpenses(company.id, context.departmentId);
  const [expenseId, setExpenseId] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const balances = useReimbursementBalances(company.id, context.departmentId, expenseId);
  const create = useFlowMutation(company.id, (flow, vars: { expenseId: string; amount: string }) =>
    flow.createReimbursement(company.id, context.departmentId, { expenseId: vars.expenseId, amount: vars.amount, actionKey: keys.keyFor(`create:${vars.expenseId}:${vars.amount}`) }),
  );

  const expense: ReimbursableExpense | undefined = expenses.data?.find((row) => row.id === expenseId);
  const balance = expense ? balanceFor(balances.data, me.name) : null;
  const balanceHidden = expense !== undefined && !balances.isPending && balance === null;
  const balanceLoading = expense !== undefined && balances.isPending;
  const available = balance?.available ?? null;
  const defaultAmount = !expense ? "" : available !== null && isPositiveDecimal(available) ? available : balance ? "" : expense.amount;
  const value = typed ?? defaultAmount;
  const parsed = expense ? parseDecimalInput(value, expense.scale) : null;
  const amountError = !expense
    ? null
    : !parsed
      ? t("amountInvalid", { places: expense.scale })
      : compareDecimal(parsed, expense.amount) > 0
        ? t("amountAboveExpense", { max: text(expense.amount, expense.currency) })
        : available !== null && compareDecimal(parsed, available) > 0
          ? t("amountAboveAvailable", { max: text(available, expense.currency) })
          : null;
  const open = (row: ReimbursableExpense) => requests.filter((request) => request.expenseVersionId === row.effectiveVersionId && REQUEST_ACTIVE.includes(request.state)).length;

  return (
    <Dialog open onOpenChange={(next) => (next || create.isPending ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("body")}>
        <form
          method="post"
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!expense || !parsed || amountError) return;
            create.mutate(
              { expenseId: expense.id, amount: parsed },
              {
                onSuccess: (request) => {
                  keys.done(`create:${expense.id}:${parsed}`);
                  toast({ title: t("created") });
                  onCreated(request);
                },
              },
            );
          }}
        >
          {expenses.isError ? <InlineAlert tone="danger" title={t("loadFailed")} action={<Button size="sm" variant="secondary" onClick={() => void expenses.refetch()}>{t("retry")}</Button>} /> : null}
          {expenses.isPending ? <Spinner label={t("loading")} /> : null}
          {expenses.data && expenses.data.length === 0 ? <InlineAlert tone="info" title={t("noneTitle")} description={t("none")} /> : null}
          {expenses.data && expenses.data.length > 0 ? (
            <Field invalid={touched && !expense}>
              <FieldLabel>{t("expense")}</FieldLabel>
              <Select
                value={expenseId ?? ""}
                onValueChange={(next) => {
                  setExpenseId(next);
                  setTyped(null);
                }}
                placeholder={t("chooseExpense")}
              >
                {expenses.data.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.title || t("untitled")} · {text(row.amount, row.currency)} · {format.day(row.date)}
                  </SelectItem>
                ))}
              </Select>
              {touched && !expense ? <FieldError>{t("expenseRequired")}</FieldError> : null}
            </Field>
          ) : null}
          {expense ? (
            <>
              {open(expense) > 0 ? <p className="text-xs font-semibold text-warning-text">{t("openRequests", { n: format.number(open(expense)) })}</p> : null}
              {balanceLoading ? <Spinner label={t("balanceLoading")} /> : null}
              {balance ? (
                <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-1 rounded-row bg-subtle px-3 py-2.5 text-xs" aria-label={t("balanceLabel")}>
                  {(["entitlement", "reserved", "acknowledged", "pending", "available"] as const).map((key) => (
                    <div key={key} className="contents">
                      <dt className="text-fg-secondary">{t(`balance.${key}`)}</dt>
                      <dd className="text-end font-bold tabular text-fg">{text(balance[key], balance.currency)}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {balance?.reconciliationRequired ? <InlineAlert tone="warning" title={t("reconcileTitle")} description={t("reconcile", { excess: text(balance.excess, balance.currency) })} /> : null}
              {balanceHidden ? <p className="text-xs text-fg-secondary">{t("balanceHidden")}</p> : null}
              <Field invalid={touched && amountError !== null}>
                <FieldLabel>{t("amount", { currency: expense.currency })}</FieldLabel>
                <Input dir="ltr" inputMode="decimal" value={value} onChange={(event) => setTyped(event.target.value)} />
                {touched && amountError ? <FieldError>{amountError}</FieldError> : null}
              </Field>
            </>
          ) : null}
          {create.error ? <InlineAlert tone="danger" title={tError(flowErrorKey(create.error))} /> : null}
          <DialogFooter className="sheet-actions">
            <Button type="button" variant="secondary" onClick={onClose} disabled={create.isPending}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending || !expenses.data || expenses.data.length === 0}>
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
