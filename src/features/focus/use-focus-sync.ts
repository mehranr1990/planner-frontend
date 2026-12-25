"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { getPlannerToday } from "@/data/clock";
import { useCaptureInbox, useRecordFocusSessions } from "@/data/queries";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { drain, newOpId, summaryCycle, type FocusSession } from "./domain/timer";
import { flushPending, useSendFocusEntry } from "./focus-pending";
import { focusStore, isFocusStorageAttached, pendingStore, type PendingFocusEntry } from "./focus-store";
import { useFocusRecovery } from "./focus-recovery";

/*
 * Writes what a session produced: finished cycles to the plan (so My Day and
 * Overview count them) and, once the session ends, parked distractions to
 * Inbox. A finished cycle is moved synchronously out of the session into the
 * persisted pending queue (focus-store), so two readers mounted at once never
 * queue it twice, and it leaves the queue only when its write is confirmed: a
 * failed write keeps the entry and offers an explicit Retry (focus-pending,
 * FocusPendingBanner). Each entry has a stable operation id (its
 * Idempotency-Key). Live mode also mirrors the timer onto recoverable server
 * sessions (focus-recovery.ts); their finished cycles are recorded by the
 * server, not as manual entries.
 */

const TOAST_ID = "focus-pending-failed";

export function useFocusSync(session: FocusSession | null) {
  useFocusRecovery();
  const t = useTranslations("Focus.pending");
  const send = useSendFocusEntry();
  const { mutate: recordLegacy } = useRecordFocusSessions();
  const { mutate: capture } = useCaptureInbox();

  // Effects read these through refs, so a locale change (a new `t`) can never re-run a send.
  const tRef = useRef(t);
  const sendRef = useRef(send);
  useEffect(() => {
    tRef.current = t;
    sendRef.current = send;
  });

  const flush = useRef((force: boolean) => {
    void flushPending((entry, options) => sendRef.current(entry, options), { force }).then(({ failed }) => {
      if (failed === 0) return;
      toast({
        id: TOAST_ID,
        tone: "danger",
        title: tRef.current("toastTitle"),
        description: tRef.current("toastBody"),
        duration: 12000,
        action: { label: tRef.current("retry"), altText: tRef.current("retryAlt"), onClick: () => flush.current(true) },
      });
    });
  });

  // Entries kept from an earlier visit (never failed, e.g. interrupted by a reload) go out once on mount.
  useEffect(() => flush.current(false), []);

  useEffect(() => {
    if (!session) return;
    const hasParked = session.status === "complete" && session.parked.length > 0;
    if (session.unrecorded === 0 && !hasParked) return;
    let taken: ReturnType<typeof drain> | null = null;
    focusStore.update((latest) => {
      if (!latest) return latest;
      taken = drain(latest);
      const day = getPlannerToday();
      const timezone = getPlannerTimeZone();
      const cycle = summaryCycle(latest);
      // Queued (and persisted) before the session forgets them: no window in which a cycle is only in memory.
      pendingStore.add(
        taken.spans.slice(0, taken.cycles).map<PendingFocusEntry>((span) => ({ opId: span.opId ?? newOpId(), day, endAt: span.endAt, ms: span.ms, timezone: span.timezone ?? timezone, cycle, attempts: 0, ...(isFocusStorageAttached() && latest.taskId ? { taskId: latest.taskId } : {}), ...(span.opId ? (span.durable ? { durable: true } : {}) : { durable: true }) })),
      );
      return taken.session;
    });
    const result = taken as ReturnType<typeof drain> | null;
    if (!result) return;
    if (result.cycles > 0) flush.current(false);
    // Cycles stored before spans existed have no actual times to queue: count-only write (mock data), reported if it fails.
    const legacy = result.cycles - result.spans.length;
    if (legacy > 0) {
      recordLegacy({ day: getPlannerToday(), count: legacy, cycle: summaryCycle(session) }, { onError: () => toast({ id: TOAST_ID, tone: "danger", title: tRef.current("toastTitle") }) });
    }
    for (const text of result.parked) capture({ text, source: "note" });
  }, [session, recordLegacy, capture]);
}
