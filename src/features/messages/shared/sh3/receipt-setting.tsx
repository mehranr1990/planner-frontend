"use client";

import { useTranslations } from "next-intl";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useReceiptPreference, useSetReceiptSharing } from "@/data/shared/sh3-queries";
import { sh3ErrorKey } from "./sh3-errors";

/*
 * SH-3 · my read-receipt preference for ONE conversation (`receipt-settings`), in the info panel. It is my own
 * choice, not a conversation policy: it only decides whether I see counts for my messages and whether my
 * reads count for others. The switch shows the value the server holds (re-read after the save).
 */
export function ReceiptSetting({ conversationId }: { conversationId: string }) {
  const t = useTranslations("SharedSh3");
  const preference = useReceiptPreference(conversationId);
  const save = useSetReceiptSharing(conversationId);
  if (preference.isError) return <p className="text-xs text-fg-secondary">{t("receipts.loadError")}</p>;
  return (
    <Switch
      label={t("receipts.label")}
      description={t("receipts.description")}
      // While the save settles (it re-reads the server), show the value just saved rather than the stale one.
      checked={save.isPending && typeof save.variables === "boolean" ? save.variables : (preference.data?.shareReceipts ?? false)}
      disabled={preference.isPending || save.isPending}
      onCheckedChange={(share) =>
        save.mutate(share, {
          onSuccess: () => toast({ title: t("receipts.saved") }),
          onError: (error) => toast({ title: t(`errors.${sh3ErrorKey(error)}`), tone: "danger" }),
        })
      }
    />
  );
}
