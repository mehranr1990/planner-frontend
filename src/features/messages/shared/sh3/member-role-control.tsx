"use client";

import { ShieldCheck, ShieldOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { IconButton } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useManagedMembers, useSetMemberRole } from "@/data/shared/sh3-queries";
import { sh3ErrorKey } from "./sh3-errors";

/*
 * SH-3 · member role change, in the info panel's member list. Offered only to a group's admins (the server
 * allows PRIVATE_GROUP only, by an admin) and never on my own row: a group keeps its admins, so the last
 * admin can't demote themselves out. The member id and revision come from a fresh roster read; the shown
 * role is whatever the server answers after the change.
 */
export function MemberRoleControl({ conversationId, actorId, name }: { conversationId: string; actorId: string; name: string }) {
  const t = useTranslations("SharedSh3");
  const members = useManagedMembers(conversationId);
  const setRole = useSetMemberRole(conversationId);
  const row = members.data?.find((member) => member.actorId === actorId);
  if (!row || row.you) return null;
  const admin = row.role === "admin";
  const label = admin ? t("members.removeAdminAria", { name }) : t("members.makeAdminAria", { name });
  return (
    <IconButton
      size="sm"
      variant="ghost"
      icon={admin ? ShieldOff : ShieldCheck}
      label={label}
      title={admin ? t("members.removeAdmin") : t("members.makeAdmin")}
      disabled={setRole.isPending}
      onClick={() =>
        setRole.mutate(
          { memberId: row.memberId, role: admin ? "member" : "admin" },
          {
            onSuccess: (saved) => toast({ title: t("members.changed", { name, role: saved.role === "admin" ? t("members.roleAdmin") : t("members.roleMember") }) }),
            onError: (error) => toast({ title: t(`errors.${sh3ErrorKey(error)}`), tone: "danger" }),
          },
        )
      }
    />
  );
}

