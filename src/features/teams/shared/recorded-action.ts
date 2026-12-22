"use client";

import { useTranslations } from "next-intl";

/*
 * The server records an action name for every change (for example "team.plan.capacity"). Known names read as a
 * sentence in the viewer's language; an unknown one is shown as the recorded name, never guessed at.
 */
export function useRecordedActionLabel() {
  // Action names are open-ended (the server may record more than the catalogue knows), so the key is looked up by name.
  const t = useTranslations("Team.recorded.action") as unknown as { (key: string): string; has(key: string): boolean };
  return (action: string): string => {
    const key = action.replace(/[.-]/g, "_");
    return t.has(key) ? t(key) : action;
  };
}

/** The changed field names are the server's own words; they are shown as recorded. */
export const changedFieldsText = (fields: readonly string[]): string => fields.join(", ");
