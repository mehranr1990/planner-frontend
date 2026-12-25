"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getStorageStatus as realGetStorageStatus, requestPersistence as realRequestPersistence } from "../db/storage";
import type { StorageStatus } from "../db/types";
import { persistOutcome, persistSupported, storagePercent, type PersistOutcome } from "./logic";
import { cardClass, mutedClass, StorageErrorNotice, useFormatBytes } from "./ui";

export interface StoragePanelDeps {
  getStorageStatus: () => Promise<StorageStatus>;
  requestPersistence: () => Promise<boolean>;
  persistSupported: () => boolean;
}

const defaultDeps: StoragePanelDeps = {
  getStorageStatus: realGetStorageStatus,
  requestPersistence: realRequestPersistence,
  persistSupported,
};

/**
 * Usage, quota and persistence. Purely informational: it never blocks the app. `saveError` is the last failed save
 * (a LocalStorageError) with `saveErrorWhat` naming what could not be stored; the host owns that state.
 */
export function StoragePanel({
  deps = defaultDeps,
  saveError,
  saveErrorWhat,
}: {
  deps?: StoragePanelDeps;
  saveError?: unknown;
  saveErrorWhat?: string;
}) {
  const t = useTranslations("LocalDevice.storage");
  const format = useFormatter();
  const bytes = useFormatBytes();
  // Held in a ref so an inline `deps` object never re-triggers the load.
  const depsRef = useRef(deps);
  useEffect(() => {
    depsRef.current = deps;
  });
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<PersistOutcome | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await depsRef.current.getStorageStatus());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const persist = async () => {
    setBusy(true);
    let granted = false;
    try {
      granted = await depsRef.current.requestPersistence();
    } catch {
      granted = false;
    }
    setOutcome(persistOutcome(granted, depsRef.current.persistSupported()));
    setBusy(false);
    void refresh();
  };

  const percent = status ? storagePercent(status) : null;
  const persisted = status?.persisted ?? null;

  return (
    <section aria-labelledby="local-device-storage-title" className={cardClass}>
      <h2 id="local-device-storage-title" className="font-semibold">
        {t("title")}
      </h2>

      {saveError ? <StorageErrorNotice error={saveError} what={saveErrorWhat ?? ""} /> : null}

      {failed ? <p role="status">{t("statusFailed")}</p> : null}
      {status ? (
        <>
          <p>
            {status.usage !== null && status.quota !== null && percent !== null
              ? t("usage", { used: bytes(status.usage), quota: bytes(status.quota), percent: format.number(percent / 100, { style: "percent" }) })
              : t("usageUnknown")}
          </p>
          {percent !== null ? (
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("title")} className="h-2 overflow-hidden rounded-pill bg-subtle">
              <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
            </div>
          ) : null}
          {status.level === "warn" ? <p role="status">{t("levelWarn")}</p> : null}
          {status.level === "critical" ? <p role="alert">{t("levelCritical")}</p> : null}
          <p>{persisted === true ? t("persistedYes") : persisted === false ? t("persistedNo") : t("persistedUnknown")}</p>
        </>
      ) : null}
      <p className={mutedClass}>{t("notGuaranteed")}</p>

      {persisted !== true ? (
        <div>
          <Button size="sm" variant="outline" onClick={() => void persist()} disabled={busy}>
            {busy ? t("persistBusy") : t("persistButton")}
          </Button>
        </div>
      ) : null}
      {outcome ? <p role="status">{outcome === "granted" ? t("persistGranted") : outcome === "refused" ? t("persistRefused") : t("persistUnsupported")}</p> : null}
    </section>
  );
}
