"use client";

import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { useSocialErrorText } from "../use-social";
import { ledgerErrorKey } from "./ledger-currency";

/** Ledger-currency refusals (422 mismatch / 409 locked) get their own message; every other error keeps the Social text. */
export function useLedgerErrorText() {
  const t = useTranslations("SocialFinanceFlow.ledger");
  const generic = useSocialErrorText();
  return useCallback(
    (error: unknown) => {
      const key = ledgerErrorKey(error);
      return key ? t(key) : generic(error);
    },
    [t, generic],
  );
}
