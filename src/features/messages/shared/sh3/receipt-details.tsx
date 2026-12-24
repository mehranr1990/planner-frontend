"use client";

import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { toast } from "@/components/ui/toast";
import { MessagingError } from "@/data/messaging-repositories";
import { messagingKeys } from "@/data/messaging-queries";
import { useReceiptDetail, useSetReceiptSharing, useSh3Available } from "@/data/shared/sh3-queries";
import { sh3ErrorKey } from "./sh3-errors";

/*
 * SH-3 · receipt details of one of MY messages. Shows only what `receipts` returns after the server's privacy
 * rules: counts (never names), and nothing at all while I don't share. Only the sender may read them; the
 * dialog says so when the server refuses. Offered only in the live adapter.
 */
export function ReceiptDetails({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const t = useTranslations("SharedSh3");
  const available = useSh3Available();
  const [open, setOpen] = useState(false);
  if (!available) return null;
  return (
    <>
      <button type="button" aria-label={t("receipts.detailOpen")} onClick={() => setOpen(true)} className="inline-grid size-5 place-items-center rounded-pill opacity-80 hover:opacity-100 focus-visible:opacity-100">
        <Icon icon={Info} size={13} />
      </button>
      {open ? <ReceiptDialog conversationId={conversationId} messageId={messageId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReceiptDialog({ conversationId, messageId, onClose }: { conversationId: string; messageId: string; onClose: () => void }) {
  const t = useTranslations("SharedSh3");
  const detail = useReceiptDetail(conversationId, messageId, true);
  const share = useSetReceiptSharing(conversationId);
  const refused = detail.error instanceof MessagingError && detail.error.code === "forbidden";
  // A direct conversation that cannot be written to (blocked either way): the server keeps counts recorded before the block and
  // never exposes later activity, so the counts shown are true but partial; say so instead of implying they are live.
  const cached = useQueryClient().getQueryData<{ kind?: string; canPost?: boolean }>([...messagingKeys.all, "conversation", conversationId]);
  const blockedDirect = cached?.kind === "direct" && cached.canPost === false;
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent title={t("receipts.detailTitle")} description={t("receipts.detailDescription")}>
        {detail.isPending ? (
          <p role="status" className="text-sm text-fg-secondary">
            {t("errors.loading")}
          </p>
        ) : detail.isError ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-sm">
              {refused ? t("receipts.forbidden") : t(`errors.${sh3ErrorKey(detail.error)}`)}
            </p>
            {refused ? null : (
              <Button size="sm" variant="secondary" onClick={() => void detail.refetch()}>
                {t("errors.retry")}
              </Button>
            )}
          </div>
        ) : !detail.data.sharing ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm">{t("receipts.sharingOff")}</p>
            <Button
              size="sm"
              loading={share.isPending}
              onClick={() =>
                share.mutate(true, {
                  onSuccess: () => toast({ title: t("receipts.saved") }),
                  onError: (error) => toast({ title: t(`errors.${sh3ErrorKey(error)}`), tone: "danger" }),
                })
              }
            >
              {t("receipts.turnOn")}
            </Button>
          </div>
        ) : detail.data.deliveredCount === null && detail.data.readCount === null ? (
          <p className="text-sm text-fg-secondary">{t("receipts.noCounts")}</p>
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            {detail.data.deliveredCount !== null ? <p>{t("receipts.delivered", { count: detail.data.deliveredCount })}</p> : null}
            {detail.data.readCount !== null ? <p>{t("receipts.read", { count: detail.data.readCount })}</p> : null}
            <p className="text-xs text-fg-secondary">{t("receipts.note")}</p>
            {blockedDirect ? <p className="text-xs text-fg-secondary">{t("receipts.blockedNote")}</p> : null}
          </div>
        )}
        <DialogFooter className="sheet-actions">
          <Button variant="secondary" onClick={onClose}>
            {t("receipts.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
