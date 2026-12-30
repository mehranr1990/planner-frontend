import type { CalendarSystem } from "@/lib/dates/format";
import { RepositoryError } from "./repositories";
import type {
  DeclineReason,
  InviteRole,
  PendingInvite,
  ProjectTemplate,
  DependencyType,
  ProjectTaskDetail,
  TaskComment,
  TaskDependency,
  MyProjectWork,
  MilestoneRow,
  AssigneeOverlap,
  BusySlot,
  ProjectCalendarItem,
  PhaseRow,
  ScheduleChange,
  ScheduleGraph,
  ScheduleLink,
  ScheduleMode,
  ScheduleMove,
  SchedulePreview,
  ProjectAccess,
  ProjectActivity,
  ProjectKpis,
  ProjectMilestone,
  ProjectPerson,
  ProjectPhase,
  ProjectPriority,
  ProjectRisk,
  GuestGrant,
  ProjectMember,
  FileFolder,
  FileLibrary,
  FileRemoval,
  FileServerConfig,
  ProjectFile,
  RiskCloseReason,
  RiskHistoryEntry,
  RiskProbability,
  RiskSeverity,
  RiskStatus,
  ProjectTask,
  ProjectWorkflow,
  WorkloadEntry,
  WorkloadGrid,
  WorkloadPeriodUnit,
  AnalyticsRange,
  AnalyticsSummary,
  CustomField,
  ImportDryRun,
  ImportInspection,
  ImportResult,
  ImportTarget,
  OwnershipTransfer,
  ProjectAccessSettings,
  ProjectRolePolicy,
  ProjectGeneralPatch,
  WorkflowDraft,
  WorkflowMigrationPreview,
  ProjectDirectory,
  ProjectHealth,
  ProjectManualStatus,
  ProjectCapacityDay,
  ProjectCapacityTemplate,
  ProjectMemberCapacity,
  ProjectInvitation,
  ProjectRole,
  ProjectSummary,
} from "./project-domain";

/*
 * Projects (Phase 2) repository interfaces. Backend Phase 2 is not built:
 * only mock adapters implement these (src/data/mock/mock-projects.ts); never
 * add an API adapter with guessed endpoints. Errors use RepositoryError.
 */

export interface ProjectAccessOptions {
  /**
   * Demo harness only (SH-02 demo-state switch): answer as if the current
   * user held this role. Mock adapters honour it; a live adapter ignores it.
   */
  previewRole?: ProjectRole;
  /** Demo harness only: answer as if the project were archived. */
  previewArchived?: boolean;
}

export interface ProjectStatusInput {
  health: ProjectHealth;
  note: string;
}

export interface ProjectRepository {
  /** Projects the user can see, server counts per filter, and the recent list. */
  listAccessible(): Promise<ProjectDirectory>;
  /** One project with the user's capabilities, or an access answer (not available / invite / revoked). */
  access(id: string, options?: ProjectAccessOptions): Promise<ProjectAccess>;
  /** Manager+: status chip + short note (D9). */
  setStatus(id: string, input: ProjectStatusInput): Promise<ProjectSummary>;
  /** Work-manage: the manual project status (independent of progress and lifecycle). */
  setManualStatus(id: string, status: ProjectManualStatus): Promise<ProjectSummary>;
  /** PJ-01 status-card KPIs (server counts). */
  summary(id: string): Promise<ProjectKpis>;
  /** Owner/Admin: archived → active. */
  restore(id: string): Promise<ProjectSummary>;
}

export interface InvitationRepository {
  /** Pending invitations for the current user (public-safe preview only). */
  listMine(): Promise<readonly ProjectInvitation[]>;
  /** Accepts and returns the project id to open. */
  accept(id: string): Promise<{ projectId: string }>;
  decline(id: string, note?: string): Promise<void>;
}

export interface MilestoneRepository {
  listPhases(projectId: string): Promise<readonly ProjectPhase[]>;
  listMilestones(projectId: string): Promise<readonly ProjectMilestone[]>;
  /** PJ-08: phases with task counts, in project order. */
  phaseRows(projectId: string): Promise<readonly PhaseRow[]>;
  /** PJ-08: milestones with the server-computed status and linked-task counts. */
  milestoneRows(projectId: string): Promise<readonly MilestoneRow[]>;
  /** Manager+: new phase order (all phase ids). */
  reorderPhases(projectId: string, phaseIds: readonly string[]): Promise<readonly ProjectPhase[]>;
  /** Manager+: rename (dates change through ScheduleRepository). Rejects "conflict" on a stale revision. */
  updateMilestone(projectId: string, milestoneId: string, patch: MilestonePatch, revision: number): Promise<ProjectMilestone>;
  /** PRJ-1 · Manager+: a new phase appended last, with a default section so tasks can be created in it at once. */
  createPhase(projectId: string, input: PhaseInput): Promise<ProjectPhase>;
  /** PRJ-1 · Manager+: rename and/or new dates (end on or after start). */
  updatePhase(projectId: string, phaseId: string, patch: Partial<PhaseInput>): Promise<ProjectPhase>;
  /** PRJ-1 · Owner/Admin: rejects "conflict" (reason "in-use") while tasks or milestones still reference the phase. */
  deletePhase(projectId: string, phaseId: string): Promise<void>;
  /** PRJ-1 · Manager+: a milestone, optionally under a phase and with a target day. */
  createMilestone(projectId: string, input: { title: string; phaseId: string | null; due: string | null }): Promise<ProjectMilestone>;
  /** PRJ-1 · Manager+: rejects "conflict" (reason "in-use") while tasks still link to it. */
  deleteMilestone(projectId: string, milestoneId: string): Promise<void>;
}

/** A phase's editable fields; dates are "YYYY-MM-DD" or null (no date). */
export interface PhaseInput {
  name: string;
  start: string | null;
  end: string | null;
}

/** Milestone edits: rename, target day, reached (done) / reopened. */
export interface MilestonePatch {
  title?: string;
  due?: string | null;
  done?: boolean;
}

export interface ProjectCalendarRepository {
  /** Task due dates, milestones and project events between two days (inclusive). No other sources. */
  range(projectId: string, from: string, to: string, options?: ProjectAccessOptions): Promise<readonly ProjectCalendarItem[]>;
  /** The current user's own busy blocks only, untitled (A07 projection). */
  myBusy(from: string, to: string): Promise<readonly BusySlot[]>;
}

export interface ScheduleRepository {
  /** Dated tasks, milestones and their dependency links. */
  graph(projectId: string): Promise<ScheduleGraph>;
  /** What a date change would do (nothing is saved). */
  preview(projectId: string, change: ScheduleChange, mode: ScheduleMode): Promise<SchedulePreview>;
  /**
   * One request for every move of a preview, each with its expected revision.
   * All or nothing: a stale revision rejects with "conflict"; the cascade
   * needs Manager+ ("forbidden").
   */
  apply(projectId: string, moves: readonly ScheduleMove[]): Promise<void>;
  /** Overlapping open assignments per person (derived by the server). */
  overlaps(projectId: string): Promise<readonly AssigneeOverlap[]>;
  /** Longest dependency chain to the final milestone (item ids, in order). */
  criticalPath(projectId: string): Promise<readonly string[]>;
  /**
   * Manager+: "successor depends on predecessor". Rejects "invalid" with
   * message "cycle" when the predecessor already depends on the successor,
   * "duplicate" for an existing pair, "forbidden" without the right.
   */
  addLink(projectId: string, input: Omit<ScheduleLink, "id">): Promise<ScheduleLink>;
  updateLink(projectId: string, linkId: string, patch: Pick<ScheduleLink, "type" | "lagDays">): Promise<ScheduleLink>;
  removeLink(projectId: string, linkId: string): Promise<void>;
}

export interface WorkflowRepository {
  /** The published workflow version tasks are on (D16), transitions for my role. */
  published(projectId: string): Promise<ProjectWorkflow>;
}

export interface ActivityRepository {
  list(projectId: string, options?: { limit?: number }): Promise<readonly ProjectActivity[]>;
}

export interface RiskPatch {
  title?: string;
  severity?: RiskSeverity;
  probability?: RiskProbability;
  /** Exact 0–100 integer (live register); sent unchanged. */
  probabilityPercent?: number;
  status?: Exclude<RiskStatus, "closed">;
  ownerId?: string;
  mitigation?: string;
}

export interface RiskRepository {
  /**
   * The register. `kind` filters risks / issues; a risk that became an issue
   * leaves the risk list (the issue links back). `open` filters by status.
   */
  list(projectId: string, options?: { open?: boolean; kind?: ProjectRisk["kind"] }): Promise<readonly ProjectRisk[]>;
  /** The open risk linked to a milestone, if any. */
  byMilestone(projectId: string, milestoneId: string): Promise<ProjectRisk | null>;
  get(projectId: string, riskId: string): Promise<ProjectRisk>;
  history(projectId: string, riskId: string): Promise<readonly RiskHistoryEntry[]>;
  comments(projectId: string, riskId: string): Promise<readonly TaskComment[]>;
  addComment(projectId: string, riskId: string, body: string): Promise<TaskComment>;
  /** If-Match: rejects "conflict" when `revision` is stale. */
  update(projectId: string, riskId: string, patch: RiskPatch, revision: number): Promise<ProjectRisk>;
  setChecklistItem(
    projectId: string,
    riskId: string,
    itemId: string,
    patch: { done?: boolean; taskId?: string },
    revision: number,
  ): Promise<ProjectRisk>;
  /** Close a risk with a reason (optional note). */
  close(projectId: string, riskId: string, input: { reason: RiskCloseReason; note?: string }, revision: number): Promise<ProjectRisk>;
  /** Resolve an issue (resolution note required, else "invalid"). */
  resolve(projectId: string, riskId: string, resolution: string, revision: number): Promise<ProjectRisk>;
  /** Creates the issue (same title / severity, links back) and closes the risk as "became-issue"; returns the issue. */
  convert(projectId: string, riskId: string, revision: number): Promise<ProjectRisk>;
}

export interface FileUploadInput {
  name: string;
  sizeBytes: number;
  folderId: string | null;
  /** Same name as an existing file: upload as its next version. */
  asNewVersionOf?: string;
  /** The bytes (live adapters stream them; the mock ignores them). */
  file?: Blob;
  /** A new file of a goal or a document (only where `FileRepository.recordTargets`). */
  target?: ProjectFile["target"];
}

/** PJ-10 (D14): one folder level, versions by re-upload, scan before download, limits from the server. */
export interface FileRepository {
  /** `upload` can name a goal or a document, and listed files say which they belong to. */
  readonly recordTargets?: true;
  /** Guests get only guest-shared folders and files linked to their tasks. */
  list(projectId: string, options?: ProjectAccessOptions): Promise<FileLibrary>;
  /** Technical limits from the server (never hard-coded in the UI). */
  config(projectId: string): Promise<FileServerConfig>;
  /** Starts the signed upload; blocked at once when the type / size is not allowed. */
  upload(projectId: string, input: FileUploadInput): Promise<ProjectFile>;
  cancel(projectId: string, fileId: string): Promise<void>;
  retry(projectId: string, fileId: string): Promise<ProjectFile>;
  /** Restoring an older version creates a new version. */
  restoreVersion(projectId: string, fileId: string, version: number): Promise<ProjectFile>;
  /** Rejects "invalid" until the file is scanned and ready. */
  download(projectId: string, fileId: string): Promise<Blob>;
  /** Accepted delete: durable at once; the result carries the server Undo deadline (no recycle bin). */
  remove(projectId: string, fileId: string): Promise<FileRemoval>;
  /** Undo inside the served window; rejects "conflict" once the window has ended. */
  undoRemove(projectId: string, removal: FileRemoval): Promise<void>;
  createFolder(projectId: string, name: string): Promise<FileFolder>;
  renameFolder(projectId: string, folderId: string, name: string): Promise<void>;
  /** Only an empty folder; the server refuses otherwise ("conflict"). */
  removeFolder(projectId: string, folderId: string): Promise<void>;
  moveFile(projectId: string, fileId: string, folderId: string | null): Promise<void>;
  /** Team files only (the server names project files by their version). */
  renameFile?(projectId: string, fileId: string, name: string): Promise<void>;
}

/**
 * PJ-13 membership. Role changes apply at once (the UI offers Undo by
 * setting the previous role back). The Owner is changed only by transfer:
 * setRole / remove on the Owner reject "invalid" ("last-owner").
 */
export interface MemberRepository {
  list(projectId: string): Promise<readonly ProjectMember[]>;
  setRole(projectId: string, personId: string, role: Exclude<ProjectRole, "owner" | "guest">): Promise<ProjectMember>;
  /** What removing someone does: their open tasks become Unassigned. */
  removalPreview(projectId: string, personId: string): Promise<{ openTasks: number }>;
  remove(projectId: string, personId: string): Promise<void>;
  /** The current user leaves (same task rule); the project leaves their directory. */
  leave(projectId: string): Promise<void>;
  setCapacity(projectId: string, personId: string, hours: number | null): Promise<ProjectMember>;
}

/** PJ-13 guest task grants (verified external collaborators). */
export interface GrantRepository {
  list(projectId: string): Promise<readonly GuestGrant[]>;
  set(projectId: string, grant: GuestGrant): Promise<GuestGrant>;
}

/** PJ-12 reports; the mock computes them from the task store. */
export interface ReportRepository {
  summary(
    projectId: string,
    range: { range: AnalyticsRange; weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6 },
    options?: ProjectAccessOptions,
  ): Promise<AnalyticsSummary>;
  /**
   * SEC-7: the project's task export, generated by the server under its own
   * record / byte limits and `export.visible` (403 without it; 413 over the limit).
   */
  exportTasks(projectId: string, format: ProjectExportFormat): Promise<Blob>;
}

export type ProjectExportFormat = "csv" | "json";

/** PJ-14 Workflow (D16): edit a draft; Publish shows the migration preview and needs a target for removed statuses. */
export interface WorkflowDraftRepository {
  draft(projectId: string): Promise<WorkflowDraft | null>;
  /** Creates the draft from the published version when none exists. */
  saveDraft(projectId: string, input: Pick<WorkflowDraft, "statuses" | "transitions" | "approvals">): Promise<WorkflowDraft>;
  discardDraft(projectId: string): Promise<void>;
  previewPublish(projectId: string): Promise<WorkflowMigrationPreview>;
  /** `mapping`: removed status id → kept status id (required for every removed status with tasks, unless `keepsTasksOnPublish`). */
  publish(projectId: string, mapping: Readonly<Record<string, string>>): Promise<ProjectWorkflow>;
  /** Live (ADR 0053): publishing never moves tasks; they keep their current version and status, so no mapping is asked. */
  readonly keepsTasksOnPublish?: boolean;
}

/** PJ-14 Fields: per project; the type can't change once values exist ("invalid" "type-locked"). */
export interface FieldRepository {
  list(projectId: string): Promise<readonly CustomField[]>;
  /** Saves the whole list (Fields dirty bar); new fields have no id yet. */
  save(projectId: string, fields: readonly (Omit<CustomField, "id" | "valueCount"> & { id?: string })[]): Promise<readonly CustomField[]>;
  remove(projectId: string, fieldId: string): Promise<void>;
}

/** PJ-14 Import: CSV only; the mock parses locally. Dry run changes nothing. */
export interface ImportRepository {
  /** Server config: Undo window (DECISIONS proposed 10 minutes, shown on the board). */
  config(projectId: string): Promise<{ undoMinutes: number }>;
  inspect(projectId: string, csv: string): Promise<ImportInspection>;
  dryRun(projectId: string, csv: string, mapping: Readonly<Record<ImportTarget, number | null>>): Promise<ImportDryRun>;
  commit(projectId: string, csv: string, mapping: Readonly<Record<ImportTarget, number | null>>): Promise<ImportResult>;
  undo(projectId: string, batchId: string): Promise<void>;
}

/** PJ-14 General, Access and Lifecycle. Reauth = the password (mock rejects empty and "wrong"). */
export interface ProjectSettingsRepository {
  update(projectId: string, patch: ProjectGeneralPatch): Promise<ProjectSummary>;
  access(projectId: string): Promise<ProjectAccessSettings>;
  setAccess(projectId: string, patch: Partial<ProjectAccessSettings>): Promise<ProjectAccessSettings>;
  /**
   * Live only: the access policy as role defaults (the toggles above are not served there).
   * Publishing needs the version the user saw (If-Match); a stale one rejects "conflict".
   */
  rolePolicy?(projectId: string): Promise<ProjectRolePolicy>;
  setRolePolicy?(projectId: string, roleDefaults: ProjectRolePolicy["roleDefaults"], version: number): Promise<ProjectRolePolicy>;
  saveTemplate(projectId: string): Promise<{ name: string }>;
  archive(projectId: string): Promise<ProjectSummary>;
  transfer(projectId: string): Promise<OwnershipTransfer | null>;
  requestTransfer(projectId: string, personId: string): Promise<OwnershipTransfer>;
  cancelTransfer(projectId: string): Promise<void>;
  /** After the successor accepted: the owner confirms with the password; they become Admin. */
  confirmTransfer(projectId: string, password: string): Promise<void>;
  /** Owner: type the project name + password. */
  remove(projectId: string, confirm: { name: string; password: string }): Promise<void>;
}

export interface WorkloadRepository {
  /** This week's estimates per member (D13); empty without the capability. */
  week(projectId: string): Promise<readonly WorkloadEntry[]>;
  /**
   * PJ-11 grid from the week containing `from`, `weeks` columns. Manager+ get
   * every member; a Member gets only their own row (no Unassigned row).
   */
  byWeek(projectId: string, range: { from: string; weeks: number }, options?: ProjectAccessOptions): Promise<WorkloadGrid>;
  /**
   * Same grid by Iran weeks or by calendar months (`calendar` = the user's
   * setting: Jalali months in Shamsi, Gregorian otherwise), `count` columns
   * from the period containing `from`.
   */
  byPeriod(
    projectId: string,
    range: { from: string; unit: WorkloadPeriodUnit; count: number; calendar: CalendarSystem },
    options?: ProjectAccessOptions,
  ): Promise<WorkloadGrid>;
}

/** Per-member weekday capacity overrides and the resolved daily capacity (advisory; never blocks assignment). */
export interface ProjectCapacityRepository {
  template(projectId: string, personId: string): Promise<ProjectMemberCapacity>;
  /** template null removes the override. A stale revision rejects "conflict". */
  saveTemplate(projectId: string, current: ProjectMemberCapacity, template: ProjectCapacityTemplate | null): Promise<ProjectMemberCapacity>;
  /** Every day from `from` (inclusive) to `to` (exclusive) in `timezone`. */
  effective(projectId: string, personId: string, range: { from: string; to: string; timezone: string }): Promise<readonly ProjectCapacityDay[]>;
}

export interface AssignmentDeclineInput {
  reason: DeclineReason;
  note?: string;
  /** If-Match: the task revision the user saw. */
  revision: number;
}

export interface AssignmentRepository {
  /** My pending assignments and accepted open tasks in one project. */
  listMine(projectId: string): Promise<MyProjectWork>;
  accept(projectId: string, taskId: string, revision: number): Promise<ProjectTask>;
  decline(projectId: string, taskId: string, input: AssignmentDeclineInput): Promise<ProjectTask>;
  /** Undo of Accept: back to pending (the projection leaves Personal). */
  revertAccept(projectId: string, taskId: string, revision: number): Promise<ProjectTask>;
  /** Manager+: nudge a pending assignee. */
  remind(projectId: string, taskId: string): Promise<void>;
}

/** The Projects part of the `Repositories` aggregate (mock adapters only). */
export interface ProjectRepositories {
  projects: ProjectRepository;
  invitations: InvitationRepository;
  milestones: MilestoneRepository;
  workflows: WorkflowRepository;
  activity: ActivityRepository;
  risks: RiskRepository;
  files: FileRepository;
  members: MemberRepository;
  grants: GrantRepository;
  reports: ReportRepository;
  workflowDrafts: WorkflowDraftRepository;
  fields: FieldRepository;
  imports: ImportRepository;
  settings: ProjectSettingsRepository;
  workload: WorkloadRepository;
  capacity: ProjectCapacityRepository;
  assignments: AssignmentRepository;
  projectTasks: ProjectTaskRepository;
  taskDetails: TaskDetailRepository;
  comments: CommentRepository;
  dependencies: DependencyRepository;
  projectCreate: ProjectCreateRepository;
  memberInvites: MemberInviteRepository;
  reassign: ReassignRepository;
  schedule: ScheduleRepository;
  calendar: ProjectCalendarRepository;
}

// ── Project tasks (PJ-02) ────────────────────────────────────────────────

export type ProjectTaskView = "all" | "mine" | "unassigned" | "overdue" | "completed";

export interface ProjectTaskFilters {
  statusIds?: readonly string[];
  assigneeIds?: readonly string[];
  priorities?: readonly ProjectPriority[];
  milestoneIds?: readonly string[];
}

export interface ProjectTaskQuery {
  view?: ProjectTaskView;
  filters?: ProjectTaskFilters;
  search?: string;
}

export interface ProjectTaskList {
  tasks: readonly ProjectTask[];
  /** Server counts per view pill (after filters and search, only what the user can see). */
  counts: Readonly<Record<ProjectTaskView, number>>;
}

export interface NewProjectTaskInput {
  title: string;
  phaseId: string;
  assigneeId?: string;
  priority?: ProjectPriority;
  due?: string;
  estimateHours?: number;
}

export interface ProjectTaskPatch {
  title?: string;
  statusId?: string;
  phaseId?: string;
  milestoneId?: string | null;
  priority?: ProjectPriority;
  due?: string | null;
  /** PRJ-1 · planned start day (with `due` it is one schedule write; a start after the due day is refused). */
  start?: string | null;
  estimateHours?: number | null;
  /** Replaces the assignees; new people get a pending assignment. */
  assigneeIds?: readonly string[];
}

export interface BulkUpdateResult {
  updated: readonly ProjectTask[];
  /** Tasks the user cannot change with this patch (nothing applied to them). */
  failedIds: readonly string[];
}

export interface ProjectTaskRepository {
  list(projectId: string, query?: ProjectTaskQuery, options?: ProjectAccessOptions): Promise<ProjectTaskList>;
  get(projectId: string, taskId: string, options?: ProjectAccessOptions): Promise<ProjectTask>;
  /** People who can hold tasks in the project (assignee picker, @mentions). */
  members(projectId: string): Promise<readonly ProjectPerson[]>;
  create(projectId: string, input: NewProjectTaskInput): Promise<ProjectTask>;
  /** If-Match: rejects with code "conflict" when `revision` is stale. */
  update(projectId: string, taskId: string, patch: ProjectTaskPatch, revision: number): Promise<ProjectTask>;
  /** All-or-nothing per task: tasks the user cannot change come back in failedIds. */
  bulkUpdate(projectId: string, taskIds: readonly string[], patch: ProjectTaskPatch): Promise<BulkUpdateResult>;
  remove(projectId: string, taskIds: readonly string[]): Promise<void>;
  /**
   * Board drop = workflow transition with If-Match. Rejects "conflict" (stale
   * revision), "forbidden" (not your card / role), or "invalid" with message
   * "transition" (not allowed by the workflow) or "wip-limit" (over the
   * status limit without `exceedWip`, or without the capability).
   */
  transition(
    projectId: string,
    taskId: string,
    toStatusId: string,
    revision: number,
    options?: { exceedWip?: boolean },
  ): Promise<ProjectTask>;
  /** Manager+: per-project manual order of these tasks (board column order). */
  reorder(projectId: string, orderedIds: readonly string[]): Promise<void>;
  /** Tasks per status id among the tasks the user can see (Flow counts). */
  countByStatus(projectId: string, options?: ProjectAccessOptions): Promise<Readonly<Record<string, number>>>;
}

// ── Task detail (PJ-15) ──────────────────────────────────────────────────

export interface TaskDetailRepository {
  get(projectId: string, taskId: string, options?: ProjectAccessOptions): Promise<ProjectTaskDetail>;
  toggleSubtask(projectId: string, taskId: string, subtaskId: string): Promise<ProjectTaskDetail>;
  /** PRJ-1 · a child task of `taskId` (a task created with `parentTaskId`); the parent keeps its own phase. */
  addSubtask(projectId: string, taskId: string, title: string): Promise<ProjectTaskDetail>;
  /** PRJ-1 · the child stays a task of its own, no longer under the parent. */
  detachSubtask(projectId: string, taskId: string, subtaskId: string): Promise<ProjectTaskDetail>;
  /** My own projection setting (never visible to the project). */
  setShowInCalendar(projectId: string, taskId: string, on: boolean): Promise<ProjectTaskDetail>;
  /** A READY file attached to this task, through the task's own content route (scan and authorisation are the server's). */
  downloadFile(projectId: string, taskId: string, fileId: string): Promise<Blob>;
}

export interface CommentRepository {
  add(projectId: string, taskId: string, body: string): Promise<TaskComment>;
}

export interface DependencyRepository {
  /** Rejects with code "invalid" + message "cycle" when it would create a loop. */
  add(projectId: string, taskId: string, input: { predecessorId: string; type: DependencyType; lagDays: number }): Promise<TaskDependency>;
  remove(projectId: string, taskId: string, dependencyId: string): Promise<void>;
}

// ── Sheets (PJ-90) ───────────────────────────────────────────────────────

export interface NewProjectInput {
  name: string;
  /** Project key (task prefix). Rejected with "invalid" + message "key-format" / "key-taken". */
  key: string;
  description?: string;
  startDate: string;
  endDate: string;
  template: ProjectTemplate;
  /**
   * One id per user attempt (the sheet keeps it until a definitive answer): live
   * uses it as the project id and Idempotency-Key, so a resubmit after an
   * unknown outcome (timeout) replays instead of creating a duplicate.
   */
  attemptId?: string;
  /** Teams (Phase 3, TM-06): the owning team when created under it (mock until the backend topology lands). */
  ownerTeamId?: string;
}

/**
 * The project was created, but a later step did not complete: "details" = the
 * key and dates were not saved, "read" = everything was saved but the new
 * project could not be read back. The caller must not create it again.
 */
export class ProjectCreatePartialError extends RepositoryError {
  constructor(
    readonly projectId: string,
    readonly projectName: string,
    readonly stage: "details" | "read",
    readonly cause?: unknown,
  ) {
    super("partial", `project-created-${stage}`);
  }
}

/** Live: the server catalogue (Blank / Kanban / Scrum), team owner allowed, no Undo (deletion needs the password). */
export interface ProjectCreateLimits {
  templates: readonly ProjectTemplate[];
  teamOwner: boolean;
  discard: boolean;
}

export interface ProjectCreateRepository {
  /** Independent project owned by the current user (no Team/Company association in P2). */
  create(input: NewProjectInput): Promise<ProjectSummary>;
  /** Uniqueness check for a project key (mock now; the backend stays authoritative). */
  isKeyAvailable(key: string): Promise<boolean>;
  /** What this adapter can create; absent = everything the sheet offers (mock). */
  readonly limits?: ProjectCreateLimits;
  /** Undo of create (Owner, right after creating). */
  discard(projectId: string): Promise<void>;
}

export interface MemberInviteRepository {
  listPending(projectId: string): Promise<readonly PendingInvite[]>;
  /**
   * Sends invitations. The answer never says whether an account exists for
   * an email (verified-only: unknown emails get a sign-up invitation).
   */
  send(projectId: string, emails: readonly string[], role: InviteRole): Promise<readonly PendingInvite[]>;
  resend(projectId: string, inviteId: string): Promise<PendingInvite>;
  cancel(projectId: string, inviteId: string): Promise<void>;
  /** Undo of cancel. */
  restore(projectId: string, invite: PendingInvite): Promise<void>;
}

export interface ReassignInput {
  personId: string;
  note?: string;
}

export interface ReassignRepository {
  /** Manager+: replaces the pending / declined assignee; the new person gets a pending assignment. */
  reassign(projectId: string, taskId: string, input: ReassignInput): Promise<ProjectTask>;
}
