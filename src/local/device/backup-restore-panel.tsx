"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  LARGE_BACKUP_BYTES,
  type BackupApi,
  type BackupCreated,
  type BackupEstimateView,
  type InspectionView,
  type PlanView,
  type RestoreMode,
  type RestoreProgress,
  type RestoreResultView,
} from "./backup-api";
import { cardClass, downloadBlob, FailureNotice, mutedClass, TypedConfirm, useFormatBytes } from "./ui";

type Ok = Extract<InspectionView, { ok: true }>;

type Create =
  | { s: "idle" }
  | { s: "busy" }
  | { s: "done"; result: BackupCreated }
  | { s: "error"; error: unknown };

type Restore =
  | { s: "idle" }
  | { s: "inspecting" }
  | { s: "bad"; inspection: Extract<InspectionView, { ok: false }> }
  | { s: "error"; error: unknown }
  | { s: "chosen"; inspection: Ok; mode?: RestoreMode; planning?: boolean; plan?: PlanView; planError?: unknown }
  | { s: "restoring"; progress: RestoreProgress }
  | { s: "finished"; result: RestoreResultView };

/** Backup creation + download, restore wizard (validate -> mode -> dry run -> confirm -> progress -> result) and the interrupted-restore banner. */
export function BackupRestorePanel({ api }: { api: BackupApi }) {
  const t = useTranslations("LocalDevice.backup");
  const format = useFormatter();
  const bytes = useFormatBytes();
  const [create, setCreate] = useState<Create>({ s: "idle" });
  const [restore, setRestore] = useState<Restore>({ s: "idle" });
  const [estimate, setEstimate] = useState<{ s: "loading" } | { s: "ready"; view: BackupEstimateView } | { s: "none" } | { s: "error" }>({ s: "loading" });
  const [interrupted, setInterrupted] = useState(false);
  const [recovery, setRecovery] = useState<"idle" | "busy" | "ok" | "failed">("idle");
  const fileInput = useRef<HTMLInputElement>(null);

  // A restore that stopped halfway (tab closed, crash) must be settled before anything else is restored.
  useEffect(() => {
    let alive = true;
    api
      .getRestoreState()
      .then((st) => alive && setInterrupted(st.interrupted))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api]);

  // What the backup will contain / leave out, and whether it is too big, BEFORE anything is built.
  useEffect(() => {
    let alive = true;
    if (!api.estimate) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the preview state when the api changes
      setEstimate({ s: "none" });
      return;
    }
    setEstimate({ s: "loading" });
    api
      .estimate({ includeSyncedFiles: true })
      .then((view) => alive && setEstimate({ s: "ready", view }))
      .catch(() => alive && setEstimate({ s: "error" }));
    return () => {
      alive = false;
    };
  }, [api, create.s === "done"]);

  const busyRestore = restore.s === "restoring" || restore.s === "inspecting" || recovery === "busy";

  const makeBackup = async () => {
    setCreate({ s: "busy" });
    try {
      setCreate({ s: "done", result: await api.createBackup() });
    } catch (error) {
      setCreate({ s: "error", error });
    }
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setRestore({ s: "inspecting" });
    try {
      const inspection = await api.inspect(file);
      setRestore(inspection.ok ? { s: "chosen", inspection } : { s: "bad", inspection });
    } catch (error) {
      setRestore({ s: "error", error });
    }
  };

  const chooseMode = async (inspection: Ok, mode: RestoreMode) => {
    setRestore({ s: "chosen", inspection, mode, planning: true });
    try {
      const plan = await api.plan(inspection, mode);
      setRestore({ s: "chosen", inspection, mode, plan });
    } catch (planError) {
      setRestore({ s: "chosen", inspection, mode, planError });
    }
  };

  const run = async (plan: PlanView) => {
    setRestore({ s: "restoring", progress: { done: 0, total: 0 } });
    try {
      const result = await api.execute(plan, { onProgress: (progress) => setRestore({ s: "restoring", progress }) });
      setRestore({ s: "finished", result });
    } catch (error) {
      setRestore({ s: "finished", result: { ok: false, added: 0, merged: 0, skipped: 0, conflicts: 0, error } });
    }
  };

  const recover = async () => {
    setRecovery("busy");
    try {
      const r = await api.recoverInterrupted();
      setRecovery(r.ok ? "ok" : "failed");
      if (r.ok) setInterrupted(false);
    } catch {
      setRecovery("failed");
    }
  };

  const reset = () => {
    setRestore({ s: "idle" });
    if (fileInput.current) fileInput.current.value = "";
  };

  return (
    <section aria-labelledby="local-device-backup-title" className={cardClass}>
      <h2 id="local-device-backup-title" className="font-semibold">
        {t("title")}
      </h2>

      {interrupted ? (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-outline bg-danger-soft p-3 text-danger-text">
          <p className="font-semibold">{t("interruptedTitle")}</p>
          <p>{t("interruptedBody")}</p>
          <div>
            <Button size="sm" onClick={() => void recover()} disabled={recovery === "busy"}>
              {recovery === "busy" ? t("recovering") : t("recover")}
            </Button>
          </div>
          {recovery === "failed" ? <p>{t("recoverFailed")}</p> : null}
        </div>
      ) : null}
      {recovery === "ok" ? <p role="status">{t("recovered")}</p> : null}

      <p>{t("intro")}</p>
      <p className="font-semibold">{t("unencrypted")}</p>

      {/* ---- create ---- */}
      <div className="flex flex-col gap-2">
        {estimate.s === "loading" ? <p role="status">{t("estimateLoading")}</p> : null}
        {estimate.s === "error" ? <p>{t("estimateFailed")}</p> : null}
        {estimate.s === "ready" ? <EstimatePreview view={estimate.view} /> : null}
        <div>
          <Button size="sm" onClick={() => void makeBackup()} disabled={create.s === "busy" || (estimate.s === "ready" && estimate.view.level === "blocked")}>
            {create.s === "busy" ? t("creating") : t("create")}
          </Button>
        </div>
        {create.s === "error" ? <FailureNotice message={t("createFailed")} error={create.error} /> : null}
        {create.s === "done" ? <CreatedBackup result={create.result} onDownload={() => downloadBlob(create.result.blob, create.result.filename)} /> : null}
      </div>

      {/* ---- restore ---- */}
      <h3 className="mt-2 font-semibold">{t("restoreTitle")}</h3>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          <span>{t("chooseFile")}</span>
          <input
            ref={fileInput}
            type="file"
            accept=".planexa-backup,application/zip,application/octet-stream"
            disabled={busyRestore}
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
        </label>

        {restore.s === "inspecting" ? <p role="status">{t("checking")}</p> : null}
        {restore.s === "error" ? <FailureNotice message={t("issue.unknown")} error={restore.error} /> : null}
        {restore.s === "bad" ? (
          <div role="alert" className="rounded-md border border-outline bg-danger-soft p-3 text-danger-text">
            <p>{t(`issue.${restore.inspection.kind}`)}</p>
            {restore.inspection.detail ? <p dir="auto">{t("issueDetail", { detail: restore.inspection.detail })}</p> : null}
          </div>
        ) : null}

        {restore.s === "chosen" ? (
          <>
            <p>
              {t("fileSummary", {
                date: format.dateTime(new Date(restore.inspection.createdAt), { dateStyle: "medium" }),
                count: format.number(restore.inspection.itemCount),
                files: format.number(restore.inspection.fileCount),
                size: bytes(restore.inspection.bytes),
              })}
            </p>
            <fieldset className="flex flex-col gap-2">
              <legend className="font-semibold">{t("modeTitle")}</legend>
              {api.supportedModes.map((mode) => (
                <label key={mode} className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="local-device-restore-mode"
                    checked={restore.mode === mode}
                    onChange={() => void chooseMode(restore.inspection, mode)}
                    className="mt-1"
                  />
                  <span>
                    <span className="block">{t(`mode.${mode}`)}</span>
                    <span className={`block ${mutedClass}`}>{t(`mode.${mode}-help`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            {restore.planning ? <p role="status">{t("checking")}</p> : null}
            {restore.planError !== undefined ? <FailureNotice message={t("planFailed")} error={restore.planError} /> : null}
            {restore.plan ? <PlanPreview plan={restore.plan} onRun={() => void run(restore.plan!)} onCancel={reset} /> : null}
            {!restore.plan ? (
              <div>
                <Button size="sm" variant="ghost" onClick={reset}>
                  {t("startOver")}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}

        {restore.s === "restoring" ? (
          <div role="status" className="flex flex-col gap-1">
            <p>{t("restoring", { done: format.number(restore.progress.done), total: format.number(restore.progress.total) })}</p>
            <progress
              className="w-full"
              max={Math.max(1, restore.progress.total)}
              value={Math.min(restore.progress.done, Math.max(1, restore.progress.total))}
              aria-label={t("restoreTitle")}
            />
            <p className={mutedClass}>{t("restoreNote")}</p>
          </div>
        ) : null}

        {restore.s === "finished" ? <RestoreResult result={restore.result} onDone={reset} /> : null}
      </div>
    </section>
  );
}

function CreatedBackup({ result, onDownload }: { result: BackupCreated; onDownload: () => void }) {
  const t = useTranslations("LocalDevice.backup");
  const format = useFormatter();
  const bytes = useFormatBytes();
  const { summary } = result;
  return (
    <div className="flex flex-col gap-2">
      <p role="status">{t("created", { size: bytes(result.blob.size) })}</p>
      {result.blob.size >= LARGE_BACKUP_BYTES ? <p role="alert">{t("sizeWarning", { size: bytes(result.blob.size) })}</p> : null}
      <p className="font-semibold">{t("includes")}</p>
      <ul className="ms-5 list-disc">
        {summary.counts.map((row) => (
          <li key={row.label}>{t("includeRow", { label: row.label, count: format.number(row.count) })}</li>
        ))}
        {summary.fileCount > 0 ? <li>{t("includeFiles", { count: format.number(summary.fileCount), size: bytes(summary.fileBytes) })}</li> : null}
        {summary.unsyncedCount ? <li>{t("includeUnsynced", { count: format.number(summary.unsyncedCount) })}</li> : null}
      </ul>
      {summary.missing.length > 0 ? (
        <div role="alert">
          <p className="font-semibold">{t("missingTitle")}</p>
          <ul className="ms-5 list-disc">
            {summary.missing.map((m) => (
              <li key={m} dir="auto">
                {m}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <Button size="sm" variant="outline" onClick={onDownload}>
          {t("download")}
        </Button>
      </div>
    </div>
  );
}

function PlanPreview({ plan, onRun, onCancel }: { plan: PlanView; onRun: () => void; onCancel: () => void }) {
  const t = useTranslations("LocalDevice.backup");
  const format = useFormatter();
  const destructive = plan.mode === "replace";
  return (
    <div className="flex flex-col gap-2">
      <p className="font-semibold">{t("previewTitle")}</p>
      <ul className="ms-5 list-disc">
        <li>{t("preview.add", { count: format.number(plan.willAdd) })}</li>
        <li>{t("preview.merge", { count: format.number(plan.willMerge) })}</li>
        <li>{t("preview.skip", { count: format.number(plan.willSkip) })}</li>
        <li>{t("preview.collisions", { count: format.number(plan.collisions) })}</li>
        {plan.conflicts > 0 ? <li>{t("preview.conflicts", { count: format.number(plan.conflicts) })}</li> : null}
      </ul>
      {plan.snapshot ? <p className={mutedClass}>{t("preview.snapshot")}</p> : null}
      {plan.blockedReason ? (
        <>
          <p role="alert">{t("blocked", { reason: plan.blockedReason })}</p>
          <div>
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {t("startOver")}
            </Button>
          </div>
        </>
      ) : destructive ? (
        <TypedConfirm
          phrase={t("confirmPhrase")}
          prompt={t("confirmPrompt", { phrase: t("confirmPhrase") })}
          label={t("confirmLabel")}
          actionLabel={t("restore")}
          busyLabel={t("restoring", { done: 0, total: 0 })}
          busy={false}
          onConfirm={onRun}
          onCancel={onCancel}
          cancelLabel={t("cancel")}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={onRun}>
            {t("restore")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>
            {t("cancel")}
          </Button>
        </div>
      )}
    </div>
  );
}

function RestoreResult({ result, onDone }: { result: RestoreResultView; onDone: () => void }) {
  const t = useTranslations("LocalDevice.backup");
  const format = useFormatter();
  return (
    <div className="flex flex-col gap-2">
      {result.ok ? (
        <div role="status" className="flex flex-col gap-1">
          <p className="font-semibold">{t("resultTitle")}</p>
          <p>{t("result", { added: format.number(result.added), merged: format.number(result.merged), skipped: format.number(result.skipped) })}</p>
          {result.conflicts > 0 ? <p>{t("resultConflicts", { count: format.number(result.conflicts) })}</p> : null}
        </div>
      ) : (
        <>
          <FailureNotice message={t("restoreFailed")} error={result.error} />
          {result.rolledBack ? <p>{t("restoreFailedSafe")}</p> : null}
        </>
      )}
      <div>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t("startOver")}
        </Button>
      </div>
    </div>
  );
}

function EstimatePreview({ view }: { view: BackupEstimateView }) {
  const t = useTranslations("LocalDevice.backup");
  const format = useFormatter();
  const bytes = useFormatBytes();
  return (
    <div className="flex flex-col gap-2" data-testid="backup-estimate">
      <p className="font-semibold">{t("estimateTitle")}</p>
      <p className="font-semibold">{t("estimateIncluded")}</p>
      <ul className="list-disc ps-5">
        {view.counts.map((c) => (
          <li key={c.label}>{t("includeRow", { label: c.label, count: format.number(c.count) })}</li>
        ))}
        {view.fileCount > 0 ? <li>{t("includeFiles", { count: format.number(view.fileCount), size: bytes(view.fileBytes) })}</li> : null}
      </ul>
      <p>{t("estimateSize", { size: bytes(view.estimatedBytes) })}</p>
      {view.level === "warn" ? <p role="alert">{t("estimateWarn", { size: bytes(view.estimatedBytes), memory: bytes(view.estimatedBytes * 3) })}</p> : null}
      {view.level === "blocked" ? <p role="alert">{t("estimateBlocked", { size: bytes(view.estimatedBytes), max: bytes(view.maxBytes) })}</p> : null}
      <p className="font-semibold">{t("estimateExcludedTitle")}</p>
      <ul className="list-disc ps-5">
        {view.excluded.map((x) => (
          <li key={x.kind}>
            {x.kind === "device-local" ? t("excludedDeviceLocal") : x.kind === "drafts" ? t("excludedDrafts") : x.kind === "secrets" ? t("excludedSecrets") : t("excludedSyncedFiles", { count: format.number(x.count ?? 0), size: bytes(x.bytes ?? 0) })}
          </li>
        ))}
      </ul>
    </div>
  );
}
