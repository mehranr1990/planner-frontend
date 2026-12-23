"use client";

import { Ban, Pin, PinOff, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import type { Sh5CardControl } from "@/data/shared/sh5";
import { useMessagingMutation } from "@/data/messaging-queries";
import { useShared } from "@/data/shared/use-shared";
import { sh5ErrorKey } from "./sh5-errors";

/*
 * Manager controls on one announcement card: Pin / Unpin (untimed — BL-08),
 * Withdraw (published) and Cancel scheduled publication (scheduled). Rendered
 * only for source managers; the server refuses everyone else too (403).
 */
export function AnnouncementManageBar({ announcementId, control }: { announcementId: string; control: Sh5CardControl }) {
  const t = useTranslations("SharedSh5");
  const sh5 = useShared()?.sh5;
  const [dialog, setDialog] = useState<"withdraw" | "schedule" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pin = useMessagingMutation((repo, pinned: boolean) => repo.shared!.sh5.pin(announcementId, control.versionId, pinned));
  const withdraw = useMessagingMutation<void, void>((repo) => repo.shared!.sh5.withdraw(announcementId, control.versionId));
  const cancel = useMessagingMutation<void, void>((repo) => repo.shared!.sh5.cancelSchedule(announcementId, control.versionId));
  if (!sh5) return null;

  const failed = (e: unknown) => toast({ title: t(sh5ErrorKey(e) as never), tone: "danger" });
  const close = (open: boolean) => {
    if (open) return;
    setDialog(null);
    setError(null);
  };
  const run = (mutation: typeof withdraw, done: string) => async () => {
    setError(null);
    try {
      await mutation.mutateAsync();
      toast({ title: done });
    } catch (e) {
      setError(t(sh5ErrorKey(e) as never));
      throw e;
    }
  };

  return (
    <div role="group" aria-label={t("manage.label")} className="flex flex-wrap items-center gap-2">
      {control.state === "PUBLISHED" ? (
        <>
          <Button size="sm" variant="secondary" loading={pin.isPending} onClick={() => pin.mutate(!control.pinned, { onSuccess: () => toast({ title: control.pinned ? t("pin.unpinned") : t("pin.pinned") }), onError: failed })}>
            <Icon icon={control.pinned ? PinOff : Pin} size={16} />
            {control.pinned ? t("pin.unpin") : t("pin.pin")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDialog("withdraw")}>
            <Icon icon={Undo2} size={16} />
            {t("withdraw.action")}
          </Button>
          <ConfirmDialog
            open={dialog === "withdraw"}
            onOpenChange={close}
            tone="destructive"
            title={t("withdraw.title")}
            description={t("withdraw.description")}
            confirmLabel={t("withdraw.confirm")}
            error={error}
            onConfirm={run(withdraw, t("withdraw.done"))}
          />
        </>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => setDialog("schedule")}>
            <Icon icon={Ban} size={16} />
            {t("schedule.action")}
          </Button>
          <ConfirmDialog
            open={dialog === "schedule"}
            onOpenChange={close}
            tone="destructive"
            title={t("schedule.title")}
            description={t("schedule.description")}
            confirmLabel={t("schedule.confirm")}
            error={error}
            onConfirm={run(cancel, t("schedule.done"))}
          />
        </>
      )}
    </div>
  );
}
