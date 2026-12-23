/*
 * P06-D · Company governance (live only). Every method is optional on CompanyRepository and reported as
 * "unsupported" in demo mode, never faked. Contexts are addressed by their SCOPE id: the company root's scope id is
 * the company id, a department's or unit's scope id is its id (Backend: chart, policy and transfer rows all say so).
 *
 * What the Backend stores and allows (read from its source):
 * - Organisation chart: every caller with a seat sees the nodes they may read; an Owner / Org Admin also sees the
 *   nodes they cannot read as RESTRICTED (no count, no managers). The chart carries no display names.
 * - Transfer history, access inventory, access reviews, security audit and publishing a policy: Owner / Org Admin only.
 * - A context policy is NOT a list of named values: it is at most two capability rules (`structure.read`,
 *   `directory.read`), each with a mode and the roles allowed to read. DEFAULT sets the starting roles (a child may
 *   replace an inherited default only with an explicit override); MANDATORY and OPTIONAL are both ceilings that
 *   intersect down the chain (the server treats them identically). Publishing replaces this context's whole rule set
 *   and is guarded by the context's current policy version (If-Match).
 * - Effective read permissions are the CALLER's own two booleans in that context.
 * - Reading the access inventory writes a security audit event on the server: fetch it only when someone opens it.
 * - An access review RETAINs or REVOKEs one member's extra access in a context (custom-role assignments, temporary
 *   grants, approval delegations to them); it never removes the membership itself. The list carries no reason.
 */

export const GOVERNANCE_ROLES = ["OWNER", "ORG_ADMIN", "DEPT_MANAGER", "TEAM_LEAD", "MEMBER", "VIEWER"] as const;
export type GovernanceRole = (typeof GOVERNANCE_ROLES)[number];
export const POLICY_KEYS = ["structure.read", "directory.read"] as const;
export type PolicyKey = (typeof POLICY_KEYS)[number];
export const POLICY_MODES = ["MANDATORY", "DEFAULT", "OPTIONAL"] as const;
export type PolicyMode = (typeof POLICY_MODES)[number];
export const REVIEW_REASON_MAX = 2000;

export interface GovernancePage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface OrgChartNode {
  /** Scope id (the company id for the root). */
  scopeId: string;
  kind: "company" | "department" | "unit";
  parentScopeId: string | null;
  title: string;
  /** null = the caller may not read this node's members. */
  memberCount: number | null;
  managers: { accessId: string; name: string }[];
  /** An administrator sees that the node exists but may not read it. */
  restricted: boolean;
  /** Whether the caller holds a seat here (needed for staff content such as the inventory); null = unknown. */
  seated: boolean | null;
  /** The caller's own seat (access id) in this node, when seated; used to keep the caller out of their own review. */
  meAccessId?: string | null;
}

export interface TransferHistoryRow {
  id: string;
  /** "" when the name cannot be read. */
  employeeName: string;
  fromScopeId: string;
  fromName: string;
  toScopeId: string;
  toName: string;
  role: GovernanceRole;
  state: string;
  effectiveAt: string;
}

export interface PolicyRule {
  key: PolicyKey;
  mode: PolicyMode;
  roles: GovernanceRole[];
  /** Only meaningful (and only sent) on a DEFAULT rule that replaces an inherited default. */
  overrideDefault: boolean;
}

export interface PolicyLayer {
  scopeId: string;
  version: number;
  rules: PolicyRule[];
}

export interface ContextPolicy {
  scopeId: string;
  /** The context's own policy version (what a publish must name). */
  version: number;
  /** Root first; the last layer is this context's own rules. */
  layers: PolicyLayer[];
}

export interface AccessMember {
  accessId: string;
  generation: number;
  /** "" when the name cannot be read. */
  name: string;
}

export interface AccessInventory {
  scopeId: string;
  members: (AccessMember & { role: string; source: string })[];
  roles: { id: string; title: string; capabilities: PolicyKey[]; archived: boolean }[];
  assignments: { id: string; roleId: string; roleTitle: string; member: AccessMember; revoked: boolean }[];
  temporary: { id: string; member: AccessMember; capabilities: PolicyKey[]; validFrom: string; expiresAt: string; revoked: boolean; active: boolean }[];
  delegations: { id: string; delegator: AccessMember; delegate: AccessMember; validFrom: string; expiresAt: string; revoked: boolean }[];
}

export interface AccessReviewRow {
  id: string;
  member: AccessMember;
  decision: "RETAIN" | "REVOKE";
  createdAt: string;
  actorId: string;
}

export interface NewAccessReviewInput {
  /** One id per user action: the review id and the Idempotency-Key, so a retry replays the same review. */
  actionId: string;
  member: { accessId: string; generation: number };
  decision: "RETAIN" | "REVOKE";
  reason: string;
}

export interface SecurityAuditRow {
  id: string;
  actorId: string;
  action: string;
  resourceId: string;
  requestId: string;
  occurredAt: string;
}

export interface EffectiveReadPermissions {
  scopeId: string;
  structureRead: boolean;
  directoryRead: boolean;
}

export interface GovernanceFlowRepository {
  organizationChart(id: string): Promise<OrgChartNode[]>;
  departmentTransferHistory(id: string): Promise<TransferHistoryRow[]>;
  contextPolicy(id: string, scopeId: string): Promise<ContextPolicy>;
  /** `expectedVersion` is the version the editor was loaded with; a stale one is refused ("stale"), never re-sent. */
  setContextPolicy(id: string, scopeId: string, expectedVersion: number, rules: PolicyRule[]): Promise<ContextPolicy>;
  accessInventory(id: string, scopeId: string): Promise<AccessInventory>;
  accessReviews(id: string, scopeId: string, cursor?: string): Promise<GovernancePage<AccessReviewRow>>;
  createAccessReview(id: string, scopeId: string, input: NewAccessReviewInput): Promise<AccessReviewRow>;
  securityAudit(id: string, cursor?: string): Promise<GovernancePage<SecurityAuditRow>>;
  effectiveReadPermissions(id: string, scopeId: string): Promise<EffectiveReadPermissions>;
}

/**
 * The server's own rule for replacing an inherited default (Backend `validCompanyOverride`): a DEFAULT rule needs
 * `overrideDefault` when any ancestor layer already holds a DEFAULT for the same key. Returns the offending key.
 */
export function missingOverride(ancestors: readonly PolicyLayer[], rules: readonly PolicyRule[]): PolicyKey | null {
  for (const rule of rules) {
    if (rule.mode !== "DEFAULT" || rule.overrideDefault) continue;
    if (ancestors.some((layer) => layer.rules.some((other) => other.key === rule.key && other.mode === "DEFAULT"))) return rule.key;
  }
  return null;
}

/** The contract's shape rules for a published rule set, checked before sending: the refusal key, or null. */
export function policyRulesProblem(rules: readonly PolicyRule[]): "too-many" | "duplicate-key" | "duplicate-role" | "override-mode" | null {
  if (rules.length > POLICY_KEYS.length) return "too-many";
  if (new Set(rules.map((rule) => rule.key)).size !== rules.length) return "duplicate-key";
  if (rules.some((rule) => new Set(rule.roles).size !== rule.roles.length)) return "duplicate-role";
  if (rules.some((rule) => rule.overrideDefault && rule.mode !== "DEFAULT")) return "override-mode";
  return null;
}
