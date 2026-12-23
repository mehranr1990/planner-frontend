"use client";

import { useTranslations } from "next-intl";
import { InlineAlert, InlineAlertAction } from "@/components/feedback/inline-alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { useFocusPending } from "./focus-pending";

/*
 * Finished focus cycles whose save failed. They are kept on this device;
 * nothing is dropped until the write is confirmed or the user explicitly
 * discards them. Retry repeats the same request (same Idempotency-Key).
 */
export function FocusPendingBanner({ className }: { className?: string }) {
  const t = useTranslations("Focus.pending");
  const { failedCount, retrying, retry, discardFailed } = useFocusPending();
  if (failedCount === 0) return null;
  return (
    <InlineAlert
      tone="danger"
      className={className}
      title={t("title")}
      description={t("body", { count: failedCount })}
      action={
        <>
          <InlineAlertAction disabled={retrying} onClick={() => void retry()}>
            {retrying ? t("retrying") : t("retry")}
          </InlineAlertAction>
          <ConfirmDialog
            tone="destructive"
            title={t("discardTitle")}
            description={t("discardBody", { count: failedCount })}
            confirmLabel={t("discardConfirm")}
            onConfirm={discardFailed}
            trigger={<InlineAlertAction disabled={retrying}>{t("discard")}</InlineAlertAction>}
          />
        </>
      }
    />
  );
}
