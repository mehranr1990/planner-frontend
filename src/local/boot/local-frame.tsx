"use client";

// Minimal local shell frame. The real ShellFrame is not reused: its layout feeds it sample workspaces/profile
// fixtures, its profile menu signs out, and its schedule island branches on the live API: all fabricated or
// server-bound in a local-only tree. This one shows only what is true on this device.
import Link from "next/link";
import { DeviceNotices } from "../routes/screens/device-section";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { usePreferenceActions } from "@/features/preferences/use-preferences";
import {
  getStorageStatus,
  InstallGuidance,
  OfflineReadiness,
  ReloadRequiredNotice,
  UpdateBanner,
  useInstallPrompt,
  useOfflineReadiness,
  VersionBadge,
  type StorageStatus,
} from "./adapters";
import { bootMessages as m, bt, type BootLang } from "./messages";
import type { ThemeChoice } from "./prefs";
import { useLocalTheme } from "./theme";
import { LocalNotificationsBell } from "./local-notifications-bell";
import { LocalSearchPalette } from "./local-palette";
import { useBootLang } from "./use-lang";

// Every Personal screen that runs on local repositories (route table, implemented rows). Order follows the online rail.
const NAV = [
  { href: "/personal", label: m.navOverview, exact: true },
  { href: "/personal/my-day", label: m.navMyDay },
  { href: "/personal/tasks", label: m.navTasks },
  { href: "/personal/calendar", label: m.navCalendar },
  { href: "/personal/goals", label: m.navGoals },
  { href: "/personal/habits", label: m.navHabits },
  { href: "/personal/finance", label: m.navFinance },
  { href: "/personal/journal", label: m.navJournal },
  { href: "/personal/inbox", label: m.navInbox },
  { href: "/personal/brain-dump", label: m.navBrainDump },
  { href: "/personal/notes", label: m.navNotes },
  { href: "/personal/insights", label: m.navInsights },
  { href: "/personal/settings", label: m.navSettings },
] as const;

function StorageLine({ lang }: { lang: BootLang }) {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void getStorageStatus()
        .then((s) => alive && setStatus(s))
        .catch(() => undefined);
    read();
    window.addEventListener("focus", read);
    return () => {
      alive = false;
      window.removeEventListener("focus", read);
    };
  }, []);
  if (!status) return null;
  const warning = status.level === "critical" ? m.storageCritical : status.level === "warn" ? m.storageWarn : null;
  return (
    <p data-local-storage={status.level} role={warning ? "alert" : undefined} className="text-xs text-fg-secondary">
      {bt(m.storage, lang)}: {status.persisted === null ? "" : bt(status.persisted ? m.persisted : m.notPersisted, lang)}
      {warning ? ` · ${bt(warning, lang)}` : ""}
    </p>
  );
}

function InstallAndReadiness({ lang }: { lang: BootLang }) {
  const install = useInstallPrompt();
  const readiness = useOfflineReadiness();
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <OfflineReadiness
        lang={lang}
        state={readiness.state}
        cachedAssets={readiness.cachedAssets}
        expectedAssets={readiness.expectedAssets}
        supported={readiness.supported}
      />
      <InstallGuidance
        lang={lang}
        guidance={install.guidance}
        canPrompt={install.canPrompt}
        busy={busy}
        onInstall={() => {
          setBusy(true);
          void install.promptInstall().finally(() => setBusy(false));
        }}
      />
    </div>
  );
}

export function LocalFrame({ children }: { children: ReactNode }) {
  const lang = useBootLang();
  const pathname = usePathname();
  const { setLocale } = usePreferenceActions();
  const { theme, setTheme } = useLocalTheme();
  return (
    <div data-local-frame className="flex min-h-dvh flex-col bg-canvas text-fg">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-2">
        <strong>{bt(m.appName, lang)}</strong>
        <nav aria-label={bt(m.navLabel, lang)} className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              prefetch={false}
              aria-current={
                pathname === item.href || (!("exact" in item) && pathname.startsWith(`${item.href}/`)) ? "page" : undefined
              }
              className="text-sm underline-offset-4 hover:underline aria-[current=page]:font-semibold aria-[current=page]:underline"
            >
              {bt(item.label, lang)}
            </Link>
          ))}
        </nav>
        <span className="flex-1" />
        <LocalSearchPalette />
        <LocalNotificationsBell />
        <VersionBadge locale={lang} />
        <label className="flex items-center gap-1 text-sm">
          {bt(m.language, lang)}
          <select
            data-local-ignore
            value={lang}
            onChange={(e) => setLocale(e.target.value === "en" ? "en" : "fa")}
            className="rounded border border-outline bg-surface px-1"
          >
            <option value="fa">فارسی</option>
            <option value="en">English</option>
          </select>
        </label>
        <label className="flex items-center gap-1 text-sm">
          {bt(m.theme, lang)}
          <select
            data-local-ignore
            value={theme}
            onChange={(e) => setTheme(e.target.value as ThemeChoice)}
            className="rounded border border-outline bg-surface px-1"
          >
            <option value="system">{bt(m.themeSystem, lang)}</option>
            <option value="light">{bt(m.themeLight, lang)}</option>
            <option value="dark">{bt(m.themeDark, lang)}</option>
          </select>
        </label>
      </header>
      <div className="flex flex-col gap-2 px-4 pt-2 empty:hidden">
        <ReloadRequiredNotice locale={lang} />
        <UpdateBanner locale={lang} />
      </div>
      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1200px] flex-1 p-3 outline-none">
        <DeviceNotices />
        {children}
      </main>
      <footer className="flex flex-col gap-3 border-t border-line bg-surface px-4 py-3 text-sm">
        <InstallAndReadiness lang={lang} />
        <StorageLine lang={lang} />
      </footer>
    </div>
  );
}
