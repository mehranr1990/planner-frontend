"use client";

import { useTranslations } from "next-intl";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { privacyErrorKey } from "./privacy-errors";

/** The refusal text for a confirm dialog (said inside the dialog, never as a toast behind the modal). */
export function usePrivacyErrorText() {
  const t = useTranslations("CompanyStaffPrivacy.errors");
  return (error: unknown) => (error ? t(privacyErrorKey(error)) : undefined);
}

/** The refusal of a failed call, always said as a refusal. */
export function PrivacyErrorNote({ error }: { error: unknown }) {
  const t = useTranslations("CompanyStaffPrivacy");
  const te = useTranslations("CompanyStaffPrivacy.errors");
  if (!error) return null;
  return <InlineAlert tone="danger" title={t("failed")} description={te(privacyErrorKey(error))} />;
}

/** Saves real bytes through a temporary link. */
export function saveBlob(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
