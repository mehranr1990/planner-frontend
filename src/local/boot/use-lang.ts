"use client";

import { usePreferences } from "@/features/preferences/use-preferences";
import type { BootLang } from "./messages";

export function useBootLang(): BootLang {
  return usePreferences().locale === "en" ? "en" : "fa";
}
