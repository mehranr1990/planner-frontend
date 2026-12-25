"use client";

// P16 device and account UX mounting (lane F components, coordinator wiring). No network, no account linkage:
// the account suggestion only links to the existing sign-in route; Sync is never offered (engine is future work).
import { useEffect, useMemo } from "react";
import { AUTH_ROUTES, hardNavigate } from "@/features/auth/navigation";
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
import { sweepExpiredFileRemovals } from "../../repos/files-slots";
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
  if (!db) return null;
  return (
    <div className="mb-3 flex flex-col gap-2" data-local-device="notices">
      <FirstUseNotice db={db} />
      <AccountSuggestion db={db} hidden={mode !== "no-account"} onOpenAccount={() => hardNavigate(AUTH_ROUTES.signIn)} />
    </div>
  );
}

/** Settings > this device: status, storage, backup/restore, account, and the separate remove-device-data card (last). */
export function DeviceSettingsSection() {
  const p = useLocalProfile();
  const backupApi = useMemo(() => (p.db ? createBackupApi(p.db, p.profile, p.mode) : null), [p.db, p.profile, p.mode]);
  if (!p.db) return null;
  return (
    <div className="flex flex-col gap-4" data-local-device="settings">
      <ConnectedSyncStatusStrip db={p.db} mode={p.mode} />
      <StoragePanel />
      {backupApi ? <BackupRestorePanel api={backupApi} /> : null}
      <DiagnosticsPanel db={p.db} mode={p.mode} />
      <AccountSuggestion db={p.db} hidden={p.mode !== "no-account"} onOpenAccount={() => hardNavigate(AUTH_ROUTES.signIn)} />
      <RemoveDeviceData
        db={p.db}
        profileId={p.profile}
        backupApi={backupApi ?? undefined}
        onRemoved={async () => {
          // The pre-restore safety snapshot is a full copy of this profile: it goes with the profile, and only then do we reload.
          await deleteSnapshots(p.profile).catch(() => undefined);
          window.location.assign("/local");
        }}
      />
    </div>
  );
}
