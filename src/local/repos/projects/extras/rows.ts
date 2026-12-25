import type { Table } from "dexie";
import type {
  ProjectGoal,
} from "@/data/personal-services";
import type {
  ProjectCapacityTemplate,
  ProjectHealth,
  ProjectManualStatus,
  RiskChecklistItem,
  RiskCloseReason,
  RiskHistoryEntry,
  RiskProbability,
  RiskSeverity,
  RiskStatus,
} from "@/data/project-domain";
import type { LocalDb } from "../../../db";

/*
 * Stored shapes of lane C. The domain DTO is rebuilt from them on read; rev / updatedAt are sync bookkeeping the UI never sees.
 * Every row carries projectId so a read can never leak another Project's data.
 */
export interface Stamped {
  rev: number;
  /** Epoch ms of the last local write. */
  updatedAt: number;
}

export interface PhaseRow extends Stamped {
  id: string;
  projectId: string;
  name: string;
  start: string | null;
  end: string | null;
  /** 0-based order inside the Project. */
  position: number;
}

export interface MilestoneRow extends Stamped {
  id: string;
  projectId: string;
  title: string;
  due: string | null;
  phaseId: string | null;
  done: boolean;
}

export interface RiskRow extends Stamped {
  id: string;
  projectId: string;
  /** Register number inside (project, kind); the code "R-07" / "I-02" is derived from kind + seq. */
  seq: number;
  kind: "risk" | "issue";
  title: string;
  severity: RiskSeverity;
  probability?: RiskProbability;
  probabilityPercent?: number;
  status: RiskStatus;
  ownerId: string;
  raisedById: string;
  /** ISO instants with offset. */
  raisedAt: string;
  mitigation?: string;
  /** Register item description (createRegisterItem); not part of the ProjectRisk DTO. */
  description?: string;
  checklist?: RiskChecklistItem[];
  milestoneId?: string;
  taskIds?: string[];
  reviewBy?: string;
  trigger?: string;
  fromRiskId?: string;
  issueId?: string;
  closeReason?: RiskCloseReason;
  closeNote?: string;
}

export interface RiskHistoryRow extends Stamped {
  id: string;
  projectId: string;
  riskId: string;
  at: string;
  actorId: string;
  field: RiskHistoryEntry["field"];
  from?: string;
  to?: string;
}

export interface RiskCommentRow extends Stamped {
  id: string;
  projectId: string;
  riskId: string;
  at: string;
  authorId: string;
  body: string;
}

export interface GoalRow extends Stamped, Omit<ProjectGoal, "id"> {
  id: string;
  projectId: string;
  createdAt: number;
}

export type ActivityEntry =
  | { kind: "status"; health: ProjectHealth; note: string }
  | { kind: "moved"; task: string; status: string }
  | { kind: "completed"; task: string }
  | { kind: "manual-status"; from: ProjectManualStatus | null; to: ProjectManualStatus }
  | { kind: "milestone"; title: string; due: string };

export type ActivityRow = Stamped & { id: string; projectId: string; at: string; actorId: string } & ActivityEntry;

export interface CapacityRow extends Stamped {
  /** `${projectId}:${personId}` */
  id: string;
  projectId: string;
  personId: string;
  template: ProjectCapacityTemplate | null;
}

export interface AllocationRow extends Stamped {
  id: string;
  projectId: string;
  taskId: string;
  personId: string;
  date: string;
  plannedMinutes: number;
}

export interface MemberAssignmentRow extends Stamped {
  id: string;
  projectId: string;
  personId: string;
  target: { kind: "PHASE" | "SECTION" | "MILESTONE"; id: string; name: string };
  revokedAt: string | null;
}

export const TABLES = {
  phases: "projectPhases",
  milestones: "projectMilestones",
  risks: "projectRisks",
  riskHistory: "projectRiskHistory",
  riskComments: "projectRiskComments",
  goals: "projectGoals",
  activity: "projectActivity",
  capacity: "projectCapacity",
  allocations: "projectAllocations",
  assignments: "projectMemberAssignments",
  projects: "projects",
  tombstones: "tombstones",
} as const;

export const phasesTable = (db: LocalDb): Table<PhaseRow, string> => db.table(TABLES.phases);
export const milestonesTable = (db: LocalDb): Table<MilestoneRow, string> => db.table(TABLES.milestones);
export const risksTable = (db: LocalDb): Table<RiskRow, string> => db.table(TABLES.risks);
export const riskHistoryTable = (db: LocalDb): Table<RiskHistoryRow, string> => db.table(TABLES.riskHistory);
export const riskCommentsTable = (db: LocalDb): Table<RiskCommentRow, string> => db.table(TABLES.riskComments);
export const goalsTable = (db: LocalDb): Table<GoalRow, string> => db.table(TABLES.goals);
export const activityTable = (db: LocalDb): Table<ActivityRow, string> => db.table(TABLES.activity);
export const capacityTable = (db: LocalDb): Table<CapacityRow, string> => db.table(TABLES.capacity);
export const allocationsTable = (db: LocalDb): Table<AllocationRow, string> => db.table(TABLES.allocations);
export const assignmentsTable = (db: LocalDb): Table<MemberAssignmentRow, string> => db.table(TABLES.assignments);
export const tombstonesTable = (db: LocalDb): Table<{ id: string; entityType: string; deletedAt: number; updatedAt: number; rev: number }, string> =>
  db.table(TABLES.tombstones);
