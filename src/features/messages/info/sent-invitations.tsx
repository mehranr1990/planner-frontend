"use client";

import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useMessagingRepository } from "@/data/messaging-provider";
import type { SentConversationInvitation } from "@/data/messaging-domain";
import { useMsgFormat } from "@/features/messages/format";

/*
 * FND-3 · A conversation admin's outstanding in-app invitations, from the server's own ledger
 * (GET /conversations/{id}/invitations): persistent, so it is complete after a reload. Revoke uses
 * the served revision. The server names no recipient, so none is shown.
 */
export function SentInvitations({ conversationId }: { conversationId: string }) {
  const t = useTranslations("Invitations.sent");
  const repo = useMessagingRepository();
  const client = useQueryClient();
  const format = useMsgFormat();
  const key = ["conversation-sent-invitations", conversationId] as const;
  const list = useQuery({ queryKey: key, queryFn: () => repo.conversations.sentInvitations(conversationId), retry: false });
  if (list.isError || !list.data || list.data.length === 0) return null;
  const revoke = (invitation: SentConversationInvitation) =>
    repo.conversations.revokeInvitation(conversationId, invitation).then(
      () => {
        toast({ title: t("revoked") });
        void client.invalidateQueries({ queryKey: key });
      },
      () => {
        toast({ title: t("failed"), tone: "danger" });
        void client.invalidateQueries({ queryKey: key });
      },
    );
  return (
    <section className="flex flex-col gap-2" aria-label={t("title")}>
      <h3 className="text-sm font-bold text-fg">{t("title")}</h3>
      <ul className="flex flex-col gap-1">
        {list.data.map((invitation) => (
          <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0 text-fg-secondary">
              {invitation.inviterName ? <bdi>{t("by", { name: invitation.inviterName })}</bdi> : t("pending")}
              {" · "}
              {t("expires", { date: format.date(invitation.expiresAt) })}
            </span>
            <Button size="sm" variant="outline" onClick={() => void revoke(invitation)}>
              {t("revoke")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
