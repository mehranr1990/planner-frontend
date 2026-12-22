"use client";

import { useCallback } from "react";
import { useProjectFormat } from "@/features/projects/format";
import { formatDecimal } from "@/lib/locale/decimal";

/** Exact server decimals for display: grouped, in the user's digits, never rounded and never a Number. */
export function useBudgetMoney() {
  const { digits } = useProjectFormat();
  return useCallback(
    (value: string, currency?: string) => {
      const text = formatDecimal(value, digits);
      return currency ? `${text}\u00a0${currency}` : text;
    },
    [digits],
  );
}
