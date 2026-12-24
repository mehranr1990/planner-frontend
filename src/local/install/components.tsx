"use client";

import { installMessages, isRtl, type InstallLang } from "./messages";
import type { InstallGuidance as Guidance } from "./guidance";
import type { OfflineState } from "./readiness";

// Presentational only: state comes from useInstallPrompt() / useOfflineReadiness().
// Logical (RTL-safe) spacing only; the caller picks `lang` and the surrounding card.

export function InstallGuidance({
  lang,
  guidance,
  canPrompt,
  onInstall,
  busy = false,
}: {
  lang: InstallLang;
  guidance: Guidance;
  canPrompt: boolean;
  onInstall?: () => void;
  busy?: boolean;
}) {
  const m = installMessages[lang];
  return (
    <section dir={isRtl(lang) ? "rtl" : "ltr"} lang={lang} aria-labelledby="local-install-title" className="text-start">
      <h2 id="local-install-title" className="font-semibold">
        {guidance.installed ? m.installedTitle : m.installTitle}
      </h2>
      {guidance.installed ? (
        <p>{m.installedBody}</p>
      ) : (
        <>
          {guidance.method === "prompt" && canPrompt && onInstall ? (
            <button type="button" onClick={onInstall} disabled={busy} className="rounded-md border px-3 py-2">
              {busy ? m.installPrompting : m.installButton}
            </button>
          ) : null}
          {guidance.steps.length ? (
            <ol className="ms-5 list-decimal">
              {guidance.steps.map((k) => (
                <li key={k}>{m.steps[k]}</li>
              ))}
            </ol>
          ) : null}
          {guidance.method === "none" && guidance.steps.length === 0 ? <p>{m.noInstallNote}</p> : null}
          {guidance.pushNeedsHomeScreen ? <p className="text-sm">{m.iosPushNote}</p> : null}
        </>
      )}
    </section>
  );
}

export function OfflineReadiness({
  lang,
  state,
  cachedAssets,
  expectedAssets,
  supported = true,
}: {
  lang: InstallLang;
  state: OfflineState;
  cachedAssets: number;
  expectedAssets: number;
  supported?: boolean;
}) {
  const m = installMessages[lang];
  return (
    <section dir={isRtl(lang) ? "rtl" : "ltr"} lang={lang} aria-labelledby="local-offline-title" className="text-start">
      <h2 id="local-offline-title" className="font-semibold">
        {m.offlineTitle}
      </h2>
      {supported ? (
        <>
          <p role="status">{m.offlineState[state]}</p>
          {state === "preparing" && expectedAssets > 0 ? <p className="text-sm">{m.offlineProgress(Math.min(cachedAssets, expectedAssets), expectedAssets)}</p> : null}
        </>
      ) : (
        <p>{m.offlineUnsupported}</p>
      )}
    </section>
  );
}
