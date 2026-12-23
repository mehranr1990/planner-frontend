"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRecordFocusSessions } from "@/data/queries";
import { pendingStore, usePendingFocusEntries, type PendingFocusEntry } from "./focus-store";

/*
 * Writes the queued focus cycles (focus-store `pendingStore`) one entry per
 * request. An entry leaves the queue only when its write is confirmed. Every
 * attempt for an entry carries the same operation id (its Idempotency-Key), so
 * a retry after an uncertain result (network error, timeout, lost response)
 * replays instead of creating a second time entry.
 */

/** Entries with a request in flight (this tab): a second reader never sends the same entry twice. */
const inflight = new Set<string>();

export type SendFocusEntry = (entry: PendingFocusEntry) => Promise<unknown>;

/**
 * Sends queued entries sequentially. `force` also sends entries that already
 * failed (explicit Retry); without it only never-failed ones go (automatic
 * sends). Resolves with how many were confirmed and how many failed.
 */
export async function flushPending(send: SendFocusEntry, { force = false }: { force?: boolean } = {}): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const entry of pendingStore.get()) {
    if (inflight.has(entry.opId) || (!force && entry.attempts > 0)) continue;
    inflight.add(entry.opId);
    try {
      await send(entry);
      pendingStore.remove(entry.opId);
      sent += 1;
    } catch {
      pendingStore.markFailed(entry.opId);
      failed += 1;
    } finally {
      inflight.delete(entry.opId);
    }
  }
  return { sent, failed };
}

/** The write for one queued cycle: the cycle's own span, carrying its opId and zone. */
export function useSendFocusEntry(): SendFocusEntry {
  const { mutateAsync } = useRecordFocusSessions();
  const ref = useRef(mutateAsync);
  useEffect(() => {
    ref.current = mutateAsync;
  });
  return useCallback(
    (entry) =>
      ref.current({
        day: entry.day,
        count: 1,
        cycle: entry.cycle,
        spans: [{ endAt: entry.endAt, ms: entry.ms, opId: entry.opId, timezone: entry.timezone }],
      }),
    [],
  );
}

/** Queue state and the explicit Retry / Discard controls (the banner). */
export function useFocusPending() {
  const entries = usePendingFocusEntries();
  const send = useSendFocusEntry();
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const failedCount = entries.filter((entry) => entry.attempts > 0).length;
  const retry = useCallback(async () => {
    setRetrying(true);
    try {
      return await flushPending(send, { force: true });
    } finally {
      if (mounted.current) setRetrying(false);
    }
  }, [send]);
  /** Only after an explicit confirmation by the user: the cycle is then lost. */
  const discardFailed = useCallback(() => {
    for (const entry of pendingStore.get()) if (entry.attempts > 0 && !inflight.has(entry.opId)) pendingStore.remove(entry.opId);
  }, []);
  return { entries, failedCount, retrying, retry, discardFailed };
}
