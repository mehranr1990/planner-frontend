/*
 * P05 · Team completion: the task-editing and planning operations that have no mock counterpart.
 * Everything here is the server's data. Demo (mock) mode has none of it and says so; live mode never falls back
 * to invented values. An unknown value is `null` (or `unknown`), never 0.
 */

import type { TeamPerson, TeamTaskPriority, TeamTaskStatus } from "./team-domain";

// ── TM-1 · task editing ─────────────────────────────────────────────────

/** The task's own dates, as the server keeps them (instants; the Client shows local days). */
export interface TeamTaskSchedule {
  /** Start of the planned window, a local day (YYYY-MM-DD), or null. */
  start: string | null;
  /** Due, a local day, or null. */
  due: string | null;
}

export interface TeamChecklistItem {
  id: string;
  title: string;
  completed: boolean;
}

export interface TeamChecklistState {
  items: readonly TeamChecklistItem[];
  done: number;
  total: number;
}

/** One finish-to-start predecessor ("Needs"). */
export interface TeamNeed {
  /** The dependency edge id (what retire acts on). */
  id: string;
  taskId: string;
  /** Empty when the predecessor is not readable from this team's list. */
  title: string;
  status: TeamTaskStatus | null;
}

/** What the task drawer edits, read in one pass (separate revisions are kept inside the repository). */
export interface TeamTaskEditing {
  /** The team's estimate unit: points show a points control; hours show the task estimate. */
  unit: "points" | "hours";
  schedule: TeamTaskSchedule;
  /** Story points; null = not estimated (never 0). */
  points: number | null;
  checklist: TeamChecklistState;
  needs: readonly TeamNeed[];
  /** What the viewer may do with it (server capabilities `task.update` and `work.manage`). */
  can: { edit: boolean; dependencies: boolean };
}

export interface TeamTaskPatch {
  title?: string;
  priority?: TeamTaskPriority | null;
}

/** Sprint point capacity and what is committed against it (null capacity = not set, never 0). */
export interface TeamPointCapacity {
  capacityPoints: number | null;
  committedPoints: number;
  unestimatedTasks: number;
  /** null while no capacity is set. */
  remainingPoints: number | null;
}

// ── TM-2 · planning and interactions ────────────────────────────────────

export interface TeamPlanHistoryEntry {
  id: string;
  at: string;
  /** The recorded action name (kept verbatim, shown through a translated label when known). */
  action: string;
  actor: TeamPerson | null;
  changedFields: readonly string[];
}

export interface TeamVelocityEntry {
  planId: string;
  closedAt: string | null;
  /** null while the closed sprint has no recorded evidence. */
  completedPoints: number | null;
  completedTasks: number | null;
  unestimatedTasks: number | null;
  known: boolean;
}

export interface TeamRsvpSummary {
  accepted: number;
  declined: number;
  maybe: number;
  pending: number;
}

/** A range summary: the server serves minutes, not intervals. Unknown intervals are never counted as free. */
export interface TeamOccupancy {
  from: string;
  to: string;
  visibleEvents: number;
  occupiedMinutes: number;
  unknownIntervals: number;
}

export interface TeamRecordedActivityEntry {
  id: string;
  at: string;
  action: string;
  actor: TeamPerson | null;
  changedFields: readonly string[];
}

export interface TeamRecordedActivityPage {
  items: readonly TeamRecordedActivityEntry[];
  nextCursor: string | null;
}

export interface TeamExport {
  filename: string;
  /** JSON text of the server's snapshot, ready to save. */
  content: string;
  mimeType: "application/json";
}

export interface TeamTimeOffEdit {
  startDate: string;
  endDate: string;
  reason: string | null;
}

export interface TeamWorkRepository {
  // TM-1
  editing(teamId: string, taskId: string): Promise<TeamTaskEditing>;
  update(teamId: string, taskId: string, patch: TeamTaskPatch): Promise<void>;
  setSchedule(teamId: string, taskId: string, schedule: TeamTaskSchedule): Promise<void>;
  setEstimate(teamId: string, taskId: string, hours: number | null): Promise<void>;
  setPoints(teamId: string, taskId: string, points: number | null): Promise<void>;
  addChecklistItem(teamId: string, taskId: string, title: string): Promise<TeamChecklistState>;
  setChecklistItem(teamId: string, taskId: string, itemId: string, patch: { title?: string; completed?: boolean }): Promise<TeamChecklistState>;
  removeChecklistItem(teamId: string, taskId: string, itemId: string): Promise<TeamChecklistState>;
  addNeed(teamId: string, taskId: string, predecessorId: string): Promise<void>;
  retireNeed(teamId: string, edgeId: string): Promise<void>;
  pointCapacity(teamId: string, planId: string): Promise<TeamPointCapacity & { revision: number }>;
  setPointCapacity(teamId: string, planId: string, points: number | null): Promise<TeamPointCapacity>;
  // TM-2
  planHistory(teamId: string, planId: string): Promise<readonly TeamPlanHistoryEntry[]>;
  velocity(teamId: string): Promise<readonly TeamVelocityEntry[]>;
  rsvpSummary(teamId: string, meetingId: string, recurrenceKey?: string | null): Promise<TeamRsvpSummary>;
  occupancy(teamId: string, from: string, to: string): Promise<TeamOccupancy>;
  recordedActivity(teamId: string, query: { action?: string; after?: string }): Promise<TeamRecordedActivityPage>;
  exportTeam(teamId: string): Promise<TeamExport>;
  setAgenda(teamId: string, meetingId: string, agenda: string): Promise<void>;
  revokeInvitation(teamId: string, meetingId: string, invitationId: string): Promise<void>;
  cancelFuture(teamId: string, eventId: string, recurrenceKey: string): Promise<void>;
  editTimeOff(teamId: string, timeOffId: string, edit: TeamTimeOffEdit): Promise<void>;
}
