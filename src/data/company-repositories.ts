import type { BudgetFlowRepository } from "./company-budget-repo";
import type { GovernanceFlowRepository } from "./company-governance-repo";
import type { KnowledgeFlowRepository } from "./company-knowledge-repo";
import type { ReimbursementFlowRepository } from "./company-reimbursement-repo";
import type { ReportingFlowRepository } from "./company-reporting-repo";
import type { ResourceFlowRepository } from "./company-resource-repo";
import type { StaffPrivacyFlowRepository } from "./company-staff-privacy-repo";
import type {
  Approval,
  ApprovalChain,
  ApprovalDecisionKind,
  ApprovalHistoryRow,
  ApprovalSubject,
  AttachCandidate,
  AttachRequest,
  AuditRow,
  BudgetLine,
  CapacityHeat,
  ChainStep,
  CompanyAccess,
  CompanyCurrency,
  CompanyDirectory,
  CompanyExport,
  CompanyGoal,
  CompanyGrantKind,
  CompanyInvitation,
  CompanyNotification,
  CompanyOverview,
  CompanyProjectRow,
  CompanyReport,
  CompanyReportId,
  CompanyResource,
  ResourceTypeOption,
  CompanyRole,
  CompanyRoom,
  CompanySettings,
  CompanySummary,
  CompanyTeamRow,
  CorrectiveAction,
  Department,
  DepartmentTransferPreview,
  EffectivePolicy,
  EmployeeFileAccess,
  Expense,
  ExpenseInput,
  ApprovalActionState,
  ApprovalDelegation,
  ApprovalPolicy,
  ApprovalPolicyTier,
  ApprovalTimelineRow,
  ExpenseRevisionRow,
  FinanceCategory,
  FinanceChain,
  FinanceChainStep,
  FinanceKind,
  FinancePerson,
  ProjectReference,
  ReviewEventRow,
  SubmitRoute,
  KbFolder,
  KbPage,
  KbPageSummary,
  KbSearchHit,
  MovePreview,
  PaymentRun,
  PolicyLevel,
  Reimbursement,
  ResourceRequest,
  WorkProfile,
} from "./company-domain";

/*
 * Companies (Phase 4) repository interfaces: the mock adapter
 * (src/data/mock/mock-companies.ts) in Mock Mode, the HTTP adapter
 * (api/api-company-repository.ts) in live mode. Names
 * follow each SPEC "Data & backend" tab (companyRepo, deptRepo, approvalRepo…).
 * Every call is scoped to one company id (custody boundary). Errors use
 * RepositoryError. Nothing here can reach Personal Finance: "Record in my
 * finance" only marks the reimbursement; the Personal write is the caller's
 * explicit, separate action.
 */

export interface CompanyAccessOptions {
  /** Demo harness only (?state=as-…): answer as if the viewer held this role. */
  previewRole?: CompanyRole;
  previewArchived?: boolean;
}

export interface NewCompanyInput {
  name: string;
  legalName: string;
  currency: CompanyCurrency;
  fiscalStartMonth: number;
  /** First departments (optional). */
  departments: string[];
}

export interface CompanyInviteInput {
  email: string;
  role: Exclude<CompanyRole, "owner">;
  departmentId: string;
  position: string;
  supervisorId: string | null;
}

export interface NewDepartmentInput {
  name: string;
  parentId: string | null;
  managerId: string | null;
}

export interface CompanyRepository extends Partial<ReimbursementFlowRepository>, Partial<BudgetFlowRepository>, Partial<ResourceFlowRepository>, Partial<KnowledgeFlowRepository>, Partial<StaffPrivacyFlowRepository>, Partial<ReportingFlowRepository>, Partial<GovernanceFlowRepository> {
  /** companyRepo.list — companies I belong to. */
  list(): Promise<CompanyDirectory>;
  access(id: string, options?: CompanyAccessOptions): Promise<CompanyAccess>;
  create(input: NewCompanyInput): Promise<CompanySummary>;
  restore(id: string): Promise<CompanySummary>;
  /** companyRepo.summary + companyReportRepo.portfolio + budgetRepo.summary (dept narrows only). */
  overview(id: string, departmentId: string | null, role: CompanyRole): Promise<CompanyOverview>;
  invite(id: string, input: CompanyInviteInput): Promise<void>;
  /** companyInvitationRepo */
  invitations(): Promise<CompanyInvitation[]>;
  acceptInvitation(invitationId: string): Promise<{ companyId: string }>;
  declineInvitation(invitationId: string): Promise<void>;

  /** deptRepo */
  departments(id: string): Promise<Department[]>;
  createDepartment(id: string, input: NewDepartmentInput): Promise<Department>;
  updateDepartment(id: string, departmentId: string, patch: { name: string; managerId: string | null }): Promise<Department>;
  previewMove(id: string, departmentId: string, newParentId: string | null): Promise<MovePreview>;
  moveDepartment(id: string, departmentId: string, newParentId: string | null): Promise<Department[]>;
  /** policyRepo.effective */
  effectivePolicies(id: string, departmentId: string): Promise<EffectivePolicy[]>;
  overridePolicy(id: string, departmentId: string, policyId: string, value: string, reason: string): Promise<EffectivePolicy[]>;

  /** staffRepo (work profiles only — never the sealed file). */
  staff(id: string, role: CompanyRole): Promise<WorkProfile[]>;
  updateWorkProfile(id: string, personId: string, patch: { position: string; location: string; workHours: string; phone: string | null }): Promise<WorkProfile>;
  /** Preview moving the person's seat in `fromDepartmentId` to `toDepartmentId` (same company only). */
  previewTransfer(id: string, personId: string, fromDepartmentId: string, toDepartmentId: string): Promise<DepartmentTransferPreview>;
  /** Moves the seat; identity and records stay with the person. The role is kept. */
  transferEmployee(id: string, personId: string, fromDepartmentId: string, toDepartmentId: string): Promise<void>;
  /**
   * Changes a person's role on one seat: the company (departmentId null: admin / member / viewer) or a
   * department they sit in (manager / lead / member / viewer). The server checks authority (Org Admin
   * only by the Owner); a stale seat → "conflict", no seat there → "not-found".
   */
  setRole(id: string, personId: string, departmentId: string | null, role: Exclude<CompanyRole, "owner">): Promise<void>;
  /** `email` null = not served (live: invitation rows carry no recipient, CB-3). */
  /** Pending sent invitations (live: `sent-invitations`; sentAt / expiresAt null when unknown). */
  pendingInvites(id: string): Promise<{ id: string; email: string | null; role: CompanyRole; departmentName: string; sentAt: string | null; expiresAt: string | null }[]>;
  /** Resends a pending invitation (same offer, new proof for the recipient; older proofs stop working). */
  resendInvite(id: string, inviteId: string): Promise<void>;
  /** Withdraws a pending invitation (If-Match = the served revision); it can then no longer be accepted. */
  revokeInvite(id: string, inviteId: string): Promise<void>;

  /** companyWorkRepo + attachRepo */
  projects(id: string, role: CompanyRole): Promise<CompanyProjectRow[]>;
  teams(id: string): Promise<CompanyTeamRow[]>;
  attachRequests(id: string): Promise<AttachRequest[]>;
  /** The caller's own projects / teams that may be proposed into that department (needs a seat there). */
  attachCandidates(id: string, departmentId: string): Promise<AttachCandidate[]>;
  requestAttach(id: string, candidateId: string, departmentId: string): Promise<AttachRequest>;
  /** Owner side: accept with re-auth (mock checks a non-empty password). */
  acceptAttach(id: string, requestId: string, password: string, projectConsent: Record<string, boolean>): Promise<AttachRequest>;
  /** The company side accepts a PROPOSED association (it then reads "associated"; it grants no access and changes no custody). */
  acceptAssociation(id: string, requestId: string): Promise<void>;
  /** The source's owner asks to move an ASSOCIATED source into company custody. */
  requestAttachment(id: string, requestId: string): Promise<void>;
  /** Ends an ATTACHED association from one side (the source returns to its own custody); memberships and content are not touched. */
  detach(id: string, kind: "project" | "team", sourceId: string, side: "SOURCE" | "COMPANY"): Promise<void>;
  declineAttach(id: string, requestId: string): Promise<void>;
  cancelAttach(id: string, requestId: string): Promise<void>;

  /** companyGoalRepo */
  goals(id: string): Promise<CompanyGoal[]>;
  createGoal(id: string, input: { level: "company" | "department"; title: string; departmentId: string | null; parentId: string | null; krTitle: string; krTarget: number }): Promise<CompanyGoal>;
  updateKeyResult(id: string, goalId: string, krId: string, current: number): Promise<CompanyGoal>;
  /** FND-6 (live only): complete, abandon or reopen a goal (If-Match = served revision). */
  setGoalStatus?(id: string, goalId: string, status: "ACTIVE" | "COMPLETED" | "ABANDONED"): Promise<CompanyGoal>;
  addKeyResult?(id: string, goalId: string, input: { title: string; start: number; target: number; unit: string }): Promise<CompanyGoal>;
  /** Archives (never deletes) a key result; its history stays. */
  archiveKeyResult?(id: string, goalId: string, krId: string): Promise<CompanyGoal>;
  keyResultHistory?(id: string, goalId: string, krId: string): Promise<readonly { id: string; value: string; note: string | null; at: string }[]>;

  /** resourceRepo + capacityRepo */
  resources(id: string): Promise<CompanyResource[]>;
  resourceRequests(id: string): Promise<ResourceRequest[]>;
  requestResource(id: string, input: { resourceId: string; from: string; to: string; reason: string }): Promise<ResourceRequest>;
  withdrawResourceRequest(id: string, requestId: string): Promise<void>;
  /** Resource types valid for the department (null = company-wide); live: that context's configured catalog, possibly empty. */
  resourceTypes(id: string, departmentId: string | null): Promise<ResourceTypeOption[]>;
  /** Adds a resource type to that context's catalog (company or department); managers of that context only. */
  createResourceType(id: string, departmentId: string | null, title: string): Promise<ResourceTypeOption>;
  addResource(id: string, input: { name: string; tag: string; typeId: string; departmentId: string | null }): Promise<CompanyResource>;
  bookRoom(id: string, input: { roomId: string; day: string; from: string; to: string; title: string }): Promise<CompanyRoom>;
  rooms(id: string, day: string): Promise<CompanyRoom[]>;
  capacity(id: string): Promise<CapacityHeat>;

  /** kbRepo */
  kbFolders(id: string): Promise<KbFolder[]>;
  kbPages(id: string, folderId: string): Promise<KbPageSummary[]>;
  kbPage(id: string, pageId: string): Promise<KbPage | null>;
  kbSearch(id: string, query: string): Promise<KbSearchHit[]>;
  kbSave(id: string, pageId: string, body: string, note: string): Promise<KbPage>;
  kbCreate(id: string, input: { folderId: string; title: string; body: string }): Promise<KbPage>;
  /** One version's text (diff / restore preview). */
  kbVersionBody(id: string, pageId: string, version: number): Promise<string>;
  kbRestore(id: string, pageId: string, version: number): Promise<KbPage>;
  kbAck(id: string, pageId: string): Promise<KbPage>;
  kbRemind(id: string, pageId: string): Promise<KbPage>;

  /** expenseRepo */
  expenses(id: string): Promise<Expense[]>;
  /** `route` (default: by policy) only applies when `submit` is true; a refusal keeps the draft and says why (ExpenseSubmitError). */
  saveExpense(id: string, input: ExpenseInput, submit: boolean, expenseId?: string, route?: SubmitRoute): Promise<Expense>;
  withdrawExpense(id: string, expenseId: string): Promise<Expense>;

  /* P06-A · CO-1 finance configuration, history and evidence (a null department = the company root context) */
  expenseCategories(id: string, departmentId: string | null): Promise<FinanceCategory[]>;
  createExpenseCategory(id: string, departmentId: string | null, title: string): Promise<FinanceCategory>;
  updateExpenseCategory(id: string, departmentId: string | null, categoryId: string, patch: { title?: string; archived?: boolean }): Promise<FinanceCategory>;
  projectReferences(id: string, departmentId: string | null): Promise<ProjectReference[]>;
  addProjectReference(id: string, departmentId: string | null, projectId: string): Promise<ProjectReference>;
  expenseRevisions(id: string, departmentId: string | null, expenseId: string): Promise<ExpenseRevisionRow[]>;
  expenseReviewHistory(id: string, departmentId: string | null, expenseId: string): Promise<ReviewEventRow[]>;
  correctExpense(id: string, departmentId: string | null, expenseId: string, input: ExpenseInput): Promise<Expense>;
  reverseExpense(id: string, departmentId: string | null, expenseId: string): Promise<Expense>;
  /** The stored receipt of one expense (read on demand: the Backend throttles per-expense receipt reads). */
  expenseReceipt(id: string, departmentId: string | null, expenseId: string): Promise<{ id: string; name: string } | null>;
  downloadReceipt(id: string, departmentId: string | null, expenseId: string): Promise<{ name: string; blob: Blob }>;
  removeReceipt(id: string, departmentId: string | null, expenseId: string): Promise<Expense>;

  /* P06-A · CO-2 / CO-9 sending for approval, the legacy named reviewer, chains, policies and delegations */
  submitExpense(id: string, expenseId: string, route: SubmitRoute): Promise<Expense>;
  submissionOptions(id: string, departmentId: string | null, kind?: FinanceKind): Promise<{ chains: FinanceChain[]; reviewers: FinancePerson[] }>;
  reassignExpenseReviewer(id: string, expenseId: string, reviewer: { accessId: string; generation: number }): Promise<Expense>;
  decideExpense(id: string, expenseId: string, decision: "approved" | "rejected", reason: string | null): Promise<Expense>;
  financeChains(id: string, departmentId: string | null): Promise<FinanceChain[]>;
  approverCandidates(id: string, departmentId: string | null): Promise<FinancePerson[]>;
  saveFinanceChain(id: string, departmentId: string | null, kind: FinanceKind, input: { draftId?: string; title: string; steps: Omit<FinanceChainStep, "id">[] }): Promise<FinanceChain[]>;
  setFinanceChainState(id: string, departmentId: string | null, versionId: string, state: "published" | "archived"): Promise<FinanceChain[]>;
  approvalPolicies(id: string, departmentId: string | null): Promise<ApprovalPolicy[]>;
  createApprovalPolicy(id: string, departmentId: string | null, kind: FinanceKind, input: { effectiveFrom: string; effectiveUntil: string | null; tiers: ApprovalPolicyTier[] }): Promise<ApprovalPolicy>;
  setApprovalPolicyState(id: string, departmentId: string | null, policyId: string, state: "published" | "archived"): Promise<ApprovalPolicy[]>;
  approvalDelegations(id: string, departmentId: string | null): Promise<ApprovalDelegation[]>;
  createApprovalDelegation(id: string, departmentId: string | null, input: { delegate: FinancePerson; workflowVersionId: string; validFrom: string; expiresAt: string }): Promise<ApprovalDelegation>;
  revokeApprovalDelegation(id: string, departmentId: string | null, delegationId: string): Promise<ApprovalDelegation>;
  approvalActionState(id: string, departmentId: string | null, approvalId: string): Promise<ApprovalActionState>;
  escalateApproval(id: string, departmentId: string | null, approvalId: string): Promise<void>;
  /** The requester sends an active approval through another published chain (a matching policy tier still names its own chain). */
  restartApproval(id: string, departmentId: string | null, approvalId: string, workflowVersionId: string): Promise<void>;
  approvalTimeline(id: string, departmentId: string | null, approvalId: string): Promise<ApprovalTimelineRow[]>;
  submitBudgetChangeForApproval(id: string, departmentId: string | null, requestId: string, route: SubmitRoute): Promise<void>;

  /** approvalRepo + approvalChainRepo */
  approvals(id: string): Promise<Approval[]>;
  approvalHistory(id: string): Promise<ApprovalHistoryRow[]>;
  decide(id: string, approvalId: string, decision: ApprovalDecisionKind, note: string | null): Promise<Approval>;
  chains(id: string): Promise<ApprovalChain[]>;
  saveChainDraft(id: string, subject: ApprovalSubject, steps: ChainStep[]): Promise<ApprovalChain[]>;
  publishChain(id: string, subject: ApprovalSubject): Promise<ApprovalChain[]>;

  /** budgetRepo */
  budgets(id: string): Promise<BudgetLine[]>;
  requestBudgetChange(id: string, lineId: string, amount: number, reason: string): Promise<BudgetLine>;

  /** reimbursementRepo */
  reimbursements(id: string): Promise<Reimbursement[]>;
  paymentRuns(id: string): Promise<PaymentRun[]>;
  createRun(id: string, itemIds: string[]): Promise<PaymentRun>;
  confirmRun(id: string, runId: string, reference: string): Promise<PaymentRun>;
  markNotReceived(id: string, itemId: string, note: string): Promise<Reimbursement>;
  /** Marks the item recorded (idempotent). The Personal entry is a separate explicit write by the caller. */
  markRecordedInPersonal(id: string, itemId: string): Promise<{ item: Reimbursement; alreadyRecorded: boolean }>;

  /** employeeFileRepo + caseRepo + auditRepo.forSubject — every open is audited. */
  employeeFile(id: string, personId: string): Promise<EmployeeFileAccess>;
  requestFileAccess(id: string, personId: string): Promise<void>;
  /** `file` = the picked bytes (required in live mode). */
  addDocument(id: string, personId: string, name: string, file?: Blob): Promise<EmployeeFileAccess>;
  /** Read grant: a server-side file pack; the download is logged and visible to the employee. */
  downloadPack(id: string, personId: string): Promise<{ name: string; file?: Blob }>;
  /** Who may review a corrective action about this person: active Owners / Org Admins other than the caller and the person. */
  caseReviewers(id: string, personId: string): Promise<{ id: string; name: string }[]>;
  openCorrective(id: string, personId: string, input: { reason: string; evidence: string; reviewerId: string }): Promise<CorrectiveAction>;
  respondCorrective(id: string, personId: string, actionId: string, text: string): Promise<CorrectiveAction>;
  appealCorrective(id: string, personId: string, actionId: string, text: string): Promise<CorrectiveAction>;
  closeCorrective(id: string, personId: string, actionId: string, outcome: string): Promise<CorrectiveAction>;

  /** companyReportRepo + exportRepo + auditRepo */
  reports(id: string, departmentId: string | null): Promise<CompanyReport[]>;
  exports(id: string): Promise<CompanyExport[]>;
  requestExport(id: string, report: CompanyReportId, format: "csv" | "pdf"): Promise<CompanyExport>;
  audit(id: string): Promise<AuditRow[]>;

  /** policyRepo.list / set · companyRepo lifecycle */
  /** The caller's own notifications in this company (every context they can open), newest first. */
  notifications(id: string): Promise<CompanyNotification[]>;
  readNotification(id: string, notificationId: string): Promise<CompanyNotification>;

  settings(id: string): Promise<CompanySettings>;
  updateGeneral(id: string, patch: { name: string; legalName: string; currency: CompanyCurrency | null; fiscalStartMonth: number | null }): Promise<CompanySettings>;
  setPolicyLevel(id: string, policyId: string, level: PolicyLevel): Promise<CompanySettings>;
  setGrant(id: string, personId: string, kind: CompanyGrantKind, until: string | null, on: boolean): Promise<CompanySettings>;
  requestTransfer(id: string, toPersonId: string, password: string): Promise<CompanySettings>;
  archive(id: string): Promise<CompanySummary>;
  remove(id: string, confirmName: string, password: string): Promise<void>;
  /** Self-service: leave the company (every seat). The Owner must transfer ownership first (server-checked). */
  leave(id: string): Promise<void>;
}
