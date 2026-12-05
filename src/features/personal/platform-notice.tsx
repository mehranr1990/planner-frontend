"use client";

import { useQuery } from "@tanstack/react-query";
import { getApiClient, isLiveApi } from "@/api/runtime";
import { createApiPersonalGapServices } from "@/data/api/api-personal-gap-services";
import { AuthNotice } from "@/features/auth/auth-ui";
import { usePreferences } from "@/features/preferences/use-preferences";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/** Public server-authored status. Never interpreted as membership, entitlement or permission. */
export function PersonalPlatformNotice({ signedOut = false }: { signedOut?: boolean }) {
  const { locale } = usePreferences();
  const t = useTranslations("Personal.runtime");
  const status = useQuery({ queryKey: ["platform-maintenance"], queryFn: ({ signal }) => createApiPersonalGapServices(getApiClient()).platform.getMaintenance({ signal }), enabled: isLiveApi(), retry: false, refetchInterval: 60_000, meta: { authFlow: true } });
  const personalModules = new Set(["tasks", "planning", "calendar", "habits", "goals", "focus", "notes", "journal", "finance", "capture", "notifications", "insights", "files", "account", "spaces"]);
  if (status.error || status.data?.available === false) return <AuthNotice tone="info">{t("maintenanceUnknown")} <Button variant="ghost" onClick={() => void status.refetch()}>{t("retry")}</Button></AuthNotice>;
  return <>{status.data?.items.filter(item => signedOut ? item.bindings.some(binding => binding.module === "account" || personalModules.has(binding.module)) : item.bindings.some(binding => personalModules.has(binding.module))).map((item, index) => {
    const text = item.messages[locale] ?? item.messages[item.defaultLocale] ?? item.messages.en;
    return text ? <AuthNotice key={item.versionId ?? index} tone="info">{text}</AuthNotice> : null;
  })}</>;
}

/** Only explicit catalog mappings are exposed; settings never grant access. */
export function usePublicUploadLimit() {
  const q = useQuery({ queryKey: ["public-platform-configuration"], queryFn: ({ signal }) => createApiPersonalGapServices(getApiClient()).platform.getConfiguration({ signal }), enabled: isLiveApi(), retry: false, staleTime: 60_000, meta: { authFlow: true } });
  const entry = q.data?.items.find(i => i.key === "uploads.maxBytes");
  return { ...q, maxBytes: typeof entry?.value === "number" && Number.isSafeInteger(entry.value) && entry.value > 0 ? entry.value : null, live: isLiveApi() };
}
