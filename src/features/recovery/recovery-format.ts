"use client";

import { useCallback, useMemo } from "react";
import { getPlannerNow } from "@/data/clock";
import { usePreferences } from "@/features/preferences/use-preferences";
import { formatDate, formatTime } from "@/lib/dates/format";
import { convertDigits, formatNumber } from "@/lib/locale/digits";

/*
 * Instants for the recovery surfaces: the server's deadline in the user's calendar (Jalali by
 * default) WITH the time, and the exact time left. Never a rounded "about a week".
 */
export function useRecoveryFormat() {
  const { calendar, locale, digits } = usePreferences();
  const options = useMemo(() => ({ calendar, locale, digits }), [calendar, locale, digits]);
  const dateTime = useCallback((iso: string) => {
    const at = new Date(iso);
    return `${formatDate(at, "full", options)} · ${formatTime(at, options)}`;
  }, [options]);
  /** Whole days and hours left to the deadline (never negative). */
  const remaining = useCallback((iso: string): { days: number; hours: number; ended: boolean } => {
    const ms = Date.parse(iso) - Date.parse(getPlannerNow());
    if (!(ms > 0)) return { days: 0, hours: 0, ended: true };
    return { days: Math.floor(ms / 86_400_000), hours: Math.floor((ms % 86_400_000) / 3_600_000), ended: false };
  }, []);
  const number = useCallback((value: number) => formatNumber(value, digits), [digits]);
  const digitsOf = useCallback((text: string) => convertDigits(text, digits), [digits]);
  return { dateTime, remaining, number, digitsOf };
}
