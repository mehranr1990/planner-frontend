"use client";

import type { MsgSource } from "../messaging-domain";
import { useMessagingMutation, useMessagingRead } from "../messaging-queries";
import type { MessagingRepository } from "../messaging-repositories";
import type { BusyVisibility, Sh4aRepository } from "./sh4a";

/*
 * React Query hooks of the SH-4a meeting controls. Keys start with ["messaging", "sh4a", …] so every
 * messaging mutation refreshes them. Reads are enabled only where the live adapter exists (Mock Mode
 * has none and never offers these controls).
 */

const sh4aOf = (repo: MessagingRepository): Sh4aRepository => {
  if (!repo.shared) throw new Error("Shared repositories are not available");
  return repo.shared.sh4a;
};

/** Read hooks are `fresh` (staleTime 0) and never auto-retry: the user retries a failed read explicitly. */
export const useSh4aControl = (id: string, enabled: boolean) => useMessagingRead(["sh4a", "control", id], (repo) => sh4aOf(repo).control(id), enabled, true, true);
export const useSh4aMembers = (id: string, enabled: boolean) => useMessagingRead(["sh4a", "members", id], (repo) => sh4aOf(repo).members(id), enabled, true, true);
export const useSh4aInvitations = (id: string, enabled: boolean) => useMessagingRead(["sh4a", "invitations", id], (repo) => sh4aOf(repo).invitations(id), enabled, true, true);
export const useSh4aFiles = (id: string, enabled: boolean) => useMessagingRead(["sh4a", "files", id], (repo) => sh4aOf(repo).files(id), enabled, true, true);
export const useSh4aBusy = (source: MsgSource | undefined, enabled: boolean) =>
  useMessagingRead(["sh4a", "busy", source?.kind, source?.workspaceId], (repo) => sh4aOf(repo).busy(source!), enabled && source !== undefined && source.kind !== "personal", true, true);

export const useSh4aInvite = (id: string) => useMessagingMutation((repo, vars: { actorId: string; attemptId: string }) => sh4aOf(repo).invite(id, vars.actorId, vars.attemptId));
export const useSh4aRevoke = (id: string) => useMessagingMutation((repo, invitation: { id: string; revision: number }) => sh4aOf(repo).revokeInvitation(id, invitation));
export const useSh4aRemoveMember = (id: string) => useMessagingMutation((repo, member: { memberId: string; revision: number }) => sh4aOf(repo).removeMember(id, member));
export const useSh4aBusyVisibility = (id: string) => useMessagingMutation((repo, vars: { visibility: BusyVisibility; revision: number }) => sh4aOf(repo).setBusyVisibility(id, vars.visibility, vars.revision));
export const useSh4aReschedule = (id: string) => useMessagingMutation((repo, when: { date: string; start: string; end: string }) => sh4aOf(repo).reschedule(id, when));
export const useSh4aCancel = (id: string) => useMessagingMutation((repo) => sh4aOf(repo).cancel(id));
export const useSh4aUpload = (id: string) => useMessagingMutation((repo, vars: { file: { name: string; blob: Blob }; attemptId: string }) => sh4aOf(repo).upload(id, vars.file, vars.attemptId));
export const useSh4aShare = (id: string) => useMessagingMutation((repo, file: { id: string; revision: number }) => sh4aOf(repo).share(id, file));
