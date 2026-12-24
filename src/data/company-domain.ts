import type { ProjectHealth, ProjectTint } from "./project-domain";
import type { ManualStatus } from "@/components/context/presence-dot";

/*
 * Companies (Phase 4) domain. Backend Phase 4 is not built: the shapes follow
 * design/company (SPEC "Data & backend" tabs) and only the mock adapters
 * produce them. Each company is one custody boundary: nothing here ever
 * references another company or Personal data.
 *
 * Money: one currency per company, exact integer amounts in that currency
 * (never rounded; short forms only in tiles). Days are Gregorian
 * "YYYY-MM-DD" (Jalali is display only), instants ISO strings.
 */

export type CompanyRole = "owner" | "admin" | "manager" | "lead" | "member" | "viewer";
export const companyRoles: readonly CompanyRole[] = ["owner", "admin", "manager", "lead", "member", "viewer"];

/** One currency per company (owner decision); locked after the first approved expense. */
export type CompanyCurrency = "toman" | "rial" | "usd" | "eur";

/** Special grants: explicit, separate from roles, time-limited where sensitive. */
export type CompanyGrantKind = "finance" | "hr" | "security";

export interface CompanyGrant {
  kind: CompanyGrantKind;
  personId: string;
  /** Last day of a time-limited grant; null = until revoked. */
  until: string | null;
}

export type CompanyLifecycle = "active" | "archived";

/** Rail modules inside a company (CS-01 C2). */
export type CompanyModule =
  | "overview"
  | "departments"
  | "people"
  | "work"
  | "goals"
  | "resources"
  | "expenses"
  | "approvals"
  | "budgets"
  | "knowledge"
  | "reports"
  | "settings";

export interface CompanySummary {
  id: string;
  name: string;
  legalName: string;
  initials: string;
  tint: ProjectTint;
  role: CompanyRole;
  /** My primary department (directory line "Member · Design"). */
  departmentId: string | null;
  departmentName: string | null;
  people: number;
  departments: number;
  /** Approvals where I am the current step's reviewer. */
  approvalsForMe: number;
  lifecycle: CompanyLifecycle;
  lifecycleAt: string | null;
  /** Not served by the API: null in live mode (amounts then show without a unit). */
  currency: CompanyCurrency | null;
  /** Locked after the first approved expense (C5). */
  currencyLocked: boolean;
  /** Jalali month (1–12) the fiscal year starts in. */
  fiscalStartMonth: number | null;
  /** Last activity in the company (card "updated 5 min ago"). */
  updatedAt: string;
}

export interface CompanyDirectory {
  companies: CompanySummary[];
  recentIds: string[];
}

/** Live: the recipient list is public-safe (no company, role, department or inviter before accepting) → null. */
export interface CompanyInvitation {
  id: string;
  companyId: string | null;
  companyName: string | null;
  initials: string | null;
  role: CompanyRole | null;
  departmentName: string | null;
  inviterName: string | null;
}

/** What the viewer may do in one company (mock `capabilities`, SPEC permission tables). */
export interface CompanyCapabilities {
  modules: Record<CompanyModule, boolean>;
  /** See every department (Owner / Org Admin); others are department-scoped. */
  allDepartments: boolean;
  /** Departments the viewer manages. */
  managedDepartmentIds: string[];
  budgetCard: boolean;
  export: boolean;
  manageDepartments: boolean;
  /** Move an employee's seat between departments of this company (server checks both departments). */
  transferStaff: boolean;
  overridePolicy: boolean;
  invite: boolean;
  editWorkProfile: boolean;
  requestFileAccess: boolean;
  requestAttach: boolean;
  createWork: boolean;
  seeWorkBudgets: boolean;
  createCompanyGoal: boolean;
  createDepartmentGoal: boolean;
  linkGoalWork: boolean;
  requestResource: boolean;
  manageResources: boolean;
  seeCapacity: boolean;
  createKbPage: boolean;
  manageKb: boolean;
  seeAllExpenses: boolean;
  createExpense: boolean;
  approve: boolean;
  approvalHistoryAll: boolean;
  companyBudgets: boolean;
  requestBudgetChange: boolean;
  settleReimbursements: boolean;
  /** "Not received" with a note (live: the acknowledgement decision has no note → false). */
  reportNotReceived: boolean;
  /** Company-side "recorded in Personal" marker (live: not in the contract → false). */
  recordReimbursementInPersonal: boolean;
  companyReports: boolean;
  departmentReports: boolean;
  auditLog: boolean;
  openSettings: boolean;
  /** Departmental finance and approval-chain settings only (a Dept Manager, in the departments they manage); never the general Company Settings. */
  manageFinanceSettings: boolean;
  /** Archive / restore (Owner and Org Admin, `custody.archive`). */
  lifecycle: boolean;
  /** Permanent delete (dissolve): Owner only (GD-26, `custody.dissolve`). */
  dissolve: boolean;
  grants: CompanyGrantKind[];
}

export type CompanyAccess =
  | { status: "ok"; company: CompanySummary; capabilities: CompanyCapabilities; me: CompanyPersonRef; myDepartmentIds: string[] }
  | { status: "not-available" }
  | { status: "invite-pending"; invitation: CompanyInvitation }
  | { status: "left" };

export interface CompanyPersonRef {
  id: string;
  name: string;
  initials: string;
}

/* ── Overview (CO-01) ─────────────────────────────────────────────── */

export interface PortfolioQuarter {
  label: string;
  onTrack: number;
  active: number;
}

export interface PortfolioSummary {
  quarter: string;
  /** Health split: null when not served (live: no project health aggregate). */
  onTrack: number | null;
  active: number;
  atRisk: number | null;
  offTrack: number | null;
  history: PortfolioQuarter[];
}

export interface CompanyKpis {
  teams: number;
  /** null = not served (live). */
  teamsSentPlan: number | null;
  people: number;
  joinedThisQuarter: number | null;
  onLeave: number | null;
  goalsOnPace: number | null;
  /** null = goals not readable for the viewer. */
  goals: number | null;
  /** Average key-result progress (%), when served instead of "on pace". */
  goalsProgress?: number | null;
  approvalsForMe: number;
  oldestWaitingDays: number | null;
}

export interface DepartmentProgressRow {
  departmentId: string;
  name: string;
  /** null = no measurable tasks / not served. */
  progress: number | null;
  status: ProjectHealth | "watch" | null;
  capacity: number | null;
}

export interface CapacityWatch {
  departmentId: string;
  departmentName: string;
  percent: number;
  /** Jalali month (1–12). */
  month: number;
  overlaps: number;
}

export interface BudgetSummary {
  quarter: string;
  budget: number;
  approved: number;
  committed: number;
  left: number;
  /** null = pending changes not served. */
  pending: number | null;
}

export interface CompanyOverview {
  portfolio: PortfolioSummary;
  kpis: CompanyKpis;
  departments: DepartmentProgressRow[];
  watch: CapacityWatch | null;
  /** null when the viewer may not see budgets. */
  budget: BudgetSummary | null;
}

/* ── Departments & policies (CO-02) ───────────────────────────────── */

export interface Department {
  id: string;
  name: string;
  parentId: string | null;
  managerId: string | null;
  managerName: string | null;
  /** null = the caller may not read that department's members (unknown, never shown as 0). */
  people: number | null;
  /** Not served by the API (null in live mode). */
  teams: string[] | null;
  budget: number | null;
  /** Units are departments with a parent; the tree nests them. */
  kind: "department" | "unit";
}

export type PolicyLevel = "mandatory" | "default" | "optional";

export interface PolicyDefinition {
  id: string;
  name: string;
  value: string;
  level: PolicyLevel;
  security: boolean;
}

export interface EffectivePolicy extends PolicyDefinition {
  /** A Default overridden for this department (reason audited). */
  override: { value: string; reason: string; by: string; at: string } | null;
}

export interface MovePreview {
  departmentId: string;
  newParentId: string | null;
  people: number;
  budget: number;
  teams: number;
}

/* ── People (CO-03) ───────────────────────────────────────────────── */

export type StaffStatus = "active" | "leave" | "left";

export interface WorkProfile {
  id: string;
  name: string;
  initials: string;
  position: string;
  departmentIds: string[];
  departmentNames: string[];
  supervisorId: string | null;
  supervisorName: string | null;
  role: CompanyRole;
  status: StaffStatus;
  manualStatus: ManualStatus | null;
  workingOn: string | null;
  email: string;
  phone: string | null;
  /** null = not served (live). */
  hoursPerWeek: number | null;
  /** Display line, e.g. "Sat – Wed · 9:00 – 17:00" (user content). */
  workHours: string;
  startedOn: string | null;
  location: string;
  /** null = not served (live). */
  equipment: string[] | null;
  bookedPercent: number | null;
  /** Viewer sees only name + department (outside their department scope). */
  limited: boolean;
  /** false = a company member without a staff profile (live): no work-profile fields to edit. */
  hasProfile?: boolean;
}

/** What moving one employee's department seat would affect (server preview). */
export interface DepartmentTransferPreview {
  /** The seat's role in the source department; null = not served. */
  role: CompanyRole | null;
  activeAllocations: number;
  pendingResourceRequests: number;
  pendingExpenseReviews: number;
  /** False while anything above blocks the move, or the seat is a department manager's. */
  allowed: boolean;
}

/* ── Notifications (server-created; read state only) ─────────────── */

export type CompanyNotificationKind = "kb-ack-reminder" | "file-request" | "budget-threshold" | "approval-escalated";

export interface CompanyNotification {
  id: string;
  kind: CompanyNotificationKind;
  /** KB page (document) id, or the employee whose sealed file was requested. */
  subjectId: string;
  createdAt: string;
  read: boolean;
}

/* ── Projects & teams (CO-04) ─────────────────────────────────────── */

export type Custody = "company" | "attached";

export interface CompanyProjectRow {
  id: string;
  name: string;
  initials: string;
  departmentId: string;
  departmentName: string;
  /** null = not served (live: manual project health is not aggregated). */
  health: ProjectHealth | null;
  progress: number | null;
  /** Approved spend vs project budget; null when the viewer may not see budgets. */
  spent: number | null;
  budget: number | null;
  custody: Custody;
  lead: string;
  lifecycle: "active" | "paused";
  nextMilestone: { title: string; due: string } | null;
  openRisks: number;
  /** When an attached project joined the company. */
  attachedAt: string | null;
}

export interface CompanyTeamRow {
  id: string;
  name: string;
  initials: string;
  departmentId: string;
  departmentName: string;
  lead: string;
  people: number;
  /** null = not served (live). */
  planCompletion: number | null;
  custody: Custody;
}

export interface AttachRequest {
  id: string;
  kind: "team" | "project";
  subjectId: string;
  subjectName: string;
  ownerName: string;
  departmentId: string;
  departmentName: string;
  members: number;
  linkedProjects: { id: string; name: string; consent: "pending" | "accepted" | "declined" }[];
  status: "pending" | "accepted" | "declined" | "cancelled";
  /** The association's own stage: proposed -> associated -> attach-pending -> attached (server states PENDING / ASSOCIATED / ATTACH_PENDING / ATTACHED). */
  stage?: "proposed" | "associated" | "attach-pending";
  requestedAt: string;
  /** The viewer is the subject's owner (sees the custody & privacy preview). */
  iAmOwner: boolean;
}

export interface AttachCandidate {
  id: string;
  kind: "team" | "project";
  name: string;
  ownerName: string;
}

/* ── Goals (CO-05) ────────────────────────────────────────────────── */

export type CompanyGoalLevel = "company" | "department";

export interface CompanyKeyResult {
  id: string;
  title: string;
  current: number;
  target: number;
  unit: string;
  source: { kind: "auto"; children: number; onPace: number } | { kind: "manual"; by: string; at: string };
}

export interface CompanyGoalLink {
  id: string;
  kind: "team-goal" | "project";
  name: string;
  progress: number;
  /** Only links the viewer can open are listed. */
  href: string;
}

export interface CompanyGoal {
  id: string;
  level: CompanyGoalLevel;
  parentId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  title: string;
  ownerId: string;
  ownerName: string;
  quarter: string;
  progress: number;
  onPace: boolean;
  keyResults: CompanyKeyResult[];
  links: CompanyGoalLink[];
}

/* ── Resources (CO-06) ────────────────────────────────────────────── */

export type ResourceStatus = "assigned" | "available" | "requested" | "repair" | "retired";

export interface CompanyResource {
  id: string;
  tag: string;
  name: string;
  type: "laptop" | "monitor" | "phone" | "license" | "vehicle" | "other";
  assigneeId: string | null;
  assigneeName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  status: ResourceStatus;
  /** Short status note (user content): "IT shelf", "back 25 Mehr"… */
  note: string | null;
  /** When the current assignment started. */
  since: string | null;
  /** Live: the company-configured resource type title (shown instead of the fixed type label). */
  typeTitle?: string | null;
  /** Busy windows (requests / assignments) used for conflict suggestions. */
  busy: { from: string; to: string }[];
}

/** A choosable resource type: a fixed key (mock) or a company-configured type for the target context (live). */
export interface ResourceTypeOption {
  id: string;
  key: CompanyResource["type"] | null;
  title: string | null;
}

export interface ResourceRequest {
  id: string;
  resourceId: string;
  resourceName: string;
  tag: string;
  requesterId: string;
  requesterName: string;
  departmentName: string;
  from: string;
  to: string;
  reason: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  approvalId: string | null;
  createdAt: string;
}

export interface CompanyRoom {
  id: string;
  name: string;
  seats: number;
  floor: string;
  bookings: { id: string; from: string; to: string; title: string | null; mine: boolean }[];
}

export interface CapacityHeat {
  /** Jalali months (1–12). */
  months: number[];
  rows: { departmentId: string; name: string; values: number[] }[];
}

/* ── Knowledge (CO-07) ────────────────────────────────────────────── */

export interface KbFolder {
  id: string;
  name: string;
  parentId: string | null;
  restricted: boolean;
  pages: number;
}

export interface KbPageSummary {
  id: string;
  folderId: string;
  title: string;
  version: number;
  updatedAt: string;
  updatedBy: string;
  ackRequired: boolean;
  acknowledged: boolean;
}

export interface KbVersion {
  version: number;
  at: string;
  by: string;
  note: string;
}

export interface KbPage extends KbPageSummary {
  body: string;
  versions: KbVersion[];
  files: { id: string; name: string; size: string }[];
  ackCount: number;
  audience: number;
  canEdit: boolean;
  remindedVersion: number | null;
}

export interface KbSearchHit {
  id: string;
  kind: "page" | "file";
  title: string;
  folderName: string;
  pageId: string;
  snippet: string;
}

/* ── Expenses (CO-08) ─────────────────────────────────────────────── */

export type ExpenseStatus = "draft" | "pending" | "approved" | "rejected" | "changes" | "withdrawn";
export type ExpensePayer = "me" | "card";
/** The category's identifier: a served finance category id in live mode (its title is `Expense.categoryName`); the fixed demo keys in mock mode. */
export type ExpenseCategory = string;

export interface Expense {
  id: string;
  title: string;
  amount: number;
  date: string;
  category: ExpenseCategory;
  /** The served category title (live); null in mock mode, where `category` is a translated demo key. */
  categoryName?: string | null;
  departmentId: string;
  departmentName: string;
  projectId: string | null;
  projectName: string | null;
  payer: ExpensePayer;
  receipt: { name: string; file?: Blob; id?: string } | null;
  /** false = the list did not read the receipt (the Backend limits that read per user); open the expense to read it. */
  receiptLoaded?: boolean;
  /** Original, or a correction / reversal revision of an approved expense (live). */
  kind?: "original" | "correction" | "reversal";
  /** The ledger outcome of the expense (live): an approved expense stays approved while a correction or reversal is being approved. */
  ledger?: "pending" | "approved" | "reversed";
  /** The named reviewer of a legacy (direct) submission; null on a chain approval. */
  reviewer?: { accessId: string; name: string } | null;
  /** The caller is the named reviewer of a submitted legacy request that is not under a chain. */
  reviewerIsMe?: boolean;
  authorId: string;
  authorName: string;
  status: ExpenseStatus;
  /** Current step (1-based) while pending. */
  step: number | null;
  approvalId: string | null;
  revision: number;
  changesNote: { by: string; text: string } | null;
  createdAt: string;
}

export interface ExpenseInput {
  title: string;
  amount: number;
  date: string;
  category: ExpenseCategory;
  departmentId: string;
  projectId: string | null;
  payer: ExpensePayer;
  /** `file` = the picked bytes (uploaded in live mode); absent for an already stored receipt. */
  receipt: { name: string; file?: Blob; id?: string } | null;
}

/* ── P06-A: finance configuration, person-based chains, policies, delegations ── */

export interface FinanceCategory {
  id: string;
  title: string;
  archived: boolean;
  /** null = the company root context. */
  departmentId: string | null;
  revision: number;
}

export interface ProjectReference {
  id: string;
  projectId: string | null;
  projectName: string;
  departmentId: string | null;
}

/** A named person with the seat generation the server requires on every approver reference. */
export interface FinancePerson {
  accessId: string;
  generation: number;
  name: string;
}

export type FinanceKind = "expense" | "reimbursement" | "budget";

export interface FinanceChainStep {
  id: string;
  label: string;
  primary: FinancePerson;
  alternate: FinancePerson | null;
}

/** One version of a person-based approval chain (a workflow's version). */
export interface FinanceChain {
  /** The version id. */
  id: string;
  workflowId: string;
  kind: FinanceKind;
  title: string;
  version: number;
  status: "draft" | "published" | "archived";
  steps: FinanceChainStep[];
  departmentId: string | null;
  revision: number;
}

export interface ApprovalPolicyTier {
  minimum: number;
  maximum: number | null;
  categoryId: string | null;
  workflowVersionId: string;
  /** Whole hours after which the approval may be escalated; null = never. */
  escalateAfterHours: number | null;
}

export interface ApprovalPolicy {
  id: string;
  kind: FinanceKind;
  status: "draft" | "published" | "archived";
  effectiveFrom: string;
  effectiveUntil: string | null;
  tiers: ApprovalPolicyTier[];
  departmentId: string | null;
  revision: number;
}

export interface ApprovalDelegation {
  id: string;
  delegatorName: string;
  delegate: { accessId: string; name: string };
  workflowVersionId: string;
  validFrom: string;
  expiresAt: string;
  revoked: boolean;
  departmentId: string | null;
  revision: number;
}

export interface ExpenseRevisionRow {
  id: string;
  number: number;
  kind: "original" | "correction" | "reversal";
  state: "draft" | "submitted" | "approved" | "rejected" | "canceled";
  amount: number;
  date: string;
  vendor: string | null;
  categoryName: string | null;
  requesterName: string;
  reviewerName: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  current: boolean;
}

export interface ReviewEventRow {
  id: string;
  at: string;
  action: string;
  reviewerName: string | null;
  reason: string | null;
}

export interface ApprovalActionState {
  approve: boolean;
  reject: boolean;
  escalate: boolean;
  restart: boolean;
}

export interface ApprovalTimelineRow {
  id: string;
  at: string;
  action: string;
  actorName: string | null;
  reviewerName: string | null;
  reason: string | null;
  viaDelegation: boolean;
  resultingStatus: string | null;
}

/** How an expense is sent for approval. The server decides what is allowed; the Client never pre-computes which policy applies. */
export type SubmitRoute = { kind: "policy" } | { kind: "chain"; workflowVersionId: string } | { kind: "reviewer"; accessId: string; generation: number };

/* ── Approvals (CO-09) + chains (CO-14) ───────────────────────────── */

export type ApprovalSubject = "expenses" | "resources" | "headcount" | "budget" | "reimbursements";

export interface ChainStep {
  id: string;
  label: string;
  /** Who decides: a role in the subject's department, or a grant. */
  approver: "dept-manager" | "finance" | "owner" | "hr" | "admin";
  /** Step applies only above this amount (null = always). */
  minAmount: number | null;
  escalateAfterDays: number;
  escalateTo: "admin" | "owner";
}

export interface ApprovalChain {
  id: string;
  subject: ApprovalSubject;
  version: number;
  status: "published" | "draft";
  steps: ChainStep[];
  publishedAt: string | null;
}

export type ApprovalDecisionKind = "approved" | "rejected" | "changes";

export interface ApprovalStepState {
  stepId: string;
  /** Empty when the step is decided by roles (see `roles`). */
  label: string;
  /** Role-based step (resource approvals): any holder of one of these roles decides. */
  roles?: CompanyRole[];
  reviewerId: string | null;
  reviewerName: string | null;
  /** Routed past the requester (C7) or reassigned after a revoked grant. */
  routedNote: string | null;
  state: "done" | "current" | "waiting" | "skipped";
  decision: { kind: ApprovalDecisionKind; by: string; at: string; note: string | null } | null;
  escalatesOn: string | null;
}

export interface Approval {
  id: string;
  subject: ApprovalSubject;
  /** The finance context the approval lives in (null = the company root); live mode. */
  departmentId?: string | null;
  subjectId: string;
  title: string;
  departmentName: string;
  amount: number | null;
  amountNote: string | null;
  requesterId: string;
  requesterName: string;
  /** null = the workflow has no version number (resource approvals). */
  chainVersion: number | null;
  status: "pending" | "approved" | "rejected" | "changes";
  currentStep: number;
  steps: ApprovalStepState[];
  submittedAt: string;
  /** After approval: reimbursement, budget commit, notification, audit. */
  outcomes: string[];
  forMe: boolean;
  mine: boolean;
}

export interface ApprovalHistoryRow {
  id: string;
  approvalId: string;
  at: string;
  title: string;
  decision: ApprovalDecisionKind;
  step: number;
  note: string | null;
  by: string;
  subject: ApprovalSubject;
  /** null = the workflow has no version number (resource approvals). */
  chainVersion: number | null;
}

/* ── Budgets (CO-10) ──────────────────────────────────────────────── */

export interface BudgetLine {
  id: string;
  kind: "department" | "project";
  name: string;
  departmentId: string;
  departmentName: string;
  budget: number;
  approved: number;
  committed: number;
  pending: number;
  versions: { version: number; at: string; budget: number; note: string }[];
  changeRequest: { id: string; amount: number; status: "pending" } | null;
}

/* ── Reimbursements (CO-11) ───────────────────────────────────────── */

export type ReimbursementStatus = "to-settle" | "in-run" | "settled" | "disputed";

export interface Reimbursement {
  id: string;
  expenseId: string;
  title: string;
  amount: number;
  recipientId: string;
  recipientName: string;
  departmentName: string;
  approvedAt: string;
  status: ReimbursementStatus;
  runId: string | null;
  settledAt: string | null;
  disputeNote: string | null;
  recordedInPersonal: boolean;
}

export interface PaymentRun {
  id: string;
  label: string;
  itemIds: string[];
  total: number;
  status: "open" | "confirmed";
  reference: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
}

/* ── Employee file (CO-12) ────────────────────────────────────────── */

export interface FileDocument {
  id: string;
  name: string;
  kind: "contract" | "id" | "certificate" | "review" | "other";
  addedAt: string;
  /** Per-document grants beyond the HR reviewer. */
  grantedTo: string[];
  readable: boolean;
}

export interface FileAccessLogRow {
  id: string;
  at: string;
  who: string;
  what: string;
}

export type CorrectiveStatus = "open" | "responded" | "appealed" | "closed";

export interface CorrectiveAction {
  id: string;
  reason: string;
  evidence: string;
  visibleTo: string;
  openedBy: string;
  openedAt: string;
  status: CorrectiveStatus;
  response: string | null;
  appeal: string | null;
  outcome: string | null;
}

export type EmployeeFileAccess =
  | { status: "sealed"; person: CompanyPersonRef; requested: boolean }
  | {
      status: "open";
      person: CompanyPersonRef;
      own: boolean;
      grant: { kind: "hr" | "supervisor" | "self"; until: string | null };
      canAddDocument: boolean;
      canOpenCorrective: boolean;
      documents: FileDocument[];
      log: FileAccessLogRow[];
      corrective: CorrectiveAction[];
    };

/* ── Reports & audit (CO-13) ──────────────────────────────────────── */

export type CompanyReportId = "portfolio" | "capacity" | "expenses" | "variance" | "goals" | "headcount" | "audit";

export interface CompanyReport {
  id: CompanyReportId;
  scope: "department" | "company";
  source: string;
  series: { label: string; value: number }[];
}

export interface CompanyExport {
  id: string;
  /** Null when the API does not say (live history rows carry no dataset or format). */
  report: CompanyReportId | null;
  format: "csv" | "pdf" | null;
  requestedAt: string;
  requestedBy: string;
  status: "ready" | "expired";
  expiresAt: string | null;
  watermark: string | null;
  /** Live mode: the export content returned by the (synchronous) request, saved by the caller once. */
  file?: { blob: Blob; name: string };
}

export interface AuditRow {
  id: string;
  at: string;
  who: string;
  action: string;
  subject: string;
  /** Null for actions outside the five filter groups (live mode). */
  kind: "file" | "approval" | "policy" | "export" | "ownership" | null;
}

/* ── Settings (CO-14) ─────────────────────────────────────────────── */

export interface CompanySettings {
  name: string;
  legalName: string;
  /** null = not chosen yet (live: no currency stored before the first choice). */
  currency: CompanyCurrency | null;
  currencyLocked: boolean;
  /** null = not set. */
  fiscalStartMonth: number | null;
  policies: PolicyDefinition[];
  grants: (CompanyGrant & { personName: string })[];
  eligibleOwners: CompanyPersonRef[];
  transfer: { toName: string; status: "pending" } | null;
  /** The handover re-checks the owner's password (false: the server takes no password, session authorization only). */
  transferReauth: boolean;
  /** null = no approved retention policy for company records yet (legal review pending). */
  retentionYears: number | null;
}
