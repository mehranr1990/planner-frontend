"use client";

import { useLocale, useTranslations } from "next-intl";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectItem } from "@/components/ui/select";
import { LEDGER_CURRENCIES, ledgerCurrencyLabel } from "../expenses/ledger-currency";

/*
 * The only currency selector Social offers (GD-20 / BE-18): one supported
 * currency per Group or Activity ledger. "" = not chosen yet (optional at
 * create; the first expense or settlement fixes it). Locked once financial
 * activity exists. No per-expense currency, no conversion.
 */
export const UNSET_LEDGER = "";
const UNSET_VALUE = "__unset";

export function LedgerCurrencyField({
  value,
  onChange,
  scope,
  locked = false,
  disabled = false,
}: {
  value: string;
  onChange: (code: string) => void;
  scope: "group" | "activity";
  locked?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("SocialCreateFlow.ledger");
  const locale = useLocale();
  // A currency the server already holds stays visible even if this screen does not offer it for new ledgers.
  const codes: string[] = [...LEDGER_CURRENCIES];
  if (value && !codes.includes(value)) codes.push(value);
  return (
    <Field>
      <FieldLabel>{t("label")}</FieldLabel>
      <Select value={value === UNSET_LEDGER ? UNSET_VALUE : value} onValueChange={(next) => onChange(next === UNSET_VALUE ? UNSET_LEDGER : next)} disabled={disabled || locked}>
        <SelectItem value={UNSET_VALUE}>{t("unset")}</SelectItem>
        {codes.map((code) => (
          <SelectItem key={code} value={code}>
            {ledgerCurrencyLabel(code, locale)}
          </SelectItem>
        ))}
      </Select>
      <FieldDescription>{locked ? t("locked") : value === UNSET_LEDGER ? `${t("unsetNote")} ${t(scope === "group" ? "hintGroup" : "hintActivity")}` : t(scope === "group" ? "hintGroup" : "hintActivity")}</FieldDescription>
    </Field>
  );
}
