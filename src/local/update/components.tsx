// Presentational pieces; all state comes from the hooks. No network, no navigator.onLine.
import { Button } from "@/components/ui/button";
import { useAppVersion } from "./app-version";
import { useUpdateEnv } from "./env";
import { t, updateMessages as m, type UpdateLocale } from "./messages";
import { useMultiTab } from "./multi-tab";
import { useUpdateFlow, type NeedsSaveItem } from "./update-flow";

const box = "flex flex-wrap items-center gap-3 rounded-lg border border-outline bg-raised p-3 text-sm text-fg";

function itemLabel(i: NeedsSaveItem, locale: UpdateLocale): string {
  return `${i.id}: ${i.reason === "timer" ? t(m.timerActive, locale) : t(m.saveFailed, locale)}`;
}

export function UpdateBanner({ locale, reload }: { locale: UpdateLocale; reload?: () => void }) {
  const { state, update, later } = useUpdateFlow({ reload });
  const { reloadRequired } = useMultiTab();
  const dir = locale === "fa" ? "rtl" : "ltr";

  if (state.status === "applied-reload-required") {
    if (reloadRequired) return null; // ReloadRequiredNotice already says it
    return <ReloadRow locale={locale} text={t(m.appliedReload, locale)} dir={dir} />;
  }
  if (state.status === "available" || state.status === "applying") {
    const busy = state.status === "applying";
    return (
      <div role="status" dir={dir} className={box}>
        <span className="flex-1">
          {t(m.available, locale)}
          {state.version ? ` (${state.version})` : ""}
        </span>
        <Button size="sm" onClick={() => void update()} disabled={busy}>
          {busy ? t(m.applying, locale) : t(m.updateNow, locale)}
        </Button>
        <Button size="sm" variant="ghost" onClick={later} disabled={busy}>
          {t(m.later, locale)}
        </Button>
      </div>
    );
  }
  if (state.status === "needs-save") {
    return (
      <div role="alert" dir={dir} className={box}>
        <div className="flex-1">
          <strong>{t(m.needsSaveTitle, locale)}</strong>
          <p>{t(m.needsSaveBody, locale)}</p>
          <ul>
            {state.items.map((i) => (
              <li key={i.id}>{itemLabel(i, locale)}</li>
            ))}
          </ul>
        </div>
        <Button size="sm" onClick={() => void update()}>
          {t(m.retry, locale)}
        </Button>
        <Button size="sm" variant="ghost" onClick={later}>
          {t(m.later, locale)}
        </Button>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div role="alert" dir={dir} className={box}>
        <div className="flex-1">
          <strong>{t(m.errorTitle, locale)}</strong>
          <p>{state.message}</p>
        </div>
        <Button size="sm" onClick={() => void update()}>
          {t(m.retry, locale)}
        </Button>
      </div>
    );
  }
  return null; // idle and later render nothing
}

function ReloadRow({ locale, text, dir, title }: { locale: UpdateLocale; text: string; dir: string; title?: string }) {
  const env = useUpdateEnv();
  return (
    <div role="alert" dir={dir} className={box}>
      <div className="flex-1">
        {title ? <strong>{title}</strong> : null}
        <p>{text}</p>
      </div>
      {/* The user's own click: the only reload this notice can cause. */}
      <Button size="sm" onClick={() => env.reload()}>
        {t(m.reload, locale)}
      </Button>
    </div>
  );
}

export function ReloadRequiredNotice({ locale }: { locale: UpdateLocale }) {
  const { reloadRequired } = useMultiTab();
  if (!reloadRequired) return null;
  return (
    <ReloadRow
      locale={locale}
      dir={locale === "fa" ? "rtl" : "ltr"}
      title={t(m.reloadRequiredTitle, locale)}
      text={t(m.reason[reloadRequired.reason], locale)}
    />
  );
}

export function VersionBadge({ locale }: { locale?: UpdateLocale }) {
  const { label } = useAppVersion();
  return (
    <span dir="ltr" className="text-xs text-fg-secondary" title={locale ? t(m.versionLabel, locale) : undefined}>
      {label}
    </span>
  );
}
