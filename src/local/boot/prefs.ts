// Device preferences for the local tree: localStorage first; the online cookies are a read-only fallback
// (a person who used the online app before sees the same language and settings). Never written here.
import { parsePlannerSettings, DEFAULT_PLANNER_SETTINGS, type PlannerSettings } from "@/features/planner-settings/planner-settings";
import { parsePlannerSettingsCookie, PLANNER_SETTINGS_COOKIE } from "@/features/planner-settings/planner-settings-cookie";
import { parsePreferencesCookie, PREFERENCES_COOKIE } from "@/features/preferences/preferences-cookie";
import { defaultPreferences, parsePreferences, type Preferences } from "@/features/preferences/preferences-store";

export const PREFS_KEY = "planexa.local.prefs";
export const PLANNER_KEY = "planexa.local.planner";
export const THEME_KEY = "planexa.local.theme";

export type ThemeChoice = "light" | "dark" | "system";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function cookieValue(cookie: string, name: string): string | undefined {
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function readJson(storage: StorageLike | null, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

export function readPreferences(storage: StorageLike | null, cookie = ""): Preferences {
  const stored = readJson(storage, PREFS_KEY);
  if (stored !== undefined) return parsePreferences(stored);
  const raw = cookieValue(cookie, PREFERENCES_COOKIE);
  return raw ? parsePreferencesCookie(raw) : defaultPreferences;
}

export function readPlannerSettings(storage: StorageLike | null, cookie = ""): PlannerSettings {
  const stored = readJson(storage, PLANNER_KEY);
  if (stored !== undefined) return parsePlannerSettings(stored);
  const raw = cookieValue(cookie, PLANNER_SETTINGS_COOKIE);
  return raw ? parsePlannerSettingsCookie(raw) : DEFAULT_PLANNER_SETTINGS;
}

export function readTheme(storage: StorageLike | null): ThemeChoice {
  try {
    const value = storage?.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function writeJson(storage: StorageLike | null, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // private mode / quota: the setting simply does not persist
  }
}

export function safeLocalStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
