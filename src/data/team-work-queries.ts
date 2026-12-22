"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import { useRepositories } from "./provider";
import { teamKeys } from "./query-keys";
import { teamScoped } from "./team-queries";
import type { TeamTaskPatch, TeamTaskSchedule, TeamTimeOffEdit } from "./team-work-domain";

/*
 * React Query hooks over the P05 server data (`teamWork`). Reads are keyed per team; none of them retries (a
 * refusal such as "not available in demo mode" or "not permitted" is an answer). Every write refreshes the team's
 * scope, so lists, the drawer and the plan all show the server's state. Nothing is cached in browser storage.
 */

const part = (teamId: string, name: string, ...rest: unknown[]) => teamScoped(teamId, `p05-${name}`, ...rest);

export function useTeamTaskEditing(teamId: string, taskId: string) {
  const { teamWork } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: part(teamId, "editing", taskId), queryFn: () => teamWork.editing(teamId, taskId), enabled: hydrated, retry: false });
}

/** Task field writes (title, priority, dates, estimate, points, checklist, needs); each refreshes the whole team scope. */
export function useTeamTaskFieldActions(teamId: string, taskId: string) {
  const { teamWork } = useRepositories();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: teamKeys.scope(teamId) });
  return {
    update: useMutation({ mutationFn: (patch: TeamTaskPatch) => teamWork.update(teamId, taskId, patch), onSettled: refresh }),
    schedule: useMutation({ mutationFn: (schedule: TeamTaskSchedule) => teamWork.setSchedule(teamId, taskId, schedule), onSettled: refresh }),
    estimate: useMutation({ mutationFn: (hours: number | null) => teamWork.setEstimate(teamId, taskId, hours), onSettled: refresh }),
    points: useMutation({ mutationFn: (points: number | null) => teamWork.setPoints(teamId, taskId, points), onSettled: refresh }),
    addItem: useMutation({ mutationFn: (title: string) => teamWork.addChecklistItem(teamId, taskId, title), onSettled: refresh }),
    setItem: useMutation({
      mutationFn: ({ itemId, patch }: { itemId: string; patch: { title?: string; completed?: boolean } }) => teamWork.setChecklistItem(teamId, taskId, itemId, patch),
      onSettled: refresh,
    }),
    removeItem: useMutation({ mutationFn: (itemId: string) => teamWork.removeChecklistItem(teamId, taskId, itemId), onSettled: refresh }),
    addNeed: useMutation({ mutationFn: (predecessorId: string) => teamWork.addNeed(teamId, taskId, predecessorId), onSettled: refresh }),
    retireNeed: useMutation({ mutationFn: (edgeId: string) => teamWork.retireNeed(teamId, edgeId), onSettled: refresh }),
  };
}

export function usePointCapacity(teamId: string, planId: string | null) {
  const { teamWork } = useRepositories();
  return useQuery({ queryKey: part(teamId, "capacity", planId), queryFn: () => teamWork.pointCapacity(teamId, planId!), enabled: planId !== null, retry: false });
}

export function useSetPointCapacity(teamId: string, planId: string) {
  const { teamWork } = useRepositories();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (points: number | null) => teamWork.setPointCapacity(teamId, planId, points),
    onSettled: () => client.invalidateQueries({ queryKey: teamKeys.scope(teamId) }),
  });
}

export function usePlanHistory(teamId: string, planId: string | null) {
  const { teamWork } = useRepositories();
  return useQuery({ queryKey: part(teamId, "history", planId), queryFn: () => teamWork.planHistory(teamId, planId!), enabled: planId !== null, retry: false });
}

export function useSprintVelocity(teamId: string, enabled: boolean) {
  const { teamWork } = useRepositories();
  return useQuery({ queryKey: part(teamId, "velocity"), queryFn: () => teamWork.velocity(teamId), enabled, retry: false });
}

export function useRsvpSummary(teamId: string, meetingId: string | null, recurrenceKey: string | null) {
  const { teamWork } = useRepositories();
  return useQuery({ queryKey: part(teamId, "rsvp", meetingId, recurrenceKey), queryFn: () => teamWork.rsvpSummary(teamId, meetingId!, recurrenceKey), enabled: meetingId !== null, retry: false });
}

export function useOccupancy(teamId: string, from: string, to: string) {
  const { teamWork } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: part(teamId, "occupancy", from, to), queryFn: () => teamWork.occupancy(teamId, from, to), enabled: hydrated, retry: false });
}

export function useRecordedActivity(teamId: string, action: string, after: string | undefined) {
  const { teamWork } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: part(teamId, "recorded", action, after ?? null), queryFn: () => teamWork.recordedActivity(teamId, { action: action || undefined, after }), enabled: hydrated, retry: false });
}

export function useTeamExport(teamId: string) {
  const { teamWork } = useRepositories();
  return useMutation({ mutationFn: () => teamWork.exportTeam(teamId) });
}

/** Meeting and calendar writes of TM-2; every outcome refreshes the team's calendar data. */
export function useTeamMeetingTools(teamId: string) {
  const { teamWork } = useRepositories();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: teamKeys.scope(teamId) });
  return {
    setAgenda: useMutation({ mutationFn: ({ meetingId, agenda }: { meetingId: string; agenda: string }) => teamWork.setAgenda(teamId, meetingId, agenda), onSettled: refresh }),
    revoke: useMutation({ mutationFn: ({ meetingId, invitationId }: { meetingId: string; invitationId: string }) => teamWork.revokeInvitation(teamId, meetingId, invitationId), onSettled: refresh }),
    cancelFuture: useMutation({ mutationFn: ({ eventId, recurrenceKey }: { eventId: string; recurrenceKey: string }) => teamWork.cancelFuture(teamId, eventId, recurrenceKey), onSettled: refresh }),
    editTimeOff: useMutation({ mutationFn: ({ id, edit }: { id: string; edit: TeamTimeOffEdit }) => teamWork.editTimeOff(teamId, id, edit), onSettled: refresh }),
  };
}

/** The authorized Project tasks the Team may read, loaded apart from the team's own tasks so a failure here never hides them. */
export function useTeamProjectTasks(teamId: string, enabled: boolean) {
  const { teamTasks } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: part(teamId, "project-tasks"), queryFn: () => teamTasks.projectRefs(teamId), enabled: enabled && hydrated, retry: false });
}
