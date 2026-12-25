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
          {state === "preparing" || state === "ready" || state === "update-waiting" ? <ReadinessBar state={state} cached={cachedAssets} expected={expectedAssets} label={m.offlineTitle} /> : null}
          {state === "preparing" && expectedAssets > 0 ? <p className="text-sm">{m.offlineProgress(Math.min(cachedAssets, expectedAssets), expectedAssets)}</p> : null}
        </>
      ) : (
        <p>{m.offlineUnsupported}</p>
      )}
    </section>
  );
}

/** Fills while the app files are being saved for offline use; full once ready; pulses until the total is known. */
function ReadinessBar({ state, cached, expected, label }: { state: OfflineState; cached: number; expected: number; label: string }) {
  const known = expected > 0;
  const percent = state !== "preparing" ? 100 : known ? Math.min(100, Math.floor((Math.min(cached, expected) / expected) * 100)) : null;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(percent !== null ? { "aria-valuenow": percent } : {})}
      className="my-2 h-2 overflow-hidden rounded-pill bg-subtle"
    >
      <div className={percent === null ? "h-full animate-pulse bg-primary" : "h-full bg-primary transition-[width] duration-300"} style={{ width: percent === null ? "40%" : `${percent}%` }} />
    </div>
  );
}
