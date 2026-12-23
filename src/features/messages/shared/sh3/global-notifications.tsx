"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useGlobalNotifySettings, useSetGlobalNotify, useSh3Available } from "@/data/shared/sh3-queries";
import { sh3ErrorKey } from "./sh3-errors";

/*
 * SH-3 · global messaging notification settings (`/messaging-notifications/settings`), shown in message
 * settings. The contract has exactly one thing to set: my consent to messaging web push (`enabled`), plus two
 * read-only facts: whether the server has push at all, and my account-wide browser-push switch. There is no
 * email, quiet-hours or privacy setting here (BL-14), and push is never presented as working: while the
 * server has it switched off the switch can only be turned OFF and the page says no push alert is sent.
 */
export function GlobalNotifications() {
  const t = useTranslations("SharedSh3");
  const available = useSh3Available();
  const settings = useGlobalNotifySettings();
  const save = useSetGlobalNotify();
  if (!available) return null;
  return (
    <section aria-labelledby="sh3-global" className="flex flex-col gap-3 rounded-[22px] bg-surface p-4 shadow-island">
      <h2 id="sh3-global" className="text-sm font-bold">
        {t("global.title")}
      </h2>
      <p className="text-xs text-fg-secondary">{t("global.intro")}</p>
      {settings.isPending ? (
        <p role="status" className="text-sm text-fg-secondary">
          {t("errors.loading")}
        </p>
      ) : settings.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm">
            {t("global.loadError")}
          </p>
          <Button size="sm" variant="secondary" onClick={() => void settings.refetch()}>
            {t("errors.retry")}
          </Button>
        </div>
      ) : (
        <>
          <Switch
            label={t("global.push")}
            description={`${t("global.pushDescription")} ${settings.data.enabled ? t("global.stateOn") : t("global.stateOff")}`}
            checked={settings.data.enabled}
            // The server refuses turning push on while it is unavailable: only "off" can be saved then.
            disabled={save.isPending || (!settings.data.serverAvailable && !settings.data.enabled)}
            onCheckedChange={(enabled) =>
              save.mutate(enabled, {
                onSuccess: (saved) => toast({ title: t("global.saved", { state: saved.enabled ? t("global.stateEnabledShort") : t("global.stateDisabledShort") }) }),
                onError: (error) => toast({ title: t(`errors.${sh3ErrorKey(error)}`), tone: "danger" }),
              })
            }
          />
          <p className="text-xs text-fg-secondary" role="status">
            {settings.data.serverAvailable ? t("global.serverAvailable") : t("global.serverUnavailable")}
          </p>
          <p className="text-xs text-fg-secondary">{t("global.browserPush", { state: settings.data.globalWebPush ? t("global.stateEnabledShort") : t("global.stateDisabledShort") })}</p>
        </>
      )}
    </section>
  );
}
