"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, type ReactNode } from "react";
import { newIdempotencyKey } from "@/api/client";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  useBudgetCurrency,
  useCreateBudget,
  useCreateBudgetAlert,
  useCreateBudgetChange,
  useCreateCommitment,
  useDecideBudgetChange,
} from "@/data/company-budget-queries";
import type { BudgetAlertBasis, BudgetChange, BudgetRow } from "@/data/company-budget-repo";
import { useProjectReferences } from "@/data/company-queries";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { parseDecimalInput } from "@/lib/locale/decimal";
import { useCompany } from "../company-gate";
import { FinanceScopePicker, useFinanceScope } from "../finance/finance-scope";
import { budgetErrorKey } from "./budget-errors";
import { useBudgetMoney } from "./budget-money";

/*
 * P06-B · CO-4 dialogs. Each user action holds one id (resource id + Idempotency-Key) for as long as its inputs do
 * not change, so a retry after a failed or lost answer replays the same request; editing an input starts a new one.
 */

/** One stable id per distinct set of inputs. Read it when submitting, never while rendering. */
function useActionId() {
  const held = useRef<{ fingerprint: string; id: string } | null>(null);
  return (fingerprint: string): string => {
    if (!held.current || held.current.fingerprint !== fingerprint) held.current = { fingerprint, id: newIdempotencyKey() };
    return held.current.id;
  };
}

function ErrorNote({ error }: { error: unknown }) {
  const t = useTranslations("CompanyBudgetFlow");
  if (!error) return null;
  return <InlineAlert tone="danger" title={t("failed")} description={t(`errors.${budgetErrorKey(error)}`)} />;
}

function AmountField({ label, value, onChange, invalid, hint }: { label: string; value: string; onChange: (value: string) => void; invalid: boolean; hint?: ReactNode }) {
  const t = useTranslations("CompanyBudgetFlow");
  return (
    <Field invalid={invalid}>
      <FieldLabel>{label}</FieldLabel>
      <Input dir="ltr" inputMode="decimal" className="tabular" value={value} onChange={(event) => onChange(event.target.value)} />
      {hint ? <p className="text-xs text-fg-secondary">{hint}</p> : null}
      {invalid ? <FieldError>{t("amountInvalid")}</FieldError> : null}
    </Field>
  );
}

function Actions({ onClose, pending, submit }: { onClose: () => void; pending: boolean; submit: string }) {
  const t = useTranslations("CompanyBudgetFlow");
  return (
    <DialogFooter className="sheet-actions">
      <Button type="button" variant="secondary" onClick={onClose}>
        {t("cancel")}
      </Button>
      <Button type="submit" disabled={pending}>
        {submit}
      </Button>
    </DialogFooter>
  );
}

/* ── New budget ── */

export function CreateBudgetDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (budget: BudgetRow) => void }) {
  const t = useTranslations("CompanyBudgetFlow.create");
  const tc = useTranslations("CompanyBudgetFlow");
  const { company } = useCompany();
  const scope = useFinanceScope();
  const currency = useBudgetCurrency(company.id);
  const references = useProjectReferences(company.id, scope.departmentId);
  const create = useCreateBudget(company.id);
  const actionId = useActionId();
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [project, setProject] = useState("none");
  const [touched, setTouched] = useState(false);
  const exact = parseDecimalInput(amount, 4);
  const windowOk = !!start && !!end && end >= start;
  const noCurrency = currency.isSuccess && !currency.data;
  const noScope = scope.options.length === 0;
  const referenceRows = references.data ?? [];
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!title.trim() || !exact || !windowOk || noCurrency || noScope) return;
            const projectReferenceId = project === "none" ? null : project;
            const input = { title: title.trim(), amount: exact, startDate: start, endDate: end, projectReferenceId };
            create.mutate(
              { departmentId: scope.departmentId, input: { ...input, actionId: actionId(JSON.stringify([scope.departmentId, input])) } },
              {
                onSuccess: (budget) => {
                  toast({ title: t("created") });
                  onCreated(budget);
                  onClose();
                },
              },
            );
          }}
        >
          {noScope ? <InlineAlert tone="warning" title={t("noScope")} /> : <FinanceScopePicker scope={scope} />}
          {noCurrency ? <InlineAlert tone="warning" title={t("noCurrency")} /> : null}
          <Field invalid={touched && !title.trim()}>
            <FieldLabel>{t("name")}</FieldLabel>
            <Input dir="auto" maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} />
            {touched && !title.trim() ? <FieldError>{t("nameRequired")}</FieldError> : null}
          </Field>
          <AmountField label={t("amount", { currency: currency.data ?? "" })} value={amount} onChange={setAmount} invalid={touched && !exact} hint={t("amountHint")} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field invalid={touched && !start}>
              <FieldLabel>{t("start")}</FieldLabel>
              <Input type="date" dir="ltr" value={start} onChange={(event) => setStart(event.target.value)} />
            </Field>
            <Field invalid={touched && !windowOk}>
              <FieldLabel>{t("end")}</FieldLabel>
              <Input type="date" dir="ltr" value={end} onChange={(event) => setEnd(event.target.value)} />
              {touched && !windowOk ? <FieldError>{t("windowInvalid")}</FieldError> : null}
            </Field>
          </div>
          <Field>
            <FieldLabel>{t("project")}</FieldLabel>
            <Select value={project} onValueChange={setProject}>
              <SelectItem value="none">{t("noProject")}</SelectItem>
              {referenceRows.map((row) => (
                <SelectItem key={row.id} value={row.id}>
                  {row.projectName || row.id}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <p className="text-xs text-fg-secondary">{t("period", { zone: getPlannerTimeZone() })}</p>
          <ErrorNote error={create.error} />
          <Actions onClose={onClose} pending={create.isPending} submit={tc("create.submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── Request a change of the limit ── */

export function ChangeRequestDialog({ budget, onClose }: { budget: BudgetRow; onClose: () => void }) {
  const t = useTranslations("CompanyBudgetFlow.change");
  const { company } = useCompany();
  const money = useBudgetMoney();
  const request = useCreateBudgetChange(company.id);
  const actionId = useActionId();
  const [direction, setDirection] = useState<"increase" | "decrease">("increase");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const exact = parseDecimalInput(amount, 4);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description", { name: budget.title })}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!exact || !reason.trim()) return;
            const input = { direction, amount: exact, reason: reason.trim() };
            request.mutate(
              { departmentId: budget.departmentId, budgetId: budget.id, input: { ...input, actionId: actionId(JSON.stringify([budget.id, input])) } },
              {
                onSuccess: () => {
                  toast({ title: t("sent"), description: t("sentBody") });
                  onClose();
                },
              },
            );
          }}
        >
          <p className="text-xs text-fg-secondary">{t("current", { amount: money(budget.limit, budget.currency) })}</p>
          <Field>
            <FieldLabel>{t("direction")}</FieldLabel>
            <Segmented<"increase" | "decrease">
              label={t("direction")}
              value={direction}
              onValueChange={setDirection}
              options={[
                { value: "increase", label: t("increase") },
                { value: "decrease", label: t("decrease") },
              ]}
            />
          </Field>
          <AmountField label={t("amount", { currency: budget.currency })} value={amount} onChange={setAmount} invalid={touched && !exact} hint={t("amountHint")} />
          <Field invalid={touched && !reason.trim()}>
            <FieldLabel>{t("reason")}</FieldLabel>
            <Textarea dir="auto" maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
            {touched && !reason.trim() ? <FieldError>{t("reasonRequired")}</FieldError> : null}
          </Field>
          <ErrorNote error={request.error} />
          <Actions onClose={onClose} pending={request.isPending} submit={t("submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── Reject a change directly (a reason is required) ── */

export function RejectChangeDialog({ budget, change, onClose }: { budget: BudgetRow; change: BudgetChange; onClose: () => void }) {
  const t = useTranslations("CompanyBudgetFlow.reject");
  const { company } = useCompany();
  const decide = useDecideBudgetChange(company.id);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description")}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!reason.trim()) return;
            decide.mutate(
              { departmentId: budget.departmentId, requestId: change.id, decision: "reject", reason: reason.trim() },
              {
                onSuccess: () => {
                  toast({ title: t("done") });
                  onClose();
                },
              },
            );
          }}
        >
          <Field invalid={touched && !reason.trim()}>
            <FieldLabel>{t("reason")}</FieldLabel>
            <Textarea dir="auto" maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
            {touched && !reason.trim() ? <FieldError>{t("reasonRequired")}</FieldError> : null}
          </Field>
          <ErrorNote error={decide.error} />
          <Actions onClose={onClose} pending={decide.isPending} submit={t("submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── New commitment ── */

export function CommitmentDialog({ budget, onClose }: { budget: BudgetRow; onClose: () => void }) {
  const t = useTranslations("CompanyBudgetFlow.commitment");
  const { company } = useCompany();
  const create = useCreateCommitment(company.id);
  const actionId = useActionId();
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const exact = parseDecimalInput(amount, 4);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("title")} description={t("description", { name: budget.title })}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!exact) return;
            create.mutate(
              { departmentId: budget.departmentId, budgetId: budget.id, amount: exact, actionId: actionId(JSON.stringify([budget.id, exact])) },
              {
                onSuccess: () => {
                  toast({ title: t("created") });
                  onClose();
                },
              },
            );
          }}
        >
          <AmountField label={t("amount", { currency: budget.currency })} value={amount} onChange={setAmount} invalid={touched && !exact} hint={t("amountHint")} />
          <ErrorNote error={create.error} />
          <Actions onClose={onClose} pending={create.isPending} submit={t("submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ── New alert rule ── */

export function AlertRuleDialog({ budget, onClose }: { budget: BudgetRow; onClose: () => void }) {
  const t = useTranslations("CompanyBudgetFlow.alerts");
  const { company } = useCompany();
  const create = useCreateBudgetAlert(company.id);
  const actionId = useActionId();
  const [threshold, setThreshold] = useState("");
  const [basis, setBasis] = useState<BudgetAlertBasis>("spent");
  const [touched, setTouched] = useState(false);
  const exact = parseDecimalInput(threshold, 4);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={t("newTitle")} description={t("newDescription", { name: budget.title })}>
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!exact) return;
            create.mutate(
              { departmentId: budget.departmentId, budgetId: budget.id, threshold: exact, basis, actionId: actionId(JSON.stringify([budget.id, exact, basis])) },
              {
                onSuccess: () => {
                  toast({ title: t("created") });
                  onClose();
                },
              },
            );
          }}
        >
          <Field>
            <FieldLabel>{t("basis")}</FieldLabel>
            <Segmented<BudgetAlertBasis>
              label={t("basis")}
              value={basis}
              onValueChange={setBasis}
              options={[
                { value: "spent", label: t("basisSpent") },
                { value: "committed", label: t("basisCommitted") },
              ]}
            />
          </Field>
          <AmountField label={t("threshold", { currency: budget.currency })} value={threshold} onChange={setThreshold} invalid={touched && !exact} hint={t("thresholdHint")} />
          <ErrorNote error={create.error} />
          <Actions onClose={onClose} pending={create.isPending} submit={t("submit")} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
