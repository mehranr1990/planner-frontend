"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { RestorableAdmission } from "@/data/messaging-domain";
import { useMessagingMutation, useRestorableAdmissions } from "@/data/messaging-queries";
import { MessagingError } from "@/data/messaging-repositories";
import { errorText } from "../message-dialogs";

/*
 * Meetings whose admission must be restored after their source (project / team / company) was archived and restored. Listed only when
 * the server says so; every item has its own explicit button (never automatic) and sends the `memberRevision` read with the list.
 * Results are announced in a polite live region that stays mounted after the last item is gone.
 */
export function RestorableAdmissions() {
  const t = useTranslations("Msg.meetings.restore");
  const tMsg = useTranslations("Msg");
  const list = useRestorableAdmissions();
  const restore = useMessagingMutation((repo, item: RestorableAdmission) => repo.meetings.restoreAdmission(item.meetingId, item.memberRevision));
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; tone: "ok" | "warn" | "error" } | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const items = list.data ?? [];

  const label = (item: RestorableAdmission) => item.title ?? t("untitled", { source: item.sourceKind === "independent" ? "other" : item.sourceKind });
  const announce = (text: string, tone: "ok" | "warn" | "error") => {
    setStatus({ text, tone });
    // Focus moves to the result (the clicked button disappears or stays busy), so keyboard and screen-reader users land on the outcome.
    queueMicrotask(() => statusRef.current?.focus());
  };

  const onRestore = async (item: RestorableAdmission) => {
    setBusy(item.meetingId);
    setStatus(null);
    try {
      await restore.mutateAsync(item);
      announce(t("done", { title: label(item) }), "ok");
    } catch (error) {
      const code = error instanceof MessagingError ? error.code : undefined;
      if (code === "invalid" && error instanceof MessagingError && error.message === "Changed elsewhere") {
        // Stale revision OR already restored: re-read the list, then say which one it was.
        const fresh = await list.refetch();
        announce(fresh.data?.some((row) => row.meetingId === item.meetingId) ? t("changed") : t("alreadyRestored"), "warn");
      } else if (code === "not-found") {
        await list.refetch();
        announce(t("unavailable"), "warn");
      } else {
        announce(errorText(tMsg as never, error), "error");
      }
    } finally {
      setBusy(null);
    }
  };

  const live = (
    <p ref={statusRef} tabIndex={-1} role="status" aria-live="polite" className={status ? `rounded-2xl bg-subtle px-4 py-3 text-sm outline-none ${status.tone === "error" ? "text-danger-text" : "text-fg"}` : "sr-only"}>
      {status?.text ?? ""}
    </p>
  );

  if (list.isError && !items.length) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-[22px] bg-surface p-4 text-sm shadow-island">
        <span className="min-w-0 flex-1 basis-40" role="alert">
          {t("loadFailed")}
        </span>
        <Button size="sm" variant="secondary" onClick={() => void list.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  if (!items.length) return live;

  return (
    <section aria-labelledby="mt-restorable" className="flex flex-col gap-2" data-testid="restorable-admissions">
      <h2 id="mt-restorable" className="text-xs font-bold text-fg-secondary">
        {t("title")}
      </h2>
      <p className="text-xs text-fg-secondary">{t("description")}</p>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.meetingId} className="flex flex-wrap items-center gap-3 rounded-[22px] bg-surface p-4 shadow-island">
            <bdi className="min-w-0 flex-1 basis-40 break-words text-sm font-bold">{label(item)}</bdi>
            <Button
              size="sm"
              variant="secondary"
              aria-label={t("actionFor", { title: label(item) })}
              disabled={busy !== null}
              aria-busy={busy === item.meetingId}
              onClick={() => void onRestore(item)}
            >
              {busy === item.meetingId ? t("restoring") : t("action")}
            </Button>
          </li>
        ))}
      </ul>
      {live}
    </section>
  );
}
