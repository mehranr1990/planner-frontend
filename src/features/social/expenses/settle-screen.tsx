"use client";

import { CircleCheck, HandCoins } from "lucide-react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { isLiveApi } from "@/api/runtime";
import { AccessLoading, AccessState } from "@/components/feedback/access-state";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ErrorState } from "@/components/feedback/state-views";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import type { ExpenseScope, ScopeBalance, Settlement, SocialCurrency } from "@/data/social-domain";
import { useActivity, useScopeBalance, useSettlements, useSocialMutation } from "@/data/social-queries";
import { SocialError } from "@/data/social-repositories";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { SignatureCard, SignatureCardAction } from "@/design-system/surfaces/signature-card";
import { cn } from "@/lib/cn";
import { minorToInput, parseMinor, useSocialFormat } from "../format";
import { socialHref } from "../paths";
import { useSocialGroup } from "../social-gate";
import { isUnsupported, PersonAvatar, SocialPageHeader, SocialUnsupported } from "../social-ui";
import { newClientOpId, useSocialErrorText } from "../use-social";
import { SettlementCancel } from "../live/activity-live";
import { usePostToPersonalFinance } from "./expense-form";
import { RecordInPersonalFinance } from "./record-in-personal-finance";
import { LedgerChoiceField, LedgerConfirmDialog, useLedgerGate } from "./ledger-gate";
import { ledgerErrorKey, participantIneligible, settlementExceedsBalance } from "./ledger-currency";
import { useLedgerErrorText } from "./use-ledger-error";

/*
 * SO-09 · Settle up (…/expenses/settle). The app never moves money: a
 * settlement is an acknowledgement record. Either side records a payment
 * (amount, note); the other side confirms it (Confirm received) or marks
 * Not received with a note (S7). Suggested transfers are the minimum set
 * from approved balances; any partial amount can be recorded. Record payment
 * signature card (notch). On confirmation each side may record it once in
 * Personal Finance (explicit, idempotent; Toman only).
 */

export function GroupSettleScreen() {
  const group = useSocialGroup();
  return <SettleView scope={{ kind: "group", id: group.id }} currency={group.currency} group={group} />;
}

export function ActivitySettleScreen() {
  const { id } = useParams<{ id: string }>();
  const activity = useActivity(id);
  if (activity.isError) return isUnsupported(activity.error) ? <SocialUnsupported /> : activity.error instanceof SocialError ? <AccessState kind="social-not-available" /> : <ErrorState onRetry={() => void activity.refetch()} />;
  if (!activity.data) return <AccessLoading />;
  const a = activity.data;
  return <SettleView scope={{ kind: "activity", id: a.id }} currency={a.currency} group={a.group && !a.isGuest ? a.group : null} activityCrumb={{ id: a.id, title: a.title }} />;
}

function SettleView({ scope, group, activityCrumb }: { scope: ExpenseScope; currency: SocialCurrency | null; group: { id: string; name: string } | null; activityCrumb?: { id: string; title: string } }) {
  const t = useTranslations("Social");
  const format = useSocialFormat();
  const balance = useScopeBalance(scope);
  const settlements = useSettlements(scope);
  const [prefill, setPrefill] = useState<{ fromId: string; toId: string; amount: number } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const trail = [
    ...(activityCrumb ? [{ label: activityCrumb.title, href: socialHref.activity(activityCrumb.id) }] : []),
    { label: t("expenses.title"), href: socialHref.expenses(scope) },
    { label: t("settle.title") },
  ];
  const header = <SocialPageHeader group={group} trail={trail} title={t("settle.title")} subtitle={t("settle.noMoney")} />;
  // Only a refusal (403/404) means the group is not available; a transient server failure (5xx, network) offers a retry.
  if (balance.isError) return <>{header}{isUnsupported(balance.error) ? <SocialUnsupported /> : balance.error instanceof SocialError ? <AccessState kind="social-not-available" /> : <ErrorState onRetry={() => void balance.refetch()} />}</>;
  if (settlements.isError) return <>{header}{isUnsupported(settlements.error) ? <SocialUnsupported /> : settlements.error instanceof SocialError ? <AccessState kind="social-not-available" /> : <ErrorState onRetry={() => void settlements.refetch()} />}</>;
  if (!balance.data || !settlements.data) return <>{header}<AccessLoading /></>;
  const b = balance.data;
  const name = (id: string) => (id === "me" ? t("common.you") : (b.members.find((m) => m.id === id)?.name ?? id));
  const mine = b.transfers.filter((tr) => tr.fromId === "me" || tr.toId === "me");
  const waiting = settlements.data.filter((s) => s.awaitingMe);
  const others = settlements.data.filter((s) => !s.awaitingMe);

  return (
    <>
      {header}
      <InlineAlert tone="info" title={t("settle.noMoney")} description={t("settle.noMoneyBody")} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          {waiting.length > 0 ? (
            <ProductCard as="section" aria-labelledby="waiting-you" className="flex flex-col gap-3">
              <h2 id="waiting-you" className="type-title text-fg">{t("settle.waitingForYou")}</h2>
              <ul className="flex flex-col gap-2">
                {waiting.map((s) => (
                  <SettlementRow key={s.id} settlement={s} />
                ))}
              </ul>
            </ProductCard>
          ) : null}
          <ProductCard as="section" aria-labelledby="transfers" className="flex flex-col gap-3">
            <h2 id="transfers" className="type-title text-fg">{t("settle.transfers")}</h2>
            {mine.length === 0 ? (
              <p className="flex items-center gap-2 rounded-row bg-subtle p-4 text-sm font-semibold text-success-text">
                <Icon icon={CircleCheck} size={16} />
                {b.transfers.length === 0 && b.everyone ? t("settle.allSettled") : b.everyone ? t("settle.mineSettled") : t("settle.nothingToPay")}
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {mine.map((tr) => (
                  <li key={`${tr.fromId}-${tr.toId}`} className="flex flex-wrap items-center gap-3 rounded-row bg-subtle px-3 py-2.5">
                    <PersonAvatar person={b.members.find((m) => m.id === (tr.fromId === "me" ? tr.toId : tr.fromId)) ?? { id: "?", name: "?", initials: "?" }} />
                    <bdi className="min-w-0 flex-1 basis-40 text-sm font-semibold text-fg">{tr.fromId === "me" ? t("settle.pay", { name: name(tr.toId) }) : t("settle.receive", { name: name(tr.fromId) })}</bdi>
                    <span className="text-sm font-bold tabular">{format.money(tr.amount, b.currency)}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setPrefill({ fromId: tr.fromId, toId: tr.toId, amount: tr.amount });
                        formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
                      }}
                    >
                      {t("settle.record")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-fg-muted">{t("settle.transfersNote")}</p>
          </ProductCard>
          <ProductCard as="section" aria-labelledby="payments" className="flex flex-col gap-3">
            <h2 id="payments" className="type-title text-fg">{t("settle.history")}</h2>
            {others.length === 0 ? (
              <p className="rounded-row bg-subtle p-4 text-sm text-fg-secondary">{t("settle.noHistory")}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {others.map((s) => (
                  <SettlementRow key={s.id} settlement={s} />
                ))}
              </ul>
            )}
          </ProductCard>
        </div>
        <div ref={formRef}>
          <RecordCard key={prefill ? `${prefill.fromId}-${prefill.toId}-${prefill.amount}` : "blank"} scope={scope} balance={b} prefill={prefill} />
        </div>
      </div>
    </>
  );
}

function RecordCard({ scope, balance: b, prefill }: { scope: ExpenseScope; balance: ScopeBalance; prefill: { fromId: string; toId: string; amount: number } | null }) {
  const t = useTranslations("Social");
  const tLedger = useTranslations("SocialFinanceFlow.ledger");
  const errorText = useLedgerErrorText();
  const tFlow = useTranslations("SocialFinanceFlow");
  // The Backend only records a payment from someone who owes to someone who is owed (422, reason not published): a plain validation refusal here means the pair is not debtor to creditor.
  const directionRefused = (error: unknown) => error instanceof SocialError && error.code === "invalid" && ledgerErrorKey(error) === null && !settlementExceedsBalance(error);
  const format = useSocialFormat();
  // The ledger answers with its own currency; a payment is always in it (one currency per scope, read-only here).
  // While the ledger is still unset (live) the person chooses and then confirms it for this first payment.
  const gate = useLedgerGate(scope, b.currency);
  const currency = gate.currency;
  const [confirming, setConfirming] = useState(false);
  // P11B: a member without the aggregate permission only ever pays, to the people the server says they owe.
  const memberOnly = b.everyone === null && !!b.payees;
  const payeeAmount = (id: string) => b.payees?.find((p) => p.person.id === id)?.amount ?? null;
  const toChoices = memberOnly ? b.members.filter((m) => payeeAmount(m.id) !== null) : b.members;
  const fromChoices = memberOnly ? b.members.filter((m) => m.id === "me") : b.members;
  const firstOther = (memberOnly ? toChoices[0]?.id : b.members.find((m) => m.id !== "me")?.id) ?? "";
  const [fromId, setFromId] = useState(prefill?.fromId ?? "me");
  const [toId, setToId] = useState(prefill?.toId ?? firstOther);
  const [amountText, setAmountText] = useState(prefill ? minorToInput(prefill.amount, currency) : memberOnly && payeeAmount(firstOther) ? minorToInput(payeeAmount(firstOther)!, currency) : "");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  const opId = useRef(newClientOpId("settlement"));
  const amount = parseMinor(amountText, currency);
  const amountOk = amount !== null && amount > 0;
  const partiesOk = fromId !== toId && (fromId === "me" || toId === "me") && (!memberOnly || (fromId === "me" && payeeAmount(toId) !== null));
  const record = useSocialMutation((repo) => repo.settlements.record({ scope, fromId, toId, amount: amount!, note, clientOpId: opId.current, ...(gate.confirmedCode ? { ledgerCurrency: gate.confirmedCode } : {}) }));
  const other = fromId === "me" ? toId : fromId;
  const submit = () => {
    setTouched(true);
    if (!amountOk || !partiesOk) return;
    if (gate.unset) {
      setConfirming(true);
      return;
    }
    send();
  };
  const send = () =>
    record.mutate(undefined, {
      onSettled: () => setConfirming(false),
      onSuccess: () => {
        toast({ title: t("settle.recorded", { name: b.members.find((m) => m.id === other)?.name ?? "" }), tone: "success" });
        opId.current = newClientOpId("settlement");
        setAmountText("");
        setNote("");
        setTouched(false);
      },
    });
  const person = (id: string) => (id === "me" ? t("common.you") : (b.members.find((m) => m.id === id)?.name ?? id));
  return (
    <SignatureCard as="section" aria-labelledby="record-title" contentClassName="flex flex-col gap-3" action={<SignatureCardAction label={t("settle.record")} icon={HandCoins} disabled={record.isPending} onClick={submit} />}>
      <h2 id="record-title" className="pe-16 type-h2 text-fg">{t("settle.recordTitle")}</h2>
      <p className="text-xs text-fg-secondary">{t("settle.noMoney")}</p>
      <form method="post"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          <Field invalid={touched && !partiesOk}>
            <FieldLabel>{t("settle.from")}</FieldLabel>
            <Select value={fromId} onValueChange={setFromId}>
              {fromChoices.map((m) => (
                <SelectItem key={m.id} value={m.id}>{person(m.id)}</SelectItem>
              ))}
            </Select>
          </Field>
          <Field invalid={touched && !partiesOk}>
            <FieldLabel>{t("settle.to")}</FieldLabel>
            <Select
              value={toId}
              onValueChange={(next) => {
                setToId(next);
                const owed = memberOnly ? payeeAmount(next) : null;
                if (owed) setAmountText(minorToInput(owed, currency));
              }}
            >
              {toChoices.map((m) => (
                <SelectItem key={m.id} value={m.id}>{memberOnly && payeeAmount(m.id) !== null ? t("settle.payeeOption", { name: person(m.id), amount: format.money(payeeAmount(m.id)!, b.currency) }) : person(m.id)}</SelectItem>
              ))}
            </Select>
            {memberOnly && toChoices.length === 0 ? <p className="text-xs text-fg-secondary">{t("settle.nothingToPay")}</p> : null}
            {touched && !partiesOk ? <FieldError>{t("settle.partiesInvalid")}</FieldError> : null}
          </Field>
        </div>
        <LedgerChoiceField gate={gate} />
        {gate.unset || gate.fixed === null ? null : <p className="text-xs text-fg-secondary">{tLedger("fixed", { currency: format.unit(gate.fixed) })}</p>}
        <Field invalid={touched && !amountOk}>
          <FieldLabel>{t("settle.amount", { unit: format.unit(gate.unset ? currency : gate.fixed) })}</FieldLabel>
          <Input dir="ltr" inputMode="decimal" className="tabular" value={amountText} onChange={(event) => setAmountText(event.target.value)} />
          {touched && !amountOk ? <FieldError>{t("settle.amountInvalid")}</FieldError> : null}
        </Field>
        <Field>
          <FieldLabel>{t("settle.note")}</FieldLabel>
          <Input dir="auto" value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        {record.isError ? <InlineAlert tone="danger" title={settlementExceedsBalance(record.error) ? tFlow("settle.exceedsBalance") : participantIneligible(record.error) || directionRefused(record.error) ? tFlow("settle.directionRefused") : errorText(record.error)} /> : null}
        <p className="text-xs text-fg-muted">{tLedger("hint")}</p>
        <Button type="submit" disabled={record.isPending || gate.loading}>{t("settle.record")}</Button>
      </form>
      <LedgerConfirmDialog open={confirming} code={gate.chosen} kind="settlement" pending={record.isPending} onConfirm={send} onBack={() => setConfirming(false)} />
    </SignatureCard>
  );
}

export function SettlementRow({ settlement: s }: { settlement: Settlement }) {
  const t = useTranslations("Social");
  const format = useSocialFormat();
  const errorText = useSocialErrorText();
  const [disputing, setDisputing] = useState(false);
  const [note, setNote] = useState("");
  const confirm = useSocialMutation((repo) => repo.settlements.confirm(s.id));
  const dispute = useSocialMutation((repo) => repo.settlements.dispute(s.id, note));
  const post = usePostToPersonalFinance();
  const name = (p: { id: string; name: string }) => (p.id === "me" ? t("common.you") : p.name);
  const other = s.recordedBy.id === s.from.id ? s.to : s.from;
  const tone = s.status === "confirmed" ? "bg-success-soft text-success-text" : s.status === "disputed" ? "bg-danger-soft text-danger-text" : "bg-warning-soft text-warning-text";
  return (
    <li className="flex flex-col gap-2 rounded-row bg-subtle px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <PersonAvatar person={s.recordedBy} />
        <span className="flex min-w-0 flex-1 basis-40 flex-col">
          <bdi className="text-sm font-semibold text-fg">{t("settle.line", { from: name(s.from), to: name(s.to) })}</bdi>
          <span className="text-xs text-fg-secondary">
            {[s.note, format.relative(s.at), s.status === "recorded" && !s.awaitingMe ? t("settle.waiting", { name: name(other) }) : null].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className="text-sm font-bold tabular">{format.money(s.amount, s.currency)}</span>
        <span className={cn("rounded-pill px-2.5 py-0.5 text-xs font-bold", tone)}>{t(`settle.statusLabel.${s.status}`)}</span>
      </div>
      {s.status === "disputed" && s.disputeNote ? <p className="text-xs text-danger-text">{t("settle.disputed", { note: s.disputeNote })}</p> : null}
      {s.awaitingMe ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={confirm.isPending} onClick={() => confirm.mutate(undefined, { onSuccess: () => toast({ title: t("settle.confirmed"), tone: "success" }), onError: (e) => toast({ title: errorText(e), tone: "danger" }) })}>
            {t("settle.confirm")}
          </Button>
          {s.status === "recorded" ? (
            <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setDisputing(true)}>
              {t("settle.notReceived")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <SettlementCancel settlement={s} />
      {isLiveApi() ? <RecordInPersonalFinance settlement={s} /> : null}
      {!isLiveApi() && s.status === "confirmed" && s.currency === "toman" ? (
        s.postedToFinance || post.data === true ? (
          <span className="flex items-center gap-1 text-xs font-bold text-success-text">
            <Icon icon={CircleCheck} size={14} />
            {t("settle.financeDone")}
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            disabled={post.isPending}
            onClick={() => post.mutate({ key: `settlement:${s.id}:me`, amount: s.amount, currency: s.currency, title: `${t("settle.title")} · ${s.scopeName}`, day: (s.confirmedAt ?? getPlannerToday()).slice(0, 10), kind: s.from.id === "me" ? "expense" : "income" })}
          >
            {t("settle.finance")}
          </Button>
        )
      ) : null}
      <Dialog open={disputing} onOpenChange={setDisputing}>
        <DialogContent title={t("settle.disputeTitle")}>
          <form method="post"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!note.trim()) return;
              dispute.mutate(undefined, { onSuccess: () => setDisputing(false) });
            }}
          >
            <Field>
              <FieldLabel>{t("settle.disputeNote", { name: name(s.recordedBy) })}</FieldLabel>
              <Textarea dir="auto" value={note} onChange={(event) => setNote(event.target.value)} />
            </Field>
            {dispute.isError ? <p className="text-sm font-semibold text-danger-text">{errorText(dispute.error)}</p> : null}
            <DialogFooter className="sheet-actions">
              <Button type="button" variant="secondary" onClick={() => setDisputing(false)}>{t("common.cancel")}</Button>
              <Button type="submit" disabled={!note.trim() || dispute.isPending}>{t("settle.notReceived")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </li>
  );
}
