import { type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import {
  missingOverride,
  policyRulesProblem,
  REVIEW_REASON_MAX,
  type AccessInventory,
  type AccessMember,
  type AccessReviewRow,
  type ContextPolicy,
  type EffectiveReadPermissions,
  type GovernanceFlowRepository,
  type GovernancePage,
  type GovernanceRole,
  type OrgChartNode,
  type PolicyRule,
  type SecurityAuditRow,
  type TransferHistoryRow,
} from "../company-governance-repo";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { invalid, mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * P06-D · live adapter: company governance (organisation chart, transfer history, context policy, access inventory,
 * access reviews, security audit, effective read permissions). The server decides who may call each operation
 * (Owner / Org Admin for everything but the chart, the policy read and the effective permissions) and the Client
 * only hides what the caller cannot use.
 *
 * A policy publish is a whole-set replace guarded by the context's current version: it names the version the editor
 * was loaded with and is NEVER re-sent after a conflict (that would overwrite somebody else's change); the adapter
 * re-reads to tell a stale version from a refused rule. Reading the access inventory writes a server audit event,
 * so it is read once per call, never retried. Lists are cursor pages (the audit trail is unbounded). Names come from
 * the context's member list where the caller may read it, otherwise they stay empty (the server sends no names here).
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<P extends keyof paths, M extends "get" | "post" | "put"> = ResponseDataIn<paths, P, M>;
type ApiChart = Data<"/api/v1/companies/{id}/organization-chart", "get">;
type ApiPolicy = Data<`${X}/policy`, "get">;
type ApiInventory = Data<`${X}/access-inventory`, "get">;
type ApiReview = Data<`${X}/access-reviews`, "get">["items"][number];
type ApiMemberRef = ApiReview["member"];
type ApiMember = Data<`${X}/members`, "get">["items"][number];

const PAGE = 100;
const NAMES_TTL_MS = 30_000;
const SCOPES_TTL_MS = 30_000;
const MAX_WAIT_MS = 10_000;

/** Backend reasons the Client can state (RepositoryError message = the key; the screen translates it). */
const governed = <T>(call: () => Promise<T>, conflict = "stale"): Promise<T> =>
  mapErrors(async () => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        if (error.status === 413) throw new RepositoryError("invalid", "too-many");
        if (error.status === 409) throw new RepositoryError("conflict", conflict);
      }
      throw error;
    }
  });

/** A read waits Retry-After once on 429; nothing else is retried. */
async function read<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof ApiHttpError) || error.status !== 429) throw error;
    await new Promise((resolve) => setTimeout(resolve, Math.min(error.retryAfter ?? 2, MAX_WAIT_MS / 1000) * 1000));
    return call();
  }
}

const kindOf = (kind: "COMPANY" | "DEPARTMENT" | "UNIT"): OrgChartNode["kind"] => (kind === "COMPANY" ? "company" : kind === "DEPARTMENT" ? "department" : "unit");

export function createCompanyGovernance(api: Client, scopesOf: (id: string) => Promise<FinanceScope[]>): Partial<CompanyRepository> {
  const scopeMemo = new Map<string, { at: number; scopes: Promise<FinanceScope[]> }>();
  const scopes = (id: string): Promise<FinanceScope[]> => {
    const hit = scopeMemo.get(id);
    if (hit && Date.now() - hit.at < SCOPES_TTL_MS) return hit.scopes;
    const next = scopesOf(id);
    scopeMemo.set(id, { at: Date.now(), scopes: next });
    next.catch(() => scopeMemo.delete(id));
    return next;
  };

  /** accessId → display name of one context's members; a context the caller cannot read has no names. */
  const nameMemo = new Map<string, { at: number; names: Promise<Map<string, string>> }>();
  const namesIn = (id: string, scopeId: string): Promise<Map<string, string>> => {
    const key = `${id}:${scopeId}`;
    const hit = nameMemo.get(key);
    if (hit && Date.now() - hit.at < NAMES_TTL_MS) return hit.names;
    const names = pageAll<ApiMember>((after) => read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/members", { path: { id, scopeId }, query: { limit: PAGE, after } })).data))
      .then((rows) => new Map(rows.map((row) => [row.id, row.displayName ?? ""] as const)))
      .catch((error: unknown) => {
        if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return new Map<string, string>();
        throw error;
      });
    nameMemo.set(key, { at: Date.now(), names });
    names.catch(() => nameMemo.delete(key));
    return names;
  };

  const rawChart = (id: string): Promise<ApiChart> => read(async () => (await api.request("get", "/api/v1/companies/{id}/organization-chart", { path: { id } })).data);
  const rawPolicy = (id: string, scopeId: string): Promise<ApiPolicy> => read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/policy", { path: { id, scopeId } })).data);

  const toPolicy = (row: ApiPolicy): ContextPolicy => ({
    scopeId: row.scopeId,
    version: row.version,
    layers: row.chain.map((layer) => ({
      scopeId: layer.scopeId,
      version: layer.version,
      rules: layer.rules.map((rule) => ({ key: rule.key, mode: rule.mode, roles: [...rule.roles], overrideDefault: rule.overrideDefault ?? false })),
    })),
  });

  const member = (ref: ApiMemberRef, names: Map<string, string>): AccessMember => ({ accessId: ref.accessId, generation: ref.generation, name: ref.displayName ?? names.get(ref.accessId) ?? "" });
  const toReview = (row: ApiReview, names: Map<string, string>): AccessReviewRow => ({ id: row.id, member: member(row.member, names), decision: row.decision, createdAt: row.createdAt, actorId: row.actorId });

  const repo: GovernanceFlowRepository = {
    organizationChart: (id) =>
      governed(async (): Promise<OrgChartNode[]> => {
        const [chart, mine] = await Promise.all([rawChart(id), scopes(id).catch(() => null)]);
        return chart.nodes.map((node) => ({
          scopeId: node.id,
          kind: kindOf(node.kind),
          parentScopeId: node.parentId,
          title: node.title,
          memberCount: node.memberCount,
          managers: node.managers.map((manager) => ({ accessId: manager.accessId, name: manager.displayName ?? "" })),
          restricted: node.evidence === "RESTRICTED",
          seated: mine === null ? null : mine.some((scope) => scope.scopeId === node.id),
          meAccessId: mine?.find((scope) => scope.scopeId === node.id)?.meAccessId ?? null,
        }));
      }),

    departmentTransferHistory: (id) =>
      governed(async (): Promise<TransferHistoryRow[]> => {
        const rows = await pageAll((after) => read(async () => (await api.request("get", "/api/v1/companies/{id}/department-transfers/history", { path: { id }, query: { limit: PAGE, after } })).data));
        const chart = await rawChart(id).catch(() => null);
        const title = new Map((chart?.nodes ?? []).map((node) => [node.id, node.title] as const));
        // The employee is named from the destination context's members (seat id there), else the source's.
        const contexts = [...new Set(rows.flatMap((row) => [row.toScopeId, row.fromScopeId]))];
        const names = new Map(await Promise.all(contexts.map(async (scopeId) => [scopeId, await namesIn(id, scopeId).catch(() => new Map<string, string>())] as const)));
        return rows.map((row) => ({
          id: row.id,
          employeeName: names.get(row.toScopeId)?.get(row.toAccessId) || names.get(row.fromScopeId)?.get(row.fromAccessId) || "",
          fromScopeId: row.fromScopeId,
          fromName: title.get(row.fromScopeId) ?? "",
          toScopeId: row.toScopeId,
          toName: title.get(row.toScopeId) ?? "",
          role: row.role as GovernanceRole,
          state: row.state,
          effectiveAt: row.effectiveAt,
        }));
      }),

    contextPolicy: (id, scopeId) => governed(async () => toPolicy(await rawPolicy(id, scopeId))),

    setContextPolicy: (id, scopeId, expectedVersion, rules) =>
      governed(async () => {
        const problem = policyRulesProblem(rules);
        if (problem) invalid(problem);
        // Fresh ancestors for the override rule, and a stale editor is refused here exactly as the server would.
        const fresh = toPolicy(await rawPolicy(id, scopeId));
        if (fresh.version !== expectedVersion) throw new RepositoryError("conflict", "stale");
        if (missingOverride(fresh.layers.slice(0, -1), rules)) invalid("override-required");
        const body = { rules: rules.map((rule: PolicyRule) => ({ key: rule.key, mode: rule.mode, roles: rule.roles, ...(rule.mode === "DEFAULT" ? { overrideDefault: rule.overrideDefault } : {}) })) };
        try {
          return toPolicy(
            (
              await api.request("put", "/api/v1/companies/{id}/contexts/{scopeId}/policy", {
                path: { id, scopeId },
                header: { "If-Match": revisionTag(expectedVersion) },
                body,
              })
            ).data,
          );
        } catch (error) {
          // Never re-sent: a changed version means somebody published first; an unchanged one means the rules were refused.
          if (error instanceof ApiHttpError && error.status === 409) {
            // The Backend names this refusal (EXPLICIT_DEFAULT_OVERRIDE_REQUIRED); without the reason the re-read decides.
            if (apiReasonCodes(error).includes("EXPLICIT_DEFAULT_OVERRIDE_REQUIRED")) throw new RepositoryError("invalid", "override-required");
            const now = await rawPolicy(id, scopeId).catch(() => null);
            throw new RepositoryError("conflict", now && now.version === expectedVersion ? "rejected" : "stale");
          }
          throw error;
        }
      }),

    accessInventory: (id, scopeId) =>
      governed(async (): Promise<AccessInventory> => {
        // One read, never retried: every read of the inventory is itself an audited event on the server.
        const data: ApiInventory = (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/access-inventory", { path: { id, scopeId } })).data;
        const names = await namesIn(id, scopeId);
        const roleTitle = new Map(data.roles.map((role) => [role.id, role.title] as const));
        return {
          scopeId: data.scopeId,
          members: data.members.map((entry) => ({ ...member(entry.member, names), role: entry.role, source: entry.source })),
          roles: data.roles.map((role) => ({ id: role.id, title: role.title, capabilities: [...role.capabilities], archived: role.archivedAt !== null })),
          assignments: data.assignments.map((row) => ({ id: row.id, roleId: row.roleId, roleTitle: roleTitle.get(row.roleId) ?? "", member: member(row.member, names), revoked: row.revokedAt !== null })),
          temporary: data.temporary.map((row) => ({
            id: row.id,
            member: member(row.member, names),
            capabilities: [...row.capabilities],
            validFrom: row.validFrom,
            expiresAt: row.expiresAt,
            revoked: row.revokedAt !== null,
            active: row.active,
          })),
          delegations: data.delegations.map((row) => ({
            id: row.id,
            delegator: member(row.delegator, names),
            delegate: member(row.delegate, names),
            validFrom: row.validFrom,
            expiresAt: row.expiresAt,
            revoked: row.revokedAt !== null,
          })),
        };
      }),

    accessReviews: (id, scopeId, cursor) =>
      governed(async (): Promise<GovernancePage<AccessReviewRow>> => {
        const page = await read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/access-reviews", { path: { id, scopeId }, query: { limit: PAGE, after: cursor } })).data);
        const names = await namesIn(id, scopeId);
        return { items: page.items.map((row) => toReview(row, names)), nextCursor: page.nextCursor };
      }),

    createAccessReview: (id, scopeId, input) =>
      governed(async (): Promise<AccessReviewRow> => {
        const reason = input.reason.trim();
        if (!reason) invalid("reason-required");
        if (reason.length > REVIEW_REASON_MAX) invalid("reason-too-long");
        try {
          const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/access-reviews", {
            path: { id, scopeId },
            header: { "Idempotency-Key": input.actionId },
            body: { id: input.actionId, member: { accessId: input.member.accessId, generation: input.member.generation }, decision: input.decision, reason },
          });
          return toReview(data, await namesIn(id, scopeId));
        } catch (error) {
          // The member's seat changed (a new generation) or left: the list must be read again before reviewing.
          if (error instanceof ApiHttpError && error.status === 404) throw new RepositoryError("not-found", "member-changed");
          // An administrator cannot review their own access (bare 403 / 409): another reviewer is required.
          if (error instanceof ApiHttpError && (error.status === 403 || error.status === 409)) {
            const mine = (await scopes(id).catch(() => [])).find((scope) => scope.scopeId === scopeId);
            if (mine && mine.meAccessId === input.member.accessId) throw new RepositoryError("forbidden", "self-review");
          }
          throw error;
        }
      }, "review-conflict"),

    securityAudit: (id, cursor) =>
      governed(async (): Promise<GovernancePage<SecurityAuditRow>> => {
        const page = await read(async () => (await api.request("get", "/api/v1/companies/{id}/security-audit", { path: { id }, query: { limit: PAGE, after: cursor } })).data);
        return {
          items: page.items.map((row) => ({ id: row.id, actorId: row.actorId, action: row.action, resourceId: row.resourceId, requestId: row.requestId, occurredAt: row.occurredAt })),
          nextCursor: page.nextCursor,
        };
      }),

    effectiveReadPermissions: (id, scopeId) =>
      governed(async (): Promise<EffectiveReadPermissions> => {
        const data = await read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/effective-read-permissions", { path: { id, scopeId } })).data);
        return { scopeId: data.scopeId, structureRead: data.capabilities["structure.read"], directoryRead: data.capabilities["directory.read"] };
      }),
  };
  return repo;
}
