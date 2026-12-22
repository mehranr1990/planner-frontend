"use client";

import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "@/data/repositories";
import { dayOfInstant, instantToClockTime } from "@/lib/dates/clock-time";
import { useProjectFormat } from "@/features/projects/format";

/*
 * P06-C · Shared helpers of the live resource screens: the key (`CompanyResourceFlow.errors.<key>`) that explains a
 * refused call, and date / time display of server instants in the planner zone.
 */
export const RESOURCE_REASONS = [
  "workflow-required",
  "unavailable",
  "physical-asset-required",
  "workflow-immutable",
  "tag-taken",
  "return-date",
  "self-approval",
  "role-required",
  "changed",
  "request-refused",
  "retire-blocked",
  "allocation-changed",
  "return-refused",
  "title-revision",
  "asset-unavailable",
  "custody-returned",
  "maintenance-changed",
  "availability-exists",
  "resource-retired",
  "title-required",
  "steps",
  "dates",
  "seats",
  "kind-required",
  "minutes",
  "range",
  "not-available",
] as const;

export type ResourceErrorKey = (typeof RESOURCE_REASONS)[number] | "forbidden" | "invalid" | "unsupported" | "notFound" | "busy" | "failed" | "partial";

export function resourceErrorKey(error: unknown): ResourceErrorKey {
  if (error instanceof ApiHttpError && error.status === 429) return "busy";
  if (!(error instanceof RepositoryError)) return "failed";
  if (error.code === "partial") return "partial";
  // The existing add-resource adapter reports a refused asset tag in words.
  if (error.code === "conflict" && error.message.startsWith("Asset tag already used")) return "tag-taken";
  if ((RESOURCE_REASONS as readonly string[]).includes(error.message)) return error.message as ResourceErrorKey;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "changed";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}

/** Translates the error of a failed call (the partial case appends the reason of the step that stopped). */
export function useResourceError() {
  const t = useTranslations("CompanyResourceFlow.errors");
  return useCallback(
    (error: unknown): string => {
      const key = resourceErrorKey(error);
      if (key === "partial") {
        const reason = error instanceof RepositoryError && (RESOURCE_REASONS as readonly string[]).includes(error.message) ? (error.message as ResourceErrorKey) : "changed";
        return t("partial", { reason: t(reason) });
      }
      return t(key);
    },
    [t],
  );
}

/** "12 Mehr 14:30" for a server instant in the planner zone. */
export function useWhen() {
  const { day } = useProjectFormat();
  return useCallback((instant: string) => `${day(dayOfInstant(instant))} ${instantToClockTime(instant)}`, [day]);
}

/** Basis points → percent (0 to 100). */
export const basisToPercent = (basis: number) => basis / 100;

/** Hours and minutes of a duration in milliseconds. */
export function durationParts(milliseconds: number) {
  const minutes = Math.round(milliseconds / 60_000);
  return { hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}
