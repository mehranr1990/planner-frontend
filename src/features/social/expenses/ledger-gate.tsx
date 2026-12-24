"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { isLiveApi } from "@/api/runtime";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectItem } from "@/components/ui/select";
import { socialCurrencyOfCode } from "@/data/social-currencies";
import type { ExpenseScope, SocialCurrency } from "@/data/social-domain";
import { useLedgerCurrency } from "@/data/social-queries";
import { DEFAULT_LEDGER_CURRENCY, LEDGER_CURRENCIES, ledgerCurrencyLabel } from "./ledger-currency";

/*
 * First financial record of an UNSET ledger (owner decision, P07): the person picks the ledger
 * currency in the form (Rial is only the suggestion), then explicitly confirms it in a dialog
 * BEFORE anything is sent. The first record makes it permanent. The amount, the split and the
 * units all follow the chosen currency, so minor units are never parsed in another scale.
 * Nothing here ever locks an unset ledger silently, and no per-expense currency exists after that.
 */

export interface LedgerGate {
  /** Live and the server says the ledger has no currency yet. */
  unset: boolean;
  /** Still reading the ledger (submit stays disabled: it is not yet known whether a choice is needed). */
  loading: boolean;
  /** The currency amounts are typed and shown in: the fixed ledger's, or the current choice while unset (the choice starts at the Rial SUGGESTION). */
  currency: SocialCurrency;
  /** The ledger's own fixed currency; null while it is unset or still unknown (then no unit is claimed as "the ledger's"). */
  fixed: SocialCurrency | null;
  /** ISO code to send as `ledgerCurrency` (only while unset). */
  confirmedCode: string | undefined;
  chosen: string;
  setChosen: (code: string) => void;
}

export function useLedgerGate(scope: ExpenseScope, fixed: SocialCurrency | null, enabled = true): LedgerGate {
  const live = isLiveApi();
  const state = useLedgerCurrency(scope, enabled && live);
  const [chosen, setChosen] = useState<string>(DEFAULT_LEDGER_CURRENCY);
  const loading = enabled && live && state.isPending;
  const unset = enabled && live && state.data?.code === null;
  // The pre-selected Rial is a SUGGESTION for the picker only (the person still confirms it); it is never the ledger's currency.
  const picked = socialCurrencyOfCode(chosen) ?? socialCurrencyOfCode(DEFAULT_LEDGER_CURRENCY)!;
  const known = fixed ?? (unset ? null : state.data?.currency ?? null);
  return { unset, loading, currency: unset ? picked : (known ?? picked), fixed: unset ? null : known, confirmedCode: unset ? chosen : undefined, chosen, setChosen };
}

/** Inline currency choice shown only while the ledger is unset. */
export function LedgerChoiceField({ gate, onChange }: { gate: LedgerGate; onChange?: (code: string) => void }) {
  const t = useTranslations("SocialFinanceFlow.ledger");
  const tCurrency = useTranslations("Social.currency");
  const locale = useLocale();
  if (!gate.unset) return null;
  return (
    <Field>
      <FieldLabel>{t("choose")}</FieldLabel>
      {/* P11: the ledger itself has no currency; the preselected option below is only a suggestion. */}
      <p className="text-xs font-medium text-fg-secondary" data-testid="ledger-currency-not-chosen">
        {tCurrency("notChosen")}
      </p>
      <Select
        value={gate.chosen}
        onValueChange={(code) => {
          gate.setChosen(code);
          onChange?.(code);
        }}
      >
        {LEDGER_CURRENCIES.map((code) => (
          <SelectItem key={code} value={code}>
            {ledgerCurrencyLabel(code, locale)}
          </SelectItem>
        ))}
      </Select>
      <FieldDescription>{t("chooseHint")}</FieldDescription>
    </Field>
  );
}

/** The explicit confirmation before the first record fixes the currency for good. */
export function LedgerConfirmDialog({ open, code, kind, pending, onConfirm, onBack }: { open: boolean; code: string; kind: "expense" | "settlement"; pending?: boolean; onConfirm: () => void; onBack: () => void }) {
  const t = useTranslations("SocialFinanceFlow.ledger");
  const locale = useLocale();
  const name = ledgerCurrencyLabel(code, locale);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onBack())}>
      <DialogContent title={t("confirmTitle")}>
        <p className="text-sm text-fg-secondary">{t(kind === "expense" ? "confirmBodyExpense" : "confirmBodySettlement", { currency: name })}</p>
        <DialogFooter className="sheet-actions">
          <Button type="button" variant="secondary" onClick={onBack}>
            {t("confirmBack")}
          </Button>
          <Button type="button" disabled={pending} onClick={onConfirm}>
            {t("confirmAction", { currency: name })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
