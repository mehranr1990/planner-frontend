import { newIdempotencyKey, type ResponseDataIn } from "@/api/client";
import type { paths } from "@/api/generated/openapi-p6-teams";
import { addDaysToDay, dayOfInstant } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { TeamPerson, TeamTaskStatus } from "../team-domain";
import type {
  TeamChecklistState,
  TeamExport,
  TeamNeed,
  TeamPlanHistoryEntry,
  TeamPointCapacity,
  TeamRecordedActivityEntry,
  TeamTaskEditing,
  TeamTaskPatch,
  TeamTaskSchedule,
  TeamVelocityEntry,
  TeamWorkRepository,
} from "../team-work-domain";
import { RepositoryError } from "../repositories";
import { conflictAware } from "./api-project-shared";
import { invalid, mapErrors, pageAll, retryOnConflict, revisionTag } from "./api-shared";
import { localInstant } from "./api-tasks-repository";
import { accessMe, roster, teamPerson, type TeamsClient } from "./api-team-repositories";

/*
 * P05 · Team completion over the contract. Each write reads the revision of the exact resource it changes
 * (task, schedule, points entry, checklist = task revision, dependency edge, plan, meeting, invitation, time-off
 * request) and sends it as If-Match; a stale one is re-read and sent once more, then reported as "conflict".
 * Capabilities come from the server's access answer (`task.update`, `work.manage`); the server still decides.
 * Nothing is derived in the browser: velocity, history, activity, occupancy, RSVP counts and exports are the
 * server's, and a figure the server does not know stays null.
 */

type Data<P extends keyof paths, M extends "get" | "post" | "patch" | "put" | "delete"> = ResponseDataIn<paths, P, M>;
type ApiPriority = Data<"/api/v1/teams/{id}/tasks/{sourceId}", "get">["priority"];
type ApiChecklist = Data<"/api/v1/teams/{id}/tasks/{sourceId}/checklist", "get">;
type ApiEdge = Data<"/api/v1/teams/{id}/dependencies", "get">["edges"][number];
type ApiTaskPoints = Data<"/api/v1/teams/{id}/task-points", "get">["items"][number];

type ChecklistChange = paths["/api/v1/teams/{id}/tasks/{sourceId}/checklist"]["post"]["requestBody"]["content"]["application/json"];

const PAGE = 100;
const PRIORITY: Record<"low" | "medium" | "high" | "urgent", ApiPriority> = { low: "LOW", medium: "MEDIUM", high: "HIGH", urgent: "URGENT" };
const STATUS: Partial<Record<string, TeamTaskStatus>> = { OPEN: "todo", IN_PROGRESS: "in-progress", DONE: "done" };
const MAX_MINUTES = 1_000_000;

const checklistOf = (data: ApiChecklist): TeamChecklistState => ({
  items: [...data.items].sort((a, b) => a.position - b.position).map((item) => ({ id: item.id, title: item.title, completed: item.completed })),
  done: data.done,
  total: data.total,
});

/** Replace a meeting's agenda text; reads the meeting revision first, one retry on a stale one. */
export async function setMeetingAgenda(api: TeamsClient, teamId: string, meetingId: string, agenda: string): Promise<void> {
  if (agenda.length > 10_000) invalid("The agenda is too long");
  let revision = (await api.request("get", "/api/v1/teams/{id}/meetings/{meetingId}", { path: { id: teamId, meetingId } })).data.revision;
  await conflictAware(() =>
    retryOnConflict(
      () => api.request("patch", "/api/v1/teams/{id}/meetings/{meetingId}", { path: { id: teamId, meetingId }, header: { "If-Match": revisionTag(revision) }, body: { agenda } }),
      async () => {
        revision = (await api.request("get", "/api/v1/teams/{id}/meetings/{meetingId}", { path: { id: teamId, meetingId } })).data.revision;
      },
    ),
  );
}

export function createApiTeamWork(api: TeamsClient): TeamWorkRepository {
  const path = (teamId: string, sourceId: string) => ({ id: teamId, sourceId });
  const readTask = async (teamId: string, sourceId: string) => (await api.request("get", "/api/v1/teams/{id}/tasks/{sourceId}", { path: path(teamId, sourceId) })).data;
  const readSchedule = async (teamId: string, sourceId: string) => (await api.request("get", "/api/v1/teams/{id}/tasks/{sourceId}/schedule", { path: path(teamId, sourceId) })).data;
  const readChecklist = async (teamId: string, sourceId: string) => (await api.request("get", "/api/v1/teams/{id}/tasks/{sourceId}/checklist", { path: path(teamId, sourceId) })).data;
  const readEdges = async (teamId: string) => (await api.request("get", "/api/v1/teams/{id}/dependencies", { path: { id: teamId } })).data.edges;
  const readPoints = (teamId: string) =>
    pageAll<ApiTaskPoints>(async (after) => (await api.request("get", "/api/v1/teams/{id}/task-points", { path: { id: teamId }, query: { limit: PAGE, after } })).data);

  /** Read the current revision, write once; a stale one is re-read and tried one more time, then "conflict". */
  async function guarded<T>(read: () => Promise<number>, write: (revision: number) => Promise<T>): Promise<T> {
    let revision = await read();
    return conflictAware(() =>
      retryOnConflict(
        () => write(revision),
        async () => {
          revision = await read();
        },
      ),
    );
  }

  const checklistWrite = (teamId: string, taskId: string, body: ChecklistChange) =>
    guarded(
      async () => (await readChecklist(teamId, taskId)).revision,
      async (revision) =>
        checklistOf((await api.request("post", "/api/v1/teams/{id}/tasks/{sourceId}/checklist", { path: path(teamId, taskId), header: { "If-Match": revisionTag(revision) }, body })).data),
    );

  const people = async (teamId: string) => {
    const members = await roster(api, teamId);
    const byActor = new Map(members.map((member) => [member.actorId, teamPerson(member)]));
    return (actorId: string | null): TeamPerson | null => (actorId ? (byActor.get(actorId) ?? null) : null);
  };

  const capacityOf = (data: Data<"/api/v1/teams/{id}/plans/{planId}/point-capacity", "get">): TeamPointCapacity & { revision: number } => ({
    capacityPoints: data.capacityPoints,
    committedPoints: data.committedPoints,
    unestimatedTasks: data.unestimatedTasks,
    remainingPoints: data.remainingPoints,
    revision: data.revision,
  });

  return {
    editing: (teamId, taskId) =>
      mapErrors(async (): Promise<TeamTaskEditing> => {
        const [me, settings, schedule, points, checklist, edges, tasks] = await Promise.all([
          accessMe(api, teamId),
          api.request("get", "/api/v1/teams/{id}/settings", { path: { id: teamId } }).then((response) => response.data),
          readSchedule(teamId, taskId),
          readPoints(teamId),
          readChecklist(teamId, taskId),
          readEdges(teamId),
          pageAll<Data<"/api/v1/teams/{id}/tasks", "get">["items"][number]>(async (after) => (await api.request("get", "/api/v1/teams/{id}/tasks", { path: { id: teamId }, query: { limit: PAGE, after } })).data),
        ]);
        const byId = new Map(tasks.map((task) => [task.id, task]));
        const needs: TeamNeed[] = edges
          .filter((edge) => edge.retiredAt === null && edge.kind === "FS" && edge.successorId === taskId)
          .map((edge) => {
            const predecessor = byId.get(edge.predecessorId);
            return { id: edge.id, taskId: edge.predecessorId, title: predecessor?.title ?? "", status: predecessor ? (STATUS[predecessor.status] ?? null) : null };
          });
        return {
          unit: settings.estimateUnit === "POINTS" ? "points" : "hours",
          schedule: {
            start: schedule.plannedStartAt ? dayOfInstant(schedule.plannedStartAt) : null,
            due: schedule.dueAt ? dayOfInstant(schedule.dueAt) : null,
          },
          points: points.find((entry) => entry.taskId === taskId)?.points ?? null,
          checklist: checklistOf(checklist),
          needs,
          can: { edit: me.capabilities.includes("task.update") || me.capabilities.includes("work.manage"), dependencies: me.capabilities.includes("work.manage") },
        };
      }),

    update: (teamId, taskId, patch: TeamTaskPatch) =>
      mapErrors(async () => {
        const body: { title?: string; priority?: ApiPriority } = {};
        if (patch.title !== undefined) {
          const title = patch.title.trim();
          if (!title) invalid("A task needs a title");
          body.title = title.slice(0, 300);
        }
        if (patch.priority !== undefined) body.priority = patch.priority === null ? "NONE" : PRIORITY[patch.priority];
        if (Object.keys(body).length === 0) return;
        await guarded(
          async () => (await readTask(teamId, taskId)).revision,
          (revision) =>
            api.request("patch", "/api/v1/teams/{id}/tasks/{sourceId}", {
              path: path(teamId, taskId),
              header: { "Idempotency-Key": newIdempotencyKey(), "If-Match": revisionTag(revision) },
              body,
            }),
        );
      }),

    setSchedule: (teamId, taskId, schedule: TeamTaskSchedule) =>
      mapErrors(async () => {
        if (schedule.start && schedule.due && schedule.start > schedule.due) invalid("The start is after the due date");
        let scheduledDate: string | null = null;
        await guarded(
          async () => {
            const current = await readSchedule(teamId, taskId);
            scheduledDate = current.scheduledDate;
            return current.revision;
          },
          (revision) =>
            api.request("put", "/api/v1/teams/{id}/tasks/{sourceId}/schedule", {
              path: path(teamId, taskId),
              header: { "If-Match": revisionTag(revision) },
              body: { plannedStartAt: schedule.start ? localInstant(schedule.start, "00:00") : null, dueAt: schedule.due ? localInstant(schedule.due, "23:59") : null, scheduledDate },
            }),
        );
      }),

    setEstimate: (teamId, taskId, hours) =>
      mapErrors(async () => {
        const minutes = hours === null ? null : Math.round(hours * 60);
        if (minutes !== null && (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES)) invalid("The estimate is out of range");
        await guarded(
          async () => (await readTask(teamId, taskId)).revision,
          (revision) => api.request("put", "/api/v1/teams/{id}/tasks/{sourceId}/estimate", { path: path(teamId, taskId), header: { "If-Match": revisionTag(revision) }, body: { estimatedMinutes: minutes } }),
        );
      }),

    setPoints: (teamId, taskId, points) =>
      mapErrors(async () => {
        if (points !== null && (!Number.isInteger(points) || points < 0 || points > 1000)) invalid("Points are a whole number from 0 to 1000");
        await guarded(
          // A task with no points entry reads revision 1 (the first write).
          async () => (await readPoints(teamId)).find((entry) => entry.taskId === taskId)?.revision ?? 1,
          (revision) => api.request("put", "/api/v1/teams/{id}/tasks/{sourceId}/points", { path: path(teamId, taskId), header: { "If-Match": revisionTag(revision) }, body: { points } }),
        );
      }),

    addChecklistItem: (teamId, taskId, title) =>
      mapErrors(() => {
        const text = title.trim();
        if (!text) invalid("An item needs a title");
        return checklistWrite(teamId, taskId, { kind: "ADD", id: newIdempotencyKey(), title: text.slice(0, 300) });
      }),
    setChecklistItem: (teamId, taskId, itemId, patch) =>
      mapErrors(() => {
        if (patch.title !== undefined && !patch.title.trim()) invalid("An item needs a title");
        return checklistWrite(teamId, taskId, { kind: "UPDATE", id: itemId, ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 300) } : {}), ...(patch.completed !== undefined ? { completed: patch.completed } : {}) });
      }),
    removeChecklistItem: (teamId, taskId, itemId) => mapErrors(() => checklistWrite(teamId, taskId, { kind: "DELETE", id: itemId })),

    addNeed: (teamId, taskId, predecessorId) =>
      mapErrors(async () => {
        if (predecessorId === taskId) invalid("A task cannot wait for itself");
        await api.request("post", "/api/v1/teams/{id}/dependencies", {
          path: { id: teamId },
          body: { id: newIdempotencyKey(), predecessorId, successorId: taskId, kind: "FS", lagMinutes: 0 },
        });
      }),
    retireNeed: (teamId, edgeId) =>
      mapErrors(async () => {
        await guarded(
          async () => {
            const edge = (await readEdges(teamId)).find((candidate: ApiEdge) => candidate.id === edgeId);
            if (!edge || edge.retiredAt) throw new RepositoryError("not-found", "Not found");
            return edge.revision;
          },
          (revision) => api.request("post", "/api/v1/teams/{id}/dependencies/{dependencyId}/retire", { path: { id: teamId, dependencyId: edgeId }, header: { "If-Match": revisionTag(revision) }, body: {} }),
        );
      }),

    pointCapacity: (teamId, planId) => mapErrors(async () => capacityOf((await api.request("get", "/api/v1/teams/{id}/plans/{planId}/point-capacity", { path: { id: teamId, planId } })).data)),
    setPointCapacity: (teamId, planId, points) =>
      mapErrors(async () => {
        if (points !== null && (!Number.isInteger(points) || points < 0 || points > 1_000_000)) invalid("Capacity is a whole number of points");
        const saved = await guarded(
          async () => (await api.request("get", "/api/v1/teams/{id}/plans/{planId}/point-capacity", { path: { id: teamId, planId } })).data.revision,
          async (revision) =>
            (await api.request("put", "/api/v1/teams/{id}/plans/{planId}/point-capacity", { path: { id: teamId, planId }, header: { "If-Match": revisionTag(revision) }, body: { capacityPoints: points } })).data,
        );
        const { capacityPoints, committedPoints, unestimatedTasks, remainingPoints } = capacityOf(saved);
        return { capacityPoints, committedPoints, unestimatedTasks, remainingPoints };
      }),

    // ── TM-2 ───────────────────────────────────────────────────────────

    planHistory: (teamId, planId) =>
      mapErrors(async (): Promise<readonly TeamPlanHistoryEntry[]> => {
        const [who, rows] = await Promise.all([
          people(teamId),
          pageAll<Data<"/api/v1/teams/{id}/plans/{planId}/history", "get">["items"][number]>(async (after) => (await api.request("get", "/api/v1/teams/{id}/plans/{planId}/history", { path: { id: teamId, planId }, query: { limit: PAGE, after } })).data),
        ]);
        return rows.map((row) => ({ id: row.id, at: row.at, action: row.action, actor: who(row.actorId), changedFields: row.changedFields })).sort((a, b) => b.at.localeCompare(a.at));
      }),

    velocity: (teamId) =>
      mapErrors(async (): Promise<readonly TeamVelocityEntry[]> => {
        const { data } = await api.request("get", "/api/v1/teams/{id}/sprint-velocity", { path: { id: teamId }, query: { limit: 30 } });
        return data.items.map((item) => ({
          planId: item.planId,
          closedAt: item.closedAt,
          completedPoints: item.state === "KNOWN" ? item.completedPoints : null,
          completedTasks: item.state === "KNOWN" ? item.completedTasks : null,
          unestimatedTasks: item.state === "KNOWN" ? item.unestimatedTasks : null,
          known: item.state === "KNOWN",
        }));
      }),

    rsvpSummary: (teamId, meetingId, recurrenceKey) =>
      mapErrors(async () => {
        const { data } = await api.request("get", "/api/v1/teams/{id}/meetings/{meetingId}/rsvp-summary", { path: { id: teamId, meetingId }, query: recurrenceKey ? { recurrenceKey } : {} });
        return { accepted: data.accepted, declined: data.declined, maybe: data.maybe, pending: data.pending };
      }),

    occupancy: (teamId, from, to) =>
      mapErrors(async () => {
        // The window's end is exclusive on the server (same as the calendar read).
        const { data } = await api.request("get", "/api/v1/teams/{id}/calendar/occupancy", { path: { id: teamId }, query: { from, to: addDaysToDay(to, 1), timezone: getPlannerTimeZone() } });
        return { from, to, visibleEvents: data.visibleEvents, occupiedMinutes: data.occupiedMinutes, unknownIntervals: data.unknownIntervals };
      }),

    recordedActivity: (teamId, query) =>
      mapErrors(async () => {
        const [who, { data }] = await Promise.all([
          people(teamId),
          api.request("get", "/api/v1/teams/{id}/recorded-activity", { path: { id: teamId }, query: { limit: 25, after: query.after, action: query.action || undefined } }),
        ]);
        const items: TeamRecordedActivityEntry[] = data.items.map((row) => ({ id: row.id, at: row.at, action: row.action, actor: who(row.actorId), changedFields: row.changedFields }));
        return { items, nextCursor: data.nextCursor };
      }),

    exportTeam: (teamId) =>
      mapErrors(async (): Promise<TeamExport> => {
        const { data } = await api.request("post", "/api/v1/teams/{id}/exports", { path: { id: teamId }, body: {} });
        return { filename: `team-export-${dayOfInstant(data.generatedAt)}.json`, content: JSON.stringify(data, null, 2), mimeType: "application/json" };
      }),

    setAgenda: (teamId, meetingId, agenda) => mapErrors(() => setMeetingAgenda(api, teamId, meetingId, agenda)),

    revokeInvitation: (teamId, meetingId, invitationId) =>
      mapErrors(async () => {
        await guarded(
          async () => {
            const rows = await pageAll<Data<"/api/v1/teams/{id}/meetings/{meetingId}/invitations", "get">["items"][number]>(
              async (after) => (await api.request("get", "/api/v1/teams/{id}/meetings/{meetingId}/invitations", { path: { id: teamId, meetingId }, query: { limit: PAGE, after } })).data,
            );
            const row = rows.find((candidate) => candidate.id === invitationId);
            if (!row) throw new RepositoryError("not-found", "Not found");
            return row.revision;
          },
          (revision) =>
            api.request("post", "/api/v1/teams/{id}/meetings/{meetingId}/invitations/{invitationId}/revoke", { path: { id: teamId, meetingId, invitationId }, header: { "If-Match": revisionTag(revision) }, body: {} }),
        );
      }),

    cancelFuture: (teamId, eventId, recurrenceKey) =>
      mapErrors(async () => {
        await guarded(
          async () => (await api.request("get", "/api/v1/teams/{id}/calendar/events/{eventId}", { path: { id: teamId, eventId } })).data.revision,
          (revision) =>
            api.request("post", "/api/v1/teams/{id}/calendar/events/{eventId}/series", {
              path: { id: teamId, eventId },
              header: { "If-Match": revisionTag(revision), "Idempotency-Key": newIdempotencyKey() },
              body: { scope: "CANCEL_FUTURE", recurrenceKey },
            }),
        );
      }),

    editTimeOff: (teamId, timeOffId, edit) =>
      mapErrors(async () => {
        if (edit.endDate < edit.startDate) invalid("The end is before the start");
        let minutesPerDay: number | null = null;
        await guarded(
          async () => {
            const rows = await pageAll<Data<"/api/v1/teams/{id}/time-off", "get">["items"][number]>(async (after) => (await api.request("get", "/api/v1/teams/{id}/time-off", { path: { id: teamId }, query: { limit: PAGE, after } })).data);
            const row = rows.find((candidate) => candidate.id === timeOffId);
            if (!row) throw new RepositoryError("not-found", "Not found");
            minutesPerDay = row.minutesPerDay;
            return row.revision;
          },
          (revision) =>
            api.request("patch", "/api/v1/teams/{id}/time-off/{timeOffId}", {
              path: { id: teamId, timeOffId },
              header: { "If-Match": revisionTag(revision) },
              body: { id: timeOffId, startDate: edit.startDate, endDate: edit.endDate, minutesPerDay, reason: edit.reason?.trim() ? edit.reason.trim().slice(0, 1000) : null },
            }),
        );
      }),
  };
}
