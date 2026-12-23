"use client";

import { useTranslations } from "next-intl";
import { Sh4aError } from "@/data/shared/sh4a";

/*
 * Honest wording of a refused / failed SH-4a command: the status (and the stable reason code when the
 * server sends one) picks the copy; the server's own message is never shown.
 */
export function useSh4aErrorText() {
  const t = useTranslations("SharedSh4a.errors");
  return (error: unknown): string => {
    if (!(error instanceof Sh4aError)) return t("generic");
    if (error.notEnabled) return t("notEnabled");
    const { status, reason } = error;
    if (reason === "INVITATION_ALREADY_PENDING") return t("alreadyPending");
    if (reason === "ALREADY_PARTICIPATING") return t("alreadyParticipating");
    if (reason === "MEETING_CANCELED") return t("canceled");
    if (reason === "MEETING_HAS_NO_SOURCE") return t("noSource");
    if (reason === "END_BEFORE_START") return t("endBeforeStart");
    if (reason === "ALL_DAY_RESCHEDULE_UNSUPPORTED") return t("allDay");
    if (reason === "UNSCANNED_FILES_BLOCKED") return t("scanBlocked");
    if (reason === "UNSUPPORTED_TYPE") return t("unsupportedType");
    if (reason === "FILE_SIZE") return t("fileSize");
    if (status === 400 || status === 422) return t("invalid");
    if (status === 403) return t("forbidden");
    if (status === 404) return t("notFound");
    if (status === 409) return t("conflict");
    if (status === 413) return t("tooLarge");
    if (status === 429) return error.retryAfter ? t("rateLimitedAfter", { seconds: error.retryAfter }) : t("rateLimited");
    if (status >= 500) return t("unavailable");
    return t("generic");
  };
}
