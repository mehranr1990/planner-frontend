"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { ConversationDetail } from "@/data/messaging-domain";
import { useSh6Invitable, useSh6Invite } from "@/data/shared/sh6-queries";
import { RosterPicker } from "./roster-picker";
import { sh6ErrorKey } from "./sh6-error";

/*
 * P08 SH-6 · invite workspace roster people to an existing channel by actorId.
 * Each chosen person gets an invitation (one Idempotency-Key per person); outcomes are reported
 * per person, never swallowed. Outstanding invitations are listed by <SentInvitations>.
 */
export function Sh6InviteDialog({ conversation: c, onClose }: { conversation: ConversationDetail; onClose: () => void }) {
  const t = useTranslations("SharedSh6.invite");
  const tErr = useTranslations("SharedSh6.errors");
  const source = c.source.workspaceId && c.source.kind !== "personal" ? { kind: c.source.kind, workspaceId: c.source.workspaceId } : undefined;
  const invitable = useSh6Invitable(c.id, source, true);
  const invite = useSh6Invite(c.id);
  const [picked, setPicked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const send = async () => {
    if (sending) return;
    setSending(true);
    const failed: string[] = [];
    let lastError: unknown;
    for (const actorId of picked) {
      try {
        await invite.mutateAsync(actorId);
      } catch (error) {
        failed.push(actorId);
        lastError = error;
      }
    }
    setSending(false);
    if (failed.length === 0) {
      toast({ title: t("sent") });
      onClose();
      return;
    }
    // Keep only the people not invited so a retry replays them (same idempotency key).
    setPicked(failed);
    toast({ title: picked.length > failed.length ? t("partial", { sent: picked.length - failed.length, failed: failed.length }) : tErr(sh6ErrorKey(lastError)), tone: "danger" });
    void invitable.refetch();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={t("title")} description={t("hint")}>
        {invitable.isPending ? (
          <p role="status" className="text-sm text-fg-secondary">
            {t("loading")}
          </p>
        ) : invitable.isError ? (
          <div role="alert" className="flex flex-col gap-2 text-sm">
            <p>{tErr(sh6ErrorKey(invitable.error))}</p>
            <Button size="sm" variant="outline" onClick={() => void invitable.refetch()}>
              {t("retry")}
            </Button>
          </div>
        ) : (
          <>
            {invitable.data.pending > 0 ? <p className="text-xs text-fg-secondary">{t("pending", { count: invitable.data.pending })}</p> : null}
            {invitable.data.candidates.length === 0 ? <p className="text-sm text-fg-secondary">{t("none")}</p> : <RosterPicker people={invitable.data.candidates} picked={picked} onChange={setPicked} disabled={sending} />}
          </>
        )}
        <DialogFooter className="sheet-actions">
          <Button disabled={!picked.length} loading={sending} onClick={() => void send()}>
            {t("submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
