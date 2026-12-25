"use client";

// P16 device and account UX mounting (lane F components, coordinator wiring). No network, no account linkage:
// the account suggestion only links to the existing sign-in route; Sync is never offered (engine is future work).
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConnectedAccountNotices, ConnectedAccountStatusCard, startLocalSignIn } from "../../account";
import { bt } from "../../boot/messages";
import { useBootLang } from "../../boot/use-lang";
import { createBackupApi } from "../../boot/backup-binding";
import { recoverInterruptedRestore, deleteSnapshots } from "../../backup";
import {
  AccountSuggestion,
  BackupRestorePanel,
  ConnectedSyncStatusStrip,
  FirstUseNotice,
  RemoveDeviceData,
  StoragePanel,
} from "../../device";
import { DiagnosticsPanel } from "../../diagnostics";
import { useLocalProfile } from "../../repos";
import { sweepExpiredFileRemovals, sweepExpiredTaskFiles } from "../../repos/files-slots";
import { purgeExpiredProjects } from "../../repos/projects/core";
import { makeRepoContext } from "../../repos/shared/context";

/** Above the routed screen: first-use notice + dismissible account suggestion; closes a stale interrupted restore. */
export function DeviceNotices() {
  const { db, mode } = useLocalProfile();
  useEffect(() => {
    // Only a restore that is no longer alive (stale heartbeat) is rolled back; a live one in another tab is left alone.
    if (db) void recoverInterruptedRestore(db).catch(() => undefined);
  }, [db]);
  useEffect(() => {
    // User-deleted files: Undo window only, then permanent deletion (no new retention policy). On open and every 30 s.
    if (!db) return;
    const run = () => void sweepExpiredFileRemovals(db, makeRepoContext()).catch(() => undefined);
    run();
    const timer = window.setInterval(run, 30_000);
    return () => window.clearInterval(timer);
  }, [db]);
  useEffect(() => {
    // Recovery windows (7 days) that have ended: attachments of deleted tasks, then Projects deleted for good. On open and hourly.
    // Local, bounded batches; pending outbox ops and tombstones are kept (see core/purge.ts, files/task-sweep.ts).
    if (!db) return;
    const run = () =>
      void (async () => {
        const ctx = makeRepoContext();
        await sweepExpiredTaskFiles(db, ctx).catch(() => undefined);
        await purgeExpiredProjects(db, ctx).catch(() => undefined);
      })();
    run();
    const timer = window.setInterval(run, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [db]);
  if (!db) return null;
  return (
    <div className="mb-3 flex flex-col gap-2" data-local-device="notices">
      <ConnectedAccountNotices />
      <FirstUseNotice db={db} />
      <AccountSuggestion db={db} hidden={mode !== "no-account"} onOpenAccount={() => void startLocalSignIn()} />
    </div>
  );
}

/** Settings > this device: status, storage, backup/restore, account, and the separate remove-device-data card (last). */
export function DeviceSettingsSection() {
  const p = useLocalProfile();
  const lang = useBootLang();
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const backupApi = useMemo(() => (p.db ? createBackupApi(p.db, p.profile, p.mode) : null), [p.db, p.profile, p.mode]);
  const retrySnapshotDelete = async () => {
    try {
      await deleteSnapshots(p.profile);
      setSnapshotError(null);
      window.location.assign("/local");
    } catch (error) {
      // A tab that still holds the snapshot database open blocks its deletion: say so, never reload past it silently.
      setSnapshotError(error instanceof Error ? error.message : String(error));
    }
  };
  if (!p.db) return null;
  return (
    <div className="flex flex-col gap-4" data-local-device="settings">
      <ConnectedAccountStatusCard />
      <ConnectedSyncStatusStrip db={p.db} mode={p.mode} />
      <StoragePanel />
      {backupApi ? <BackupRestorePanel api={backupApi} /> : null}
      <DiagnosticsPanel db={p.db} mode={p.mode} />
      <AccountSuggestion db={p.db} hidden={p.mode !== "no-account"} onOpenAccount={() => void startLocalSignIn()} />
      {snapshotError ? (
        <div role="alert" className="rounded-lg border border-outline bg-raised p-3 text-sm">
          <p>{bt({ fa: "داده‌های این دستگاه حذف شد، اما نسخه‌ی ایمنی بازیابی هنوز پاک نشده است. تب‌های دیگر برنامه را ببندید و دوباره تلاش کنید.", en: "This device's data was removed, but the restore safety copy could not be deleted yet. Close other tabs of this app and try again." }, lang)}</p>
          <p className="text-fg-muted">{snapshotError}</p>
          <Button size="sm" onClick={() => void retrySnapshotDelete()}>{bt({ fa: "تلاش دوباره", en: "Try again" }, lang)}</Button>
        </div>
      ) : null}
      <RemoveDeviceData
        db={p.db}
        profileId={p.profile}
        backupApi={backupApi ?? undefined}
        onRemoved={async () => {
          // The pre-restore safety snapshot is a full copy of this profile: it goes with the profile, and only then do we reload.
          await retrySnapshotDelete();
        }}
      />
    </div>
  );
}
