"use client";

// LocaleRoot equivalent: the real preferences store + next-intl with an explicit locale and the local namespace
// subset + Radix direction. Preferences come from localStorage (see prefs.ts), never from a request.
import { NextIntlClientProvider } from "next-intl";
import { Direction } from "radix-ui";
import { useEffect, useState, type ReactNode } from "react";
import { PlannerSettingsProvider, usePlannerSettings } from "@/features/planner-settings/use-planner-settings";
import { PreferencesProvider, usePreferences } from "@/features/preferences/use-preferences";
import { APP_TIME_ZONE } from "@/lib/dates/zone";
import { localMessages } from "./local-messages";
import { PLANNER_KEY, PREFS_KEY, readPlannerSettings, readPreferences, safeLocalStorage, writeJson } from "./prefs";

function LocaleBridge({ children }: { children: ReactNode }) {
  const preferences = usePreferences();
  const settings = usePlannerSettings();

  useEffect(() => {
    const root = document.documentElement;
    root.lang = preferences.locale;
    root.dir = preferences.direction;
  }, [preferences.locale, preferences.direction]);

  // The providers' own writes go to the mp-* cookies; the local tree's source of truth is localStorage.
  useEffect(() => writeJson(safeLocalStorage(), PREFS_KEY, preferences), [preferences]);
  useEffect(() => writeJson(safeLocalStorage(), PLANNER_KEY, settings), [settings]);

  return (
    <NextIntlClientProvider locale={preferences.locale} messages={localMessages[preferences.locale]} timeZone={APP_TIME_ZONE}>
      <Direction.Provider dir={preferences.direction}>{children}</Direction.Provider>
    </NextIntlClientProvider>
  );
}

export function LocalLocaleRoot({ children }: { children: ReactNode }) {
  const [initial] = useState(() => {
    const storage = safeLocalStorage();
    const cookie = typeof document === "undefined" ? "" : document.cookie;
    return { preferences: readPreferences(storage, cookie), planner: readPlannerSettings(storage, cookie) };
  });
  return (
    <PreferencesProvider initial={initial.preferences}>
      <PlannerSettingsProvider initial={initial.planner}>
        <LocaleBridge>{children}</LocaleBridge>
      </PlannerSettingsProvider>
    </PreferencesProvider>
  );
}
