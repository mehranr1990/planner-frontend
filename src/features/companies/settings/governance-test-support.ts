import { vi } from "vitest";
import type {
  AccessInventory,
  AccessReviewRow,
  ContextPolicy,
  GovernanceFlowRepository,
  GovernancePage,
  OrgChartNode,
  PolicyRule,
  SecurityAuditRow,
  TransferHistoryRow,
} from "@/data/company-governance-repo";
import { createMockCompanies } from "@/data/mock/mock-companies";

/* Test-only: a company repository with the P06-D governance methods served from fixtures (the demo store has none). */

export const T0 = "2026-12-01T10:00:00.000Z";
export const ROOT = "euroly";

export const node = (over: Partial<OrgChartNode> & Pick<OrgChartNode, "scopeId" | "title">): OrgChartNode => ({
  kind: "department", parentScopeId: ROOT, memberCount: 4, managers: [], restricted: false, seated: true, ...over,
});
export const CHART: OrgChartNode[] = [
  node({ scopeId: ROOT, title: "Euroly", kind: "company", parentScopeId: null, memberCount: 12 }),
  node({ scopeId: "d1", title: "Engineering", managers: [{ accessId: "a1", name: "" }] }),
  node({ scopeId: "u1", title: "QA unit", kind: "unit", parentScopeId: "d1", memberCount: 2 }),
  node({ scopeId: "d2", title: "Finance", memberCount: null, restricted: true, seated: false }),
];

export const rule = (over: Partial<PolicyRule> = {}): PolicyRule => ({ key: "directory.read", mode: "DEFAULT", roles: ["MEMBER"], overrideDefault: false, ...over });
export const policyOf = (scopeId: string, version: number, own: PolicyRule[], above: PolicyRule[] = []): ContextPolicy => ({
  scopeId,
  version,
  layers: scopeId === ROOT ? [{ scopeId: ROOT, version, rules: own }] : [{ scopeId: ROOT, version: 3, rules: above }, { scopeId, version, rules: own }],
});

export const INVENTORY: AccessInventory = {
  scopeId: ROOT,
  members: [
    { accessId: "m1", generation: 2, name: "Sara", role: "MEMBER", source: "MEMBERSHIP" },
    { accessId: "m2", generation: 1, name: "", role: "DEPT_MANAGER", source: "MEMBERSHIP" },
  ],
  roles: [{ id: "r1", title: "Auditor", capabilities: ["directory.read"], archived: false }],
  assignments: [{ id: "as1", roleId: "r1", roleTitle: "Auditor", member: { accessId: "m1", generation: 2, name: "Sara" }, revoked: false }],
  temporary: [],
  delegations: [],
};

export interface GovernanceState {
  chart?: OrgChartNode[];
  policy?: (scopeId: string) => ContextPolicy;
  reviews?: GovernancePage<AccessReviewRow>[];
  audit?: GovernancePage<SecurityAuditRow>[];
  transfers?: TransferHistoryRow[];
  access?: { structureRead: boolean; directoryRead: boolean };
  failures?: Partial<Record<keyof GovernanceFlowRepository, unknown>>;
}

export function governanceRepository(state: GovernanceState = {}) {
  const calls = {
    setPolicy: vi.fn(), inventory: vi.fn(), createReview: vi.fn(), reviews: vi.fn(), audit: vi.fn(),
  };
  const fail = <K extends keyof GovernanceFlowRepository>(name: K) => {
    const error = state.failures?.[name];
    if (error) throw error;
  };
  const methods: GovernanceFlowRepository = {
    organizationChart: async () => {
      fail("organizationChart");
      return state.chart ?? CHART;
    },
    departmentTransferHistory: async () => {
      fail("departmentTransferHistory");
      return state.transfers ?? [];
    },
    contextPolicy: async (_id, scopeId) => {
      fail("contextPolicy");
      return (state.policy ?? ((scope) => policyOf(scope, 2, [])))(scopeId);
    },
    setContextPolicy: async (_id, scopeId, expectedVersion, rules) => {
      calls.setPolicy(scopeId, expectedVersion, rules);
      fail("setContextPolicy");
      return policyOf(scopeId, expectedVersion + 1, rules);
    },
    accessInventory: async (_id, scopeId) => {
      calls.inventory(scopeId);
      fail("accessInventory");
      return INVENTORY;
    },
    accessReviews: async (_id, scopeId, cursor) => {
      calls.reviews(scopeId, cursor);
      fail("accessReviews");
      const pages = state.reviews ?? [{ items: [], nextCursor: null }];
      return pages[cursor ? Number(cursor) : 0]!;
    },
    createAccessReview: async (_id, scopeId, input) => {
      calls.createReview(scopeId, input);
      fail("createAccessReview");
      return { id: input.actionId, member: { accessId: input.member.accessId, generation: input.member.generation, name: "Sara" }, decision: input.decision, createdAt: T0, actorId: "x" };
    },
    securityAudit: async (_id, cursor) => {
      calls.audit(cursor);
      fail("securityAudit");
      const pages = state.audit ?? [{ items: [], nextCursor: null }];
      return pages[cursor ? Number(cursor) : 0]!;
    },
    effectiveReadPermissions: async (_id, scopeId) => {
      fail("effectiveReadPermissions");
      return { scopeId, ...(state.access ?? { structureRead: true, directoryRead: false }) };
    },
  };
  return { repository: { ...createMockCompanies(), ...methods } as unknown as ReturnType<typeof createMockCompanies>, calls };
}

/** The `vi.mock("@/messages/client")` factory: the real client messages plus this namespace (until it is wired there). */
export async function withGovernanceMessages(original: typeof import("@/messages/client")) {
  const en = (await import("@/messages/en/companyGovernance.json")).default;
  const fa = (await import("@/messages/fa/companyGovernance.json")).default;
  return {
    ...original,
    clientMessages: {
      en: { ...original.clientMessages.en, CompanyGovernance: en },
      fa: { ...original.clientMessages.fa, CompanyGovernance: fa },
    },
  };
}
