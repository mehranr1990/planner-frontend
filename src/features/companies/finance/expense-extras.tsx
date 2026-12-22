"use client";

import { Check, Download, History, Pencil, Send, Trash2, UserRoundCog, Undo2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AccessLoading } from "@/components/feedback/access-state";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { Expense } from "@/data/company-domain";
import { useCompanyRepository } from "@/data/company-provider";
import { useCompanyMutation, useExpenseReviewHistory, useExpenseRevisions, useSubmissionOptions } from "@/data/company-queries";
import { cn } from "@/lib/cn";
import { useCompany, useCompanyWritable } from "../company-gate";
import { useCompanyFormat } from "../format";
import { useOpenCompanySheet } from "../sheets/company-sheet-params";
import { ExpenseRoutePanel } from "./expense-route";
import { financeErrorKey } from "./finance-errors";

/*
 * P06-A · What the expense card adds in live mode (CO-1 / CO-2 / CO-9): the receipt (open, remove from a draft), sending
 * a draft for approval, the named reviewer's direct decision (only for a request that is NOT under a chain), changing
 * that reviewer, correcting or reversing an approved expense, and the revision / review history. Every control follows
 * what the server will allow; a refusal is shown with its reason.
 */

export function ExpenseExtras({ expense }: { expense: Expense }) {
  const t = useTranslations("CompanyFinance.expense");
  const { company, me, capabilities } = useCompany();
  const writable = useCompanyWritable();
  const own = expense.authorId === me.id;
  const manager = capabilities.seeAllExpenses || capabilities.managedDepartmentIds.includes(expense.departmentId);
  const [routing, setRouting] = useState(false);
  const draft = expense.status === "draft";
  const settled = expense.status === "approved" && expense.ledger === "approved";
  const direct = expense.status === "pending" && !expense.approvalId && !!expense.reviewer;
  return (
    <div className="flex flex-col gap-3">
      {expense.kind && expense.kind !== "original" && expense.status !== "approved" ? (
        <InlineAlert tone="info" title={t(`kind.${expense.kind}`)} description={t(`kindBody.${expense.kind}`)} />
      ) : null}
      {expense.status === "approved" && expense.ledger === "reversed" ? <InlineAlert tone="info" title={t("reversedTitle")} description={t("reversedBody")} /> : null}
      <ReceiptActions expense={expense} canRemove={own && writable && draft} />
      {own && writable && draft ? (
        routing ? (
          <ExpenseRoutePanel expense={expense} onSubmitted={() => setRouting(false)} />
        ) : (
          <Button className="gap-2 self-start" onClick={() => setRouting(true)}>
            <Icon icon={Send} size={16} />
            {expense.kind && expense.kind !== "original" ? t("submitCorrection") : t("submitForApproval")}
          </Button>
        )
      ) : null}
      {direct ? <DirectReview expense={expense} canChange={own && writable} /> : null}
      {writable && settled && (own || manager) ? <CorrectOrReverse expense={expense} /> : null}
      <HistorySections expense={expense} showReview={direct || !!expense.reviewer} />
      <span className="sr-only">{company.name}</span>
    </div>
  );
}

function ReceiptActions({ expense, canRemove }: { expense: Expense; canRemove: boolean }) {
  const t = useTranslations("CompanyFinance.expense.receipt");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const provider = useCompanyRepository();
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = useCompanyMutation(company.id, (repo, id) => repo.removeReceipt(id, expense.departmentId || null, expense.id));
  if (!expense.receipt) return null;
  const open = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const { name, blob } = await provider.downloadReceipt(company.id, expense.departmentId || null, expense.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      setFailed(tError(financeErrorKey(error)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" className="gap-1.5" disabled={busy} onClick={() => void open()}>
          <Icon icon={Download} size={14} />
          {t("open")}
        </Button>
        {canRemove ? (
          <ConfirmDialog
            title={t("removeTitle")}
            description={t("removeBody")}
            confirmLabel={t("remove")}
            cancelLabel={t("cancel")}
            tone="destructive"
            onConfirm={() => remove.mutate(undefined, { onSuccess: () => toast({ title: t("removed") }) })}
            trigger={
              <Button variant="ghost" size="sm" className="gap-1.5" disabled={remove.isPending}>
                <Icon icon={Trash2} size={14} />
                {t("remove")}
              </Button>
            }
          />
        ) : null}
      </div>
      {failed ? <InlineAlert tone="danger" title={t("failed")} description={failed} /> : null}
      {remove.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(remove.error))} /> : null}
    </div>
  );
}

/** The named reviewer's decision on a request that is not under a chain; the requester may change the reviewer. */
function DirectReview({ expense, canChange }: { expense: Expense; canChange: boolean }) {
  const t = useTranslations("CompanyFinance.direct");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const [reason, setReason] = useState("");
  const [needReason, setNeedReason] = useState(false);
  const [changing, setChanging] = useState(false);
  const [reviewerId, setReviewerId] = useState("");
  const options = useSubmissionOptions(company.id, expense.departmentId || null, changing);
  const decide = useCompanyMutation(company.id, (repo, id, vars: { decision: "approved" | "rejected"; reason: string | null }) => repo.decideExpense(id, expense.id, vars.decision, vars.reason));
  const reassign = useCompanyMutation(company.id, (repo, id, reviewer: { accessId: string; generation: number }) => repo.reassignExpenseReviewer(id, expense.id, reviewer));
  const candidates = (options.data?.reviewers ?? []).filter((person) => person.accessId !== expense.authorId && person.accessId !== expense.reviewer?.accessId);
  const run = (decision: "approved" | "rejected") => {
    if (decision === "rejected" && !reason.trim()) {
      setNeedReason(true);
      return;
    }
    decide.mutate({ decision, reason: reason.trim() || null }, { onSuccess: () => toast({ title: t(`done.${decision}`) }) });
  };
  return (
    <section aria-label={t("title")} className="flex flex-col gap-3 rounded-card-sm bg-subtle px-3 py-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-xs font-bold tracking-wide text-fg-secondary uppercase">{t("title")}</h3>
        <p className="text-xs text-fg-secondary">
          {t("reviewer")}: <bdi className="font-bold text-fg">{expense.reviewer?.name || t("unnamed")}</bdi>
        </p>
      </div>
      {expense.reviewerIsMe ? (
        <>
          <Field invalid={needReason && !reason.trim()}>
            <FieldLabel className="sr-only">{t("reason")}</FieldLabel>
            <Textarea dir="auto" value={reason} placeholder={t("reason")} onChange={(event) => setReason(event.target.value)} />
          </Field>
          {needReason && !reason.trim() ? <p className="text-xs font-semibold text-danger-text">{t("reasonRequired")}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button className="gap-1.5" size="sm" disabled={decide.isPending} onClick={() => run("approved")}>
              <Icon icon={Check} size={14} />
              {t("approve")}
            </Button>
            <Button variant="secondary" size="sm" className="gap-1.5" disabled={decide.isPending} onClick={() => run("rejected")}>
              <Icon icon={X} size={14} />
              {t("reject")}
            </Button>
          </div>
        </>
      ) : null}
      {decide.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(decide.error))} /> : null}
      {canChange ? (
        changing ? (
          <div className="flex flex-col gap-2">
            <Field>
              <FieldLabel>{t("newReviewer")}</FieldLabel>
              <Select value={reviewerId} onValueChange={setReviewerId} placeholder={t("chooseReviewer")} disabled={candidates.length === 0}>
                {candidates.map((person) => (
                  <SelectItem key={person.accessId} value={person.accessId}>
                    {person.name || person.accessId.slice(0, 8)}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            {options.data && candidates.length === 0 ? <p className="text-xs text-fg-secondary">{t("noOthers")}</p> : null}
            {reassign.isError ? <InlineAlert tone="danger" title={t("failed")} description={tError(financeErrorKey(reassign.error))} /> : null}
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={!reviewerId || reassign.isPending}
                onClick={() =>
                  reassign.mutate(
                    { accessId: reviewerId, generation: candidates.find((person) => person.accessId === reviewerId)?.generation ?? 0 },
                    {
                      onSuccess: () => {
                        toast({ title: t("changed") });
                        setChanging(false);
                      },
                    },
                  )
                }
              >
                {t("change")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setChanging(false)}>
                {t("cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" size="sm" className="gap-1.5 self-start" onClick={() => setChanging(true)}>
            <Icon icon={UserRoundCog} size={14} />
            {t("changeReviewer")}
          </Button>
        )
      ) : null}
    </section>
  );
}

/** An approved expense changes only through a new revision that is approved in turn. */
function CorrectOrReverse({ expense }: { expense: Expense }) {
  const t = useTranslations("CompanyFinance.expense");
  const tError = useTranslations("CompanyFinance.errors");
  const { company } = useCompany();
  const openSheet = useOpenCompanySheet();
  const reverse = useCompanyMutation(company.id, (repo, id) => repo.reverseExpense(id, expense.departmentId || null, expense.id));
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-fg-secondary">{t("correctHint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => openSheet("expense-new", { expense: expense.id, correct: "1" })}>
          <Icon icon={Pencil} size={14} />
          {t("correct")}
        </Button>
        <ConfirmDialog
          title={t("reverseTitle")}
          description={t("reverseBody")}
          confirmLabel={t("reverse")}
          cancelLabel={t("cancel")}
          tone="destructive"
          onConfirm={() => reverse.mutate(undefined, { onSuccess: () => toast({ title: t("reverseSaved"), description: t("reverseSavedBody") }) })}
          trigger={
            <Button variant="ghost" size="sm" className="gap-1.5" disabled={reverse.isPending}>
              <Icon icon={Undo2} size={14} />
              {t("reverse")}
            </Button>
          }
        />
      </div>
      {reverse.isError ? <InlineAlert tone="danger" title={t("reverseFailed")} description={tError(financeErrorKey(reverse.error))} /> : null}
    </div>
  );
}

function HistorySections({ expense, showReview }: { expense: Expense; showReview: boolean }) {
  const t = useTranslations("CompanyFinance.expense.history");
  const [open, setOpen] = useState<"revisions" | "review" | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" className="gap-1.5" aria-expanded={open === "revisions"} onClick={() => setOpen(open === "revisions" ? null : "revisions")}>
          <Icon icon={History} size={14} />
          {t("revisions")}
        </Button>
        {showReview ? (
          <Button variant="ghost" size="sm" className="gap-1.5" aria-expanded={open === "review"} onClick={() => setOpen(open === "review" ? null : "review")}>
            <Icon icon={History} size={14} />
            {t("review")}
          </Button>
        ) : null}
      </div>
      {open === "revisions" ? <Revisions expense={expense} /> : null}
      {open === "review" ? <ReviewEvents expense={expense} /> : null}
    </div>
  );
}

function Revisions({ expense }: { expense: Expense }) {
  const t = useTranslations("CompanyFinance.expense.history");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const revisions = useExpenseRevisions(company.id, expense.departmentId || null, expense.id);
  if (revisions.isError) return <InlineAlert tone="danger" title={t("failed")} />;
  if (!revisions.data) return <AccessLoading />;
  return (
    <ol className="flex flex-col gap-1.5" aria-label={t("revisions")}>
      {revisions.data.map((row) => (
        <li key={row.id} className={cn("flex flex-col gap-0.5 rounded-row px-3 py-2 inset-ring inset-ring-line", row.current && "bg-scope-soft/40")}>
          <span className="flex flex-wrap items-baseline gap-x-2 text-xs font-bold text-fg">
            {t("revision", { n: format.number(row.number) })} · {t(`kind.${row.kind}`)} · {t(`state.${row.state}`)}
            {row.current ? <span className="rounded-pill bg-surface px-2 py-0.5 text-xs font-semibold text-fg-secondary">{t("current")}</span> : null}
          </span>
          <span className="text-xs text-fg-secondary">
            <span className="tabular">{format.money(row.amount)}</span> · {format.day(row.date)}
            {row.categoryName ? (
              <>
                {" · "}
                <bdi>{row.categoryName}</bdi>
              </>
            ) : null}
            {row.reviewerName ? (
              <>
                {" · "}
                {t("reviewer")}: <bdi>{row.reviewerName}</bdi>
              </>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ReviewEvents({ expense }: { expense: Expense }) {
  const t = useTranslations("CompanyFinance.expense.history");
  const { company } = useCompany();
  const format = useCompanyFormat(company.currency);
  const events = useExpenseReviewHistory(company.id, expense.departmentId || null, expense.id);
  if (events.isError) return <InlineAlert tone="danger" title={t("failed")} />;
  if (!events.data) return <AccessLoading />;
  if (events.data.length === 0) return <p className="text-xs text-fg-secondary">{t("noReview")}</p>;
  return (
    <ol className="flex flex-col gap-1.5" aria-label={t("review")}>
      {events.data.map((row) => (
        <li key={row.id} className="flex flex-col gap-0.5 rounded-row px-3 py-2 inset-ring inset-ring-line">
          <span className="text-xs font-bold text-fg">
            {t.has(`action.${row.action}` as "action.SUBMIT") ? t(`action.${row.action}` as "action.SUBMIT") : row.action} · {format.day(row.at.slice(0, 10))}
          </span>
          <span className="text-xs text-fg-secondary">
            {row.reviewerName ? <bdi>{row.reviewerName}</bdi> : null}
            {row.reason ? (
              <>
                {row.reviewerName ? " · " : ""}“<bdi>{row.reason}</bdi>”
              </>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}
