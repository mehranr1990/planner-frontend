"use client";

// Tiny theme layer: the inline boot script sets data-theme before paint; this keeps it right afterwards.
// (next-themes injects a <script> when client-rendered, which React 19 reports; the local tree needs none.)
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { readTheme, safeLocalStorage, THEME_KEY, type ThemeChoice } from "./prefs";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const systemDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

export function applyTheme(choice: ThemeChoice) {
  const dark = choice === "dark" || (choice === "system" && systemDark());
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
}

export function useLocalTheme(): { theme: ThemeChoice; setTheme: (choice: ThemeChoice) => void } {
  const theme = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => readTheme(safeLocalStorage()),
    () => "system" as const,
  );
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system" || typeof matchMedia !== "function") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);
  const setTheme = useCallback((choice: ThemeChoice) => {
    try {
      safeLocalStorage()?.setItem(THEME_KEY, choice);
    } catch {
      // not persisted
    }
    emit();
  }, []);
  return { theme, setTheme };
}
