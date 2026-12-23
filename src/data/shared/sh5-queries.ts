"use client";

import type { MsgSourceKind } from "../messaging-domain";
import { useMessagingRead } from "../messaging-queries";
import { useShared } from "./use-shared";

/* P08 SH-5 hooks. Controls exist only with the live adapter (`useShared()`); in Mock Mode nothing is offered. */

export function useAnnouncementControls(workspaceId: string | undefined, kind: MsgSourceKind | undefined) {
  const sh5 = useShared()?.sh5;
  return useMessagingRead(["announcement-controls", workspaceId, kind], () => sh5!.controls(workspaceId!, kind!), !!sh5 && workspaceId !== undefined && kind !== undefined, true);
}

export function useAnnouncementFiles(announcementId: string, enabled: boolean) {
  const sh5 = useShared()?.sh5;
  return useMessagingRead(["announcement-files", announcementId], () => sh5!.files.list(announcementId), !!sh5 && enabled, true, true);
}

export function useAnnouncementFile(announcementId: string, fileId: string, enabled: boolean) {
  const sh5 = useShared()?.sh5;
  return useMessagingRead(["announcement-file", announcementId, fileId], () => sh5!.files.detail(announcementId, fileId), !!sh5 && enabled, true, true);
}
