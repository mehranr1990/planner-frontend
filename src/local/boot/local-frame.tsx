"use client";

// Minimal local shell frame. The real ShellFrame is not reused: its layout feeds it sample workspaces/profile
// fixtures, its profile menu signs out, and its schedule island branches on the live API: all fabricated or
// server-bound in a local-only tree. This one shows only what is true on this device.
import { DeviceNotices } from "../routes/screens/device-section";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { FloatingRail } from "@/components/navigation/floating-rail";
import { Button } from "@/components/ui/button";
import { startLocalSignIn } from "../account";
import { DEVICE_FLAG_KEYS, useDeviceFlag } from "../device";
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
import { useLocalProfile } from "./adapters";
import { bootMessages as m, bt, type BootLang } from "./messages";
import { LocalNotificationsBell } from "./local-notifications-bell";
import { LocalSearchPalette } from "./local-palette";
import { useBootLang } from "./use-lang";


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

/** First run without an account: the sign-in choice comes first, and it can be skipped (remembered on this profile). */
function LoginGate({ lang, onSkip }: { lang: BootLang; onSkip: () => void }) {
  const [offline, setOffline] = useState(false);
  return (
    <main
      id="main-content"
      data-local-login-gate
      className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-5 p-6 text-center outline-none"
    >
      <h1 className="text-2xl font-bold">{bt(m.loginTitle, lang)}</h1>
      <p className="text-fg-secondary">{bt(m.loginBody, lang)}</p>
      {offline ? (
        <p role="alert" className="text-sm text-danger-text">
          {bt(m.loginOffline, lang)}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        <Button
          data-local-ignore
          onClick={() => {
            if (!navigator.onLine) return setOffline(true);
            void startLocalSignIn();
          }}
        >
          {bt(m.loginSignIn, lang)}
        </Button>
        <Button data-local-ignore variant="ghost" onClick={onSkip}>
          {bt(m.loginSkip, lang)}
        </Button>
      </div>
    </main>
  );
}

export function LocalFrame({ children }: { children: ReactNode }) {
  const lang = useBootLang();
  const { db, mode } = useLocalProfile();
  const skipped = useDeviceFlag(db, DEVICE_FLAG_KEYS.loginGateSkipped);
  if (mode === "no-account" && !skipped.loading && !skipped.isSet) {
    return (
      <div data-local-frame className="min-h-dvh bg-canvas text-fg">
        <LoginGate lang={lang} onSkip={skipped.set} />
      </div>
    );
  }
  return (
    <div data-local-frame className="flex min-h-dvh flex-col bg-canvas text-fg">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-2">
        <span className="flex-1" />
        <LocalSearchPalette />
        <LocalNotificationsBell />
        <VersionBadge locale={lang} />
      </header>
      <div className="flex flex-col gap-2 px-4 pt-2 empty:hidden">
        <ReloadRequiredNotice locale={lang} />
        <UpdateBanner locale={lang} />
      </div>
      <div className="flex flex-1 items-stretch gap-3 px-3">
        <div className="shrink-0 self-stretch">
          <div className="sticky top-4 flex h-[calc(100dvh-2rem)] items-center">
            <Suspense fallback={null}>
              <FloatingRail context="personal" />
            </Suspense>
          </div>
        </div>
        <main id="main-content" tabIndex={-1} className="mx-auto min-w-0 w-full max-w-[1200px] flex-1 py-3 outline-none">
          <DeviceNotices />
          {children}
        </main>
      </div>
      <footer className="flex flex-col gap-3 border-t border-line bg-surface px-4 py-3 text-sm">
        <InstallAndReadiness lang={lang} />
        <StorageLine lang={lang} />
      </footer>
    </div>
  );
}
