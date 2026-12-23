"use client";

import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { SocialError } from "@/data/social-repositories";
import { useSocialErrorText } from "../use-social";

/** Error copy for activity flows: the server's stable reason code picks a specific message, else the shared Social text. */
export function useFlowErrorText() {
  const t = useTranslations("SocialActivityFlow.errors");
  const fallback = useSocialErrorText();
  return useCallback(
    (error: unknown) => {
      if (error instanceof SocialError) {
        if (error.reason && t.has(error.reason as never)) return t(error.reason as never);
        if (error.code === "conflict") return t("conflict");
      }
      return fallback(error);
    },
    [t, fallback],
  );
}
