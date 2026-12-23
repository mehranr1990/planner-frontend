"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import type { SocialCurrency } from "@/data/social-domain";
import { useFormerLedgers, useSettlements, useSocialMutation } from "@/data/social-queries";
import type { FormerCounterparty, FormerLedger } from "@/data/social-repositories";
import { ProductCard } from "@/design-system/surfaces/product-card";
import { cn } from "@/lib/cn";
import { SettlementRow } from "../expenses/settle-screen";
import { useLedgerErrorText } from "../expenses/use-ledger-error";
import { minorToInput, parseMinor, useSocialFormat } from "../format";
import { newClientOpId } from "../use-social";

/*
 * SOC-2 / BE-02 / GD-20: authorized financial obligations survive leaving a group or activity.
 * Each row is one ledger I can no longer enter: only my own net, my own settlements and the
 * payment controls. No names of the scope, no members, no expenses and no link into it (this
 * never restores group or activity access). Amounts stay exact minor units in the ledger's
 * single currency; nothing is converted or summed across scopes.
 */
export function FormerLedgersCard() {
  const t = useTranslations("SocialFinanceFlow.former");
  const former = useFormerLedgers();
  if (former.isError)
    return (
      <ProductCard as="section" aria-labelledby="former-ledgers" className="flex flex-col gap-3">
        <h2 id="former-ledgers" className="type-title text-fg">{t("title")}</h2>
        <InlineAlert tone="danger" title={t("loadError")} />
        <Button size="sm" variant="secondary" className="self-start" onClick={() => void former.refetch()}>{t("retry")}</Button>
      </ProductCard>
    );
  // Mock repositories do not serve former ledgers (null); an empty list means nothing is owed after leaving.
  if (!former.data || former.data.length === 0) return null;
  return (
    <ProductCard as="section" aria-labelledby="former-ledgers" className="flex flex-col gap-3">
      <h2 id="former-ledgers" className="type-title text-fg">{t("title")}</h2>
      <p className="text-xs text-fg-secondary">{t("intro")}</p>
      <ul className="flex flex-col gap-3">
        {former.data.map((row) => (
          <FormerLedgerRow key={`${row.scope.kind}:${row.scope.id}:${row.currencyCode}`} row={row} />
        ))}
      </ul>
    </ProductCard>
  );
}

function FormerLedgerRow({ row }: { row: FormerLedger }) {
  const t = useTranslations("SocialFinanceFlow.former");
  const format = useSocialFormat();
  // Own settlements only (the server filters a former party to its own); a refusal just hides the list.
  const settlements = useSettlements(row.scope);
  const [recording, setRecording] = useState(false);
  const mine = settlements.data ?? [];
  // Who I may pay comes from the server's eligible list for this ledger (not from payment history), so the first payment is possible.
  const counterparties = row.counterparties;
  const net = row.net;
  const currency = row.currency;
  return (
    <li className="flex flex-col gap-3 rounded-row bg-subtle p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-bold text-fg">{row.scope.kind === "group" ? t("group") : t("activity")}</span>
          <span className="text-xs text-fg-secondary">{currency ? net === 0 ? t("even") : net !== null && net > 0 ? t("owed") : t("owe") : row.currencyCode}</span>
        </span>
        {currency && net !== null ? (
          <span className={cn("text-base font-bold tabular", net > 0 ? "text-success-text" : net < 0 ? "text-danger-text" : "text-fg")}>{format.signed(net, currency)}</span>
        ) : null}
      </div>
      {!currency || net === null ? <p className="text-xs text-fg-secondary">{t("unsupported")}</p> : null}
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-bold tracking-wide text-fg-muted uppercase">{t("payments")}</h3>
        {mine.length === 0 ? (
          <p className="text-xs text-fg-secondary">{t("noPayments")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {mine.map((s) => (
              <SettlementRow key={s.id} settlement={s} />
            ))}
          </ul>
        )}
      </div>
      {currency && net !== null && net < 0 ? (
        counterparties.length === 0 ? (
          <p className="text-xs text-fg-muted">{t("noCounterparty")}</p>
        ) : recording ? (
          <RecordFormerPayment row={row} currency={currency} counterparties={counterparties} onDone={() => setRecording(false)} />
        ) : (
          <Button size="sm" variant="secondary" className="self-start" onClick={() => setRecording(true)}>
            {t("record")}
          </Button>
        )
      ) : null}
    </li>
  );
}

function RecordFormerPayment({ row, currency, counterparties, onDone }: { row: FormerLedger; currency: SocialCurrency; counterparties: FormerCounterparty[]; onDone: () => void }) {
  const t = useTranslations("SocialFinanceFlow.former");
  const tLedger = useTranslations("SocialFinanceFlow.ledger");
  const errorText = useLedgerErrorText();
  const format = useSocialFormat();
  const [toId, setToId] = useState(counterparties[0]!.id);
  const [amountText, setAmountText] = useState(row.net !== null && row.net < 0 ? minorToInput(-row.net, currency) : "");
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);
  // One operation id per intent (payee + amount + note): a retry of the same intent replays it, a changed intent gets a new one.
  const op = useRef<{ sig: string; id: string }>({ sig: "", id: newClientOpId("settlement") });
  const amount = parseMinor(amountText, currency);
  const debt = row.net !== null && row.net < 0 ? -row.net : 0;
  const amountOk = amount !== null && amount > 0 && amount <= debt;
  const record = useSocialMutation((repo) => {
    const sig = `${toId}|${amount}|${note.trim()}`;
    if (op.current.sig !== sig) op.current = { sig, id: op.current.sig === "" ? op.current.id : newClientOpId("settlement") };
    // A former ledger always has a fixed currency: no ledger-currency confirmation is involved.
    return repo.settlements.record({ scope: row.scope, fromId: "me", toId, amount: amount!, note, clientOpId: op.current.id });
  });
  return (
    <form
      method="post"
      className="flex flex-col gap-3 rounded-row bg-surface p-3"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (!amountOk) return;
        record.mutate(undefined, {
          onSuccess: () => {
            toast({ title: t("recorded"), tone: "success" });
            op.current = { sig: "", id: newClientOpId("settlement") };
            onDone();
          },
        });
      }}
    >
      <h4 className="text-sm font-bold text-fg">{t("recordTitle")}</h4>
      <Field>
        <FieldLabel>{t("counterparty")}</FieldLabel>
        {counterparties.length === 1 ? (
          <p className="text-sm text-fg">{counterparties[0]!.name || t("unnamedParty")}</p>
        ) : (
          <Select value={toId} onValueChange={setToId}>
            {counterparties.map((p) => (
              <SelectItem key={p.id} value={p.id}>{p.name || t("unnamedParty")}</SelectItem>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-xs text-fg-secondary">{tLedger("fixed", { currency: format.unit(currency) })}</p>
      <Field invalid={touched && !amountOk}>
        <FieldLabel>{t("amount", { unit: format.unit(currency) })}</FieldLabel>
        <Input dir="ltr" inputMode="decimal" className="tabular" value={amountText} onChange={(event) => setAmountText(event.target.value)} />
        {touched && !amountOk ? <FieldError>{amount !== null && amount > debt ? t("amountTooLarge", { max: format.money(debt, currency) }) : t("amountInvalid")}</FieldError> : null}
      </Field>
      <Field>
        <FieldLabel>{t("note")}</FieldLabel>
        <Input dir="auto" value={note} onChange={(event) => setNote(event.target.value)} />
      </Field>
      {record.isError ? <InlineAlert tone="danger" title={errorText(record.error)} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={record.isPending}>{t("submit")}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>{t("cancel")}</Button>
      </div>
    </form>
  );
}
