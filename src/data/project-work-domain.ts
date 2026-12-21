/*
 * P04 · Project completion: the task-depth and project-level operations that have no mock counterpart.
 * Everything here is the server's data. Demo (mock) mode has none of it and says so; live mode never falls
 * back to invented values. Minutes are minutes, seconds are seconds; an unknown value is `null`, never 0.
 */

import type { ProjectPerson } from "./project-domain";

// ── PRJ-2 · workflow binding, approvals, history ────────────────────────

export interface PublishedWorkflowRef {
  workflowId: string;
  name: string;
  version: number;
  /** The first OPEN state of the version: where a task starts. */
  initialStateId: string;
}

export interface TaskApproval {
  id: string;
  state: "REQUESTED" | "APPROVED" | "REJECTED" | "EXPIRED";
  revision: number;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  /** The person who asked for the transition; they cannot decide their own request. */
  requestedBy: ProjectPerson | null;
  /** The transition awaiting a decision, as "From → To" state labels. */
  edge: string;
}

export interface TaskWorkflowState {
  /** null: the task was never bound (it moves between the base statuses). */
  binding: { workflowId: string; version: number; stateId: string; stateLabel: string } | null;
  /** The version a task would be moved to; null when the project has none or the task already runs it. */
  moveTo: PublishedWorkflowRef | null;
  approvals: readonly TaskApproval[];
}

export interface MetadataEntry {
  id: string;
  at: string;
  actor: ProjectPerson | null;
  action: string;
  before: unknown;
  after: unknown;
}

// ── PRJ-3 · fields, checklist, time, comments, activity ─────────────────

export type TaskFieldKind = "TEXT" | "NUMBER" | "DATE" | "BOOLEAN" | "SINGLE_SELECT" | "MULTI_SELECT" | "PERSON";

export interface TaskFieldValue {
  fieldId: string;
  /** The field version the value is written against. */
  version: number;
  name: string;
  kind: TaskFieldKind;
  options: readonly { id: string; label: string }[];
  /** string (text, number, date, option id), boolean, option ids, or a member's access id; null = no value. */
  value: string | boolean | readonly string[] | null;
  /** Display text of the value (option labels and person names resolved). */
  display: string | null;
}

export interface TaskFields {
  sourceRevision: number;
  fields: readonly TaskFieldValue[];
  members: readonly { id: string; generation: number; name: string }[];
}

export type FieldSearchOperator = "EQ" | "GT" | "GTE" | "LT" | "LTE" | "HAS";

export interface FieldSearchHit {
  id: string;
  title: string;
  status: "OPEN" | "IN_PROGRESS" | "DONE" | "CANCELED";
}

export interface ChecklistItem {
  id: string;
  title: string;
  completed: boolean;
}

export interface ChecklistState {
  revision: number;
  items: readonly ChecklistItem[];
  done: number;
  total: number;
}

export interface WorkLogEntry {
  id: string;
  startedAt: string;
  endedAt: string;
  seconds: number;
  voided: boolean;
  revision: number;
  actor: ProjectPerson | null;
  mine: boolean;
}

export interface CommentVersion {
  revision: number;
  body: string | null;
  at: string;
  actor: ProjectPerson | null;
}

export interface TaskActivityEntry {
  id: string;
  at: string;
  actor: ProjectPerson | null;
  action: string;
}

// ── PRJ-5 · assignments, allocations, snapshots, documents, health ──────

export interface MemberAssignment {
  id: string;
  person: ProjectPerson | null;
  accessId: string;
  target: { kind: "PHASE" | "SECTION" | "MILESTONE"; id: string; name: string };
  revision: number;
  revokedAt: string | null;
}

export interface WorkAllocation {
  id: string;
  taskId: string;
  assignmentId: string;
  person: ProjectPerson | null;
  date: string;
  plannedMinutes: number;
  revision: number;
}

export interface ReportFigures {
  fromAt: string;
  toAt: string;
  asOf: string;
  taskCount: number;
  statusCounts: Record<"OPEN" | "IN_PROGRESS" | "DONE" | "CANCELED", number>;
  completedInWindow: number;
  overdueTaskCount: number;
  estimatedMinutes: number;
  unknownEstimates: number;
  recordedSeconds: number;
  openRiskCount: number;
  openIssueCount: number;
}

export interface ReportSnapshot {
  id: string;
  createdAt: string;
  report: ReportFigures;
}

export interface ProjectDocument {
  id: string;
  title: string;
  body: string;
  revision: number;
  createdAt: string;
  retired: boolean;
}

export interface DocumentVersion {
  version: number;
  title: string;
  body: string;
  at: string;
  actor: ProjectPerson | null;
}

export interface ProjectHealth {
  state: "ON_TRACK" | "AT_RISK" | "OFF_TRACK" | "UNKNOWN";
  advisory: boolean;
  asOf: string;
  reasons: readonly string[];
  eligibleTasks: number;
  completedTasks: number;
  overdueTasks: number;
  blockedTasks: number;
  progressPercent: number | null;
  endDate: string | null;
}

export interface ScopeHistoryEntry {
  id: string;
  at: string;
  actor: ProjectPerson | null;
  action: string;
  kind: string;
  entityType: string;
  entityId: string;
}

export interface WorkloadRow {
  person: ProjectPerson | null;
  accessId: string;
  date: string;
  /** null = the server does not know the member's capacity (never 0). */
  capacityMinutes: number | null;
  allocatedMinutes: number;
  overbookedMinutes: number | null;
  taskCount: number;
  estimatedMinutes: number;
  unknownEstimates: number;
}

export interface ProjectWorkRepository {
  // PRJ-2
  workflowOf(projectId: string, taskId: string): Promise<TaskWorkflowState>;
  /** Binds the task to the project's current published version at its initial state (never silently migrates others). */
  bindToLatest(projectId: string, taskId: string): Promise<TaskWorkflowState>;
  decideApproval(projectId: string, taskId: string, approvalId: string, decision: "approve" | "reject"): Promise<TaskWorkflowState>;
  history(projectId: string, taskId: string): Promise<readonly MetadataEntry[]>;
  // PRJ-3
  fields(projectId: string, taskId: string): Promise<TaskFields>;
  setFieldValue(projectId: string, taskId: string, fieldId: string, value: TaskFieldValue["value"]): Promise<TaskFields>;
  searchByField(projectId: string, input: { fieldId: string; operator: FieldSearchOperator; value: string | boolean }): Promise<readonly FieldSearchHit[]>;
  checklist(projectId: string, taskId: string): Promise<ChecklistState>;
  addChecklistItem(projectId: string, taskId: string, title: string): Promise<ChecklistState>;
  updateChecklistItem(projectId: string, taskId: string, itemId: string, patch: { title?: string; completed?: boolean }): Promise<ChecklistState>;
  removeChecklistItem(projectId: string, taskId: string, itemId: string): Promise<ChecklistState>;
  workLogs(projectId: string, taskId: string): Promise<readonly WorkLogEntry[]>;
  addWorkLog(projectId: string, taskId: string, input: { startedAt: string; endedAt: string }): Promise<readonly WorkLogEntry[]>;
  voidWorkLog(projectId: string, taskId: string, logId: string): Promise<readonly WorkLogEntry[]>;
  editComment(projectId: string, taskId: string, commentId: string, body: string): Promise<void>;
  deleteComment(projectId: string, taskId: string, commentId: string): Promise<void>;
  commentHistory(projectId: string, taskId: string, commentId: string): Promise<readonly CommentVersion[]>;
  activity(projectId: string, taskId: string): Promise<readonly TaskActivityEntry[]>;
  linkGoal(projectId: string, goalId: string, taskId: string): Promise<void>;
  // PRJ-4 (register items)
  createRegisterItem(projectId: string, input: { kind: "RISK" | "ISSUE"; title: string; description: string; severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"; mitigation: string; /** 0-100, required for a risk, absent for an issue. */ probability: number | null }): Promise<string>;
  deleteRegisterItem(projectId: string, itemId: string): Promise<void>;
  addRegisterChecklistItem(projectId: string, itemId: string, title: string): Promise<void>;
  removeRegisterChecklistItem(projectId: string, itemId: string, checklistId: string): Promise<void>;
  // PRJ-5
  memberAssignments(projectId: string): Promise<readonly MemberAssignment[]>;
  assignMember(projectId: string, input: { accessId: string; target: { kind: "PHASE" | "SECTION" | "MILESTONE"; id: string } }): Promise<readonly MemberAssignment[]>;
  revokeMemberAssignment(projectId: string, assignmentId: string): Promise<readonly MemberAssignment[]>;
  allocations(projectId: string, range: { from: string; to: string }): Promise<readonly WorkAllocation[]>;
  /** The member must hold a live assignment on the task (the server checks); `id` present = change that day's record. */
  saveAllocation(projectId: string, input: { id?: string; taskId: string; accessId: string; date: string; plannedMinutes: number }): Promise<void>;
  workload(projectId: string, range: { from: string; to: string }): Promise<readonly WorkloadRow[] | null>;
  snapshots(projectId: string): Promise<readonly ReportSnapshot[]>;
  createSnapshot(projectId: string, window: { fromAt: string; toAt: string }): Promise<ReportSnapshot>;
  documents(projectId: string): Promise<readonly ProjectDocument[]>;
  /** The page as the server holds it now (its current revision), for opening a document. */
  document(projectId: string, documentId: string): Promise<ProjectDocument>;
  createDocument(projectId: string, input: { title: string; body: string }): Promise<ProjectDocument>;
  saveDocument(projectId: string, documentId: string, input: { title: string; body: string }, revision: number): Promise<ProjectDocument>;
  retireDocument(projectId: string, documentId: string, revision: number): Promise<void>;
  documentVersions(projectId: string, documentId: string): Promise<readonly DocumentVersion[]>;
  health(projectId: string): Promise<ProjectHealth | null>;
  scopeHistory(projectId: string): Promise<readonly ScopeHistoryEntry[]>;
}
