"use client";

import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ApiHttpError } from "@/api/errors";
import { getPlannerToday } from "@/data/clock";
import { useReportingContexts } from "@/data/company-reporting-queries";
import type { ReportingContext, ReportingWindow } from "@/data/company-reporting-repo";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { convertDigits } from "@/lib/locale/digits";
import { useCompany } from "../company-gate";
import { useCompanyFormat } from "../format";

/*
 * P06-D · CO-13 shared pieces of the live Reports screen: which reporting context is shown, the periods sent to the
 * server, how an instant reads, and the words for a refused call.
 */

const DAY_MS = 86_400_000;

/** The server's report window: `days` local days ending today (at most 93). */
export function reportWindow(days: number): ReportingWindow {
  const toDate = getPlannerToday();
  return { fromDate: addDaysToDay(toDate, -days), toDate, timezone: getPlannerTimeZone() };
}

/** A KPI / analytics range of `days` ending at `stamp` (fixed per refresh so the query key is stable). */
export function instantRange(days: number, stamp: number) {
  return { from: new Date(stamp - days * DAY_MS).toISOString(), to: new Date(stamp).toISOString() };
}

export type ScopeState =
  | { status: "loading" }
  | { status: "error"; refetch: () => void }
  | { status: "none" }
  | { status: "forbidden"; wanted: string | null }
  | { status: "ok"; context: ReportingContext; fallback: boolean };

/**
 * Which reporting context the screen shows: the header scope chip's department when the caller may read it, else (only
 * when "All departments" is chosen) the first area the caller manages. The scope narrows, it never widens.
 */
export function useReportingScope(): ScopeState {
  const { company, departmentId } = useCompany();
  const contexts = useReportingContexts(company.id);
  if (contexts.isError) return { status: "error", refetch: () => void contexts.refetch() };
  if (!contexts.data) return { status: "loading" };
  const managed = contexts.data.filter((context) => context.manages);
  if (managed.length === 0) return { status: "none" };
  const wanted = departmentId ?? null;
  const chosen = contexts.data.find((context) => context.departmentId === wanted);
  if (chosen?.manages) return { status: "ok", context: chosen, fallback: false };
  if (wanted === null) return { status: "ok", context: managed[0]!, fallback: true };
  return { status: "forbidden", wanted };
}

/** The key (`CompanyReporting.errors.<key>` or a form key) that explains a refused reporting call. */
export function reportingErrorKey(error: unknown): string {
  if (error instanceof ApiHttpError && error.status === 429) return "busy";
  if (error instanceof ApiHttpError && error.status === 503) return "unavailable";
  if (!(error instanceof RepositoryError)) return "failed";
  const known = [
    "busy",
    "unavailable",
    "source-changed",
    "too-large",
    "window-invalid",
    "range-invalid",
    "kpi-conflict",
    "kpi-future",
    "held",
  ];
  if (known.includes(error.message)) return error.message;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "not-found") return "notFound";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  return "failed";
}

/** The refusal of a failed call, always said as a refusal. */
export function ReportingError({ error }: { error: unknown }) {
  const t = useTranslations("CompanyReporting");
  const te = useTranslations("CompanyReporting.errors");
  if (!error) return null;
  return <InlineAlert tone="danger" title={t("failed")} description={te(reportingErrorKey(error) as "failed")} />;
}

/** "12 Dec 2026 14:05" in the user's calendar and digits; the time part is the instant's UTC clock as served. */
export function useInstantText() {
  const format = useCompanyFormat(null);
  return useCallback(
    (instant: string) => {
      const time = `${instant.slice(11, 13)}:${instant.slice(14, 16)}`;
      return `${format.day(instant.slice(0, 10), "short")} ${convertDigits(time, format.digits)}`;
    },
    [format],
  );
}
