"use client";

// Thin bindings of the presentational pieces to the real hooks. Kept apart so the pieces stay testable without a
// service worker or a database.
import { useEffect, useState } from "react";
import { countPending } from "../db/atomic";
import { subscribeLocalChanges } from "../db/change-bus";
import type { LocalDb, ProfileMode } from "../db/types";
import { useOfflineReadiness } from "../install/hooks";
import { SyncStatusStrip, type LocalSaveStatus, type SyncStatusStripProps } from "./sync-status-strip";

/** Live unsynced-change count (outbox pending) for one profile database; refreshes on every committed local write. */
export function usePendingCount(db: LocalDb | null | undefined): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!db) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset/sync on dependency change, no cascade (guarded)
      setCount(null);
      return;
    }
    let alive = true;
    const read = () =>
      countPending(db)
        .then((n) => alive && setCount(n))
        .catch(() => alive && setCount(null));
    void read();
    const stop = subscribeLocalChanges(db.name, () => void read());
    return () => {
      alive = false;
      stop();
    };
  }, [db]);
  return count;
}

export function ConnectedSyncStatusStrip({
  db,
  mode,
  localSave,
  cloud,
}: {
  db: LocalDb | null | undefined;
  mode: ProfileMode;
  /** Defaults to "saved" when the database is open, otherwise "opening". Pass the last save error to show it. */
  localSave?: LocalSaveStatus;
  /** Present while Sync is on. */
  cloud?: SyncStatusStripProps["cloud"];
}) {
  const readiness = useOfflineReadiness();
  const unsyncedCount = usePendingCount(db);
  return (
    <SyncStatusStrip
      mode={mode}
      localSave={localSave ?? (db ? { state: "saved" } : { state: "opening" })}
      offline={{ supported: readiness.supported, state: readiness.state }}
      dataOpen={!!db}
      // With Sync on, sent rows of older times stay in the outbox: the count would claim unsent work that is not.
      unsyncedCount={cloud ? null : unsyncedCount}
      cloud={cloud}
    />
  );
}
