"use client";

import type { ReactNode } from "react";
import type { ConversationDetail, MsgSource } from "@/data/messaging-domain";
import { useSh6, useSh6Workspace } from "@/data/shared/sh6-queries";
import { Sh6ChannelCreateForm } from "./channel-create-form";
import { Sh6InviteDialog } from "./invite-roster-dialog";

/** channel-new sheet body: the roster-aware form on the live API, the existing sheet (`fallback`) in Mock Mode. */
export function Sh6ChannelNew({ source, onDone, fallback }: { source: MsgSource; onDone: () => void; fallback: ReactNode }) {
  const sh6 = useSh6();
  if (!sh6 || source.kind === "personal" || !source.workspaceId) return <>{fallback}</>;
  return <Sh6ChannelCreateForm source={{ ...source, kind: source.kind, workspaceId: source.workspaceId }} onDone={onDone} />;
}

/** Whether "New channel" is offered: the server's access/me hint (live only). */
export function useSh6CanCreate(source: MsgSource | undefined): boolean {
  const target = source && source.kind !== "personal" && source.workspaceId ? { kind: source.kind, workspaceId: source.workspaceId } : undefined;
  return useSh6Workspace(target).data?.canCreate === true;
}

/** Add people to a channel: roster invitations on the live API, the existing dialog (`fallback`) otherwise. */
export function Sh6AddPeople({ conversation, onClose, fallback }: { conversation: ConversationDetail; onClose: () => void; fallback: ReactNode }) {
  const sh6 = useSh6();
  if (!sh6 || conversation.kind !== "channel" || !conversation.source.workspaceId) return <>{fallback}</>;
  return <Sh6InviteDialog conversation={conversation} onClose={onClose} />;
}
