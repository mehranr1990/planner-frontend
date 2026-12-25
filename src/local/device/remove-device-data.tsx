"use client";

// "Remove this device's data" (OD-03). An explicit, separate action. Nothing in this module is wired to logout,
// 401 or token expiry, and nothing here may be: `onRemoved` is only ever called after the typed confirmation.
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { countPending as realCountPending } from "../db/atomic";
import { removeProfileData as realRemoveProfileData } from "../db/registry";
import type { LocalDb, ProfileId } from "../db/types";
import type { BackupApi } from "./backup-api";
import { cardClass, downloadBlob, FailureNotice, mutedClass, TypedConfirm } from "./ui";

export interface RemoveDeps {
  countPending: (db: LocalDb) => Promise<number>;
  removeProfileData: (id: ProfileId) => Promise<void>;
}
const defaultDeps: RemoveDeps = { countPending: realCountPending, removeProfileData: realRemoveProfileData };

type Step = "closed" | "confirming" | "removing" | "done" | "failed";

export function RemoveDeviceData({
  db,
  profileId,
  backupApi,
  onRemoved,
  deps = defaultDeps,
}: {
  db: LocalDb | null | undefined;
  profileId: ProfileId;
  /** Optional: when given, "Back up first" is offered. */
  backupApi?: BackupApi;
  /** Called once after the data is gone (the host reloads / returns to a fresh profile). */
  onRemoved?: () => void;
  deps?: RemoveDeps;
}) {
  const t = useTranslations("LocalDevice.remove");
  const [step, setStep] = useState<Step>("closed");
  const [pending, setPending] = useState<number | null | "unknown">(null);
  const [understood, setUnderstood] = useState(false);
  const [backup, setBackup] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const [error, setError] = useState<unknown>(undefined);
  const depsRef = useRef(deps);
  useEffect(() => {
    depsRef.current = deps;
  });

  // The count is read when the person opens the flow (fresh number), never cached from earlier.
  useEffect(() => {
    if (step !== "confirming" || !db) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset/sync on dependency change, no cascade (guarded)
    setPending(null);
    depsRef.current
      .countPending(db)
      .then((n) => alive && setPending(n))
      .catch(() => alive && setPending("unknown"));
    return () => {
      alive = false;
    };
  }, [step, db]);

  const doBackup = async () => {
    if (!backupApi) return;
    setBackup("busy");
    try {
      const r = await backupApi.createBackup();
      downloadBlob(r.blob, r.filename);
      setBackup("done");
    } catch {
      setBackup("failed");
    }
  };

  const remove = async () => {
    setStep("removing");
    try {
      await depsRef.current.removeProfileData(profileId);
      setStep("done");
      onRemoved?.();
    } catch (e) {
      setError(e);
      setStep("failed");
    }
  };

  const unsynced = pending === null || pending === "unknown" ? null : pending;

  return (
    <section aria-labelledby="local-device-remove-title" className={cardClass}>
      <h2 id="local-device-remove-title" className="font-semibold">
        {t("title")}
      </h2>
      <p>{t("intro")}</p>
      <p className={mutedClass}>{t("notLogout")}</p>

      {step === "closed" || step === "failed" ? (
        <div>
          <Button size="sm" variant="outline" onClick={() => setStep("confirming")}>
            {t("open")}
          </Button>
        </div>
      ) : null}
      {step === "failed" ? <FailureNotice message={t("failed")} error={error} /> : null}

      {step === "confirming" || step === "removing" ? (
        <div className="flex flex-col gap-3">
          {pending === "unknown" ? <p role="alert">{t("unsyncedUnknown")}</p> : null}
          {unsynced !== null ? (
            unsynced > 0 ? (
              <div role="alert" className="rounded-md border border-outline bg-danger-soft p-3 text-danger-text">
                <p className="font-semibold">{t("unsynced", { count: unsynced })}</p>
                <p>{t("loseWarning")}</p>
              </div>
            ) : (
              <p role="status">{t("unsyncedNone")}</p>
            )
          ) : null}

          {backupApi ? (
            <div className="flex flex-col gap-1">
              <div>
                <Button size="sm" variant="outline" onClick={() => void doBackup()} disabled={backup === "busy" || step === "removing"}>
                  {backup === "busy" ? t("backupBusy") : t("backupFirst")}
                </Button>
              </div>
              {backup === "done" ? <p role="status">{t("backupDone")}</p> : null}
              {backup === "failed" ? <FailureNotice message={t("backupFailed")} /> : null}
            </div>
          ) : null}

          <TypedConfirm
            phrase={t("confirmPhrase")}
            prompt={t("confirmPrompt", { phrase: t("confirmPhrase") })}
            label={t("confirmLabel")}
            actionLabel={t("button")}
            busyLabel={t("busy")}
            busy={step === "removing"}
            extraGate={understood}
            onConfirm={() => void remove()}
            onCancel={() => {
              setStep("closed");
              setUnderstood(false);
            }}
            cancelLabel={t("cancel")}
          >
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1" disabled={step === "removing"} />
              <span>{t("understand")}</span>
            </label>
          </TypedConfirm>
        </div>
      ) : null}

      {step === "done" ? <p role="status">{t("done")}</p> : null}
    </section>
  );
}
