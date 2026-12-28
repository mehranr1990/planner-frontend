"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { LocalDb } from "../db/types";
import { DEVICE_FLAG_KEYS, useDeviceFlag } from "./device-flags";
import { cardClass, mutedClass } from "./ui";

/** Non-blocking first-use notice. Renders nothing until the stored dismissal is known, then until dismissed. */
export function FirstUseNotice({ db }: { db: LocalDb | null | undefined }) {
  const t = useTranslations("LocalDevice.notice");
  const flag = useDeviceFlag(db, DEVICE_FLAG_KEYS.firstUseNotice);
  if (!db || flag.loading || flag.isSet) return null;
  return (
    <section role="region" aria-labelledby="local-device-notice-title" className={cardClass}>
      <h2 id="local-device-notice-title" className="font-semibold">
        {t("title")}
      </h2>
      <ul className="ms-5 list-disc space-y-1">
        <li>{t("intro")}</li>
        <li>{t("deviceOnly")}</li>
        <li>{t("notEncrypted")}</li>
        <li>{t("mayBeCleared")}</li>
      </ul>
      <p className={mutedClass}>{t("backupHint")}</p>
      <div>
        <Button size="sm" onClick={flag.set} aria-label={t("dismissLabel")}>
          {t("dismiss")}
        </Button>
      </div>
    </section>
  );
}

/**
 * Optional account offer. Creating an account / signing in uploads nothing and Sync is NOT offered here (it is turned on
 * only in its own Settings section); `onOpenAccount` is the coordinator's link to the existing sign-in/sign-up routes.
 */
export function AccountSuggestion({
  db,
  onOpenAccount,
  hidden = false,
}: {
  db: LocalDb | null | undefined;
  onOpenAccount: () => void;
  /** E.g. already signed in: nothing to offer. */
  hidden?: boolean;
}) {
  const t = useTranslations("LocalDevice.account");
  const flag = useDeviceFlag(db, DEVICE_FLAG_KEYS.accountSuggestion);
  if (hidden || !db || flag.loading || flag.isSet) return null;
  return (
    <section role="region" aria-labelledby="local-device-account-title" className={cardClass}>
      <h2 id="local-device-account-title" className="font-semibold">
        {t("title")}
      </h2>
      <p>{t("body")}</p>
      <p>{t("noUpload")}</p>
      <p className={mutedClass}>{t("syncLater")}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onOpenAccount}>
          {t("open")}
        </Button>
        <Button size="sm" variant="ghost" onClick={flag.set} aria-label={t("dismissLabel")}>
          {t("dismiss")}
        </Button>
      </div>
    </section>
  );
}
