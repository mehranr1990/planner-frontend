"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ProfileMode } from "../db/types";
import type { OfflineState } from "../install/readiness";
import { cloudStatus, offlineCopy, offlineTone } from "./logic";
import { cardClass, mutedClass } from "./ui";

export type LocalSaveStatus =
  | { state: "opening" }
  | { state: "saved" }
  | { state: "error"; reason: string }
  | { state: "unavailable" };

export interface SyncStatusStripProps {
  mode: ProfileMode;
  localSave: LocalSaveStatus;
  /** From useOfflineReadiness() (src/local/install). */
  offline: { supported: boolean; state: OfflineState };
  /** True when the profile database is open (offline readiness needs the data too). */
  dataOpen: boolean;
  /** countPending(db); null while unknown. */
  unsyncedCount: number | null;
  /** What Sync reports while it is on; without it the row says it is off. */
  cloud?: { tone: "ok" | "wait" | "bad"; text: string; detail: string };
}

const dot = { ok: "bg-primary", wait: "bg-outline", bad: "bg-destructive" } as const;

/**
 * Three separate statuses on purpose: one green tick must never stand for "saved", "synced" and "works offline".
 * Each row prints its state as words (never colour alone).
 */
export function SyncStatusStrip({ mode, localSave, offline, dataOpen, unsyncedCount, cloud: live }: SyncStatusStripProps) {
  const t = useTranslations("LocalDevice.status");
  const format = useFormatter();
  const cloud = cloudStatus(mode);
  const offlineKey = offlineCopy({ supported: offline.supported, state: offline.state, dataOpen });
  const localTone = localSave.state === "saved" ? "ok" : localSave.state === "opening" ? "wait" : "bad";

  return (
    <section aria-labelledby="local-device-status-title" className={cardClass}>
      <h2 id="local-device-status-title" className="sr-only">
        {t("title")}
      </h2>
      <dl className="flex flex-col gap-3">
        <Row label={t("local.label")} tone={localTone}>
          {localSave.state === "error" ? t("local.error", { reason: localSave.reason }) : t(`local.${localSave.state}`)}
        </Row>
        <Row label={t("cloud.label")} tone={live?.tone ?? "wait"}>
          <span>{live ? live.text : t(cloud.state === "off" ? "cloud.off" : "cloud.notAvailable")}</span>
          <span className={`block ${mutedClass}`}>{live ? live.detail : t(`cloud.${cloud.copy}`)}</span>
        </Row>
        <Row label={t("offline.label")} tone={offlineTone(offlineKey)}>
          {t(`offline.${offlineKey}`)}
        </Row>
      </dl>
      {unsyncedCount !== null ? (
        <p>
          <span>{t("unsynced", { count: format.number(unsyncedCount) })}</span> <span className={mutedClass}>{t("unsyncedHint")}</span>
        </p>
      ) : null}
    </section>
  );
}

function Row({ label, tone, children }: { label: string; tone: "ok" | "wait" | "bad"; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span aria-hidden className={`mt-1.5 size-2.5 shrink-0 rounded-full ${dot[tone]}`} />
      <div>
        <dt className="font-semibold">{label}</dt>
        <dd>{children}</dd>
      </div>
    </div>
  );
}
