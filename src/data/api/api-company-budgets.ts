import {
  newIdempotencyKey,
  type ApiClientFor,
  type ResponseDataIn,
} from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { BudgetLine } from "../company-domain";
import type { CompanyRepository } from "../company-repositories";
import {
  isMoney,
  moneyUnits,
  unitsToMoney,
  type BudgetAlertRule,
  type BudgetChange,
  type BudgetCommitment,
  type BudgetFlowRepository,
  type BudgetRow,
} from "../company-budget-repo";
import { RepositoryError } from "../repositories";
import type { FinanceDeps, FinanceScope } from "./api-company-finance";
import { invalid, mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * P06-B · CO-4 live adapter: budgets, commitments, budget change requests and budget alert rules, per finance
 * context (company root or one department / unit).
 *
 * What the Backend allows (read from its source): every one of these operations needs the "manage" authority of the
 * context: an Owner or Org Admin anywhere, or a Dept Manager inside their own department (never the root). Money is
 * an exact decimal string with the currency's scale. A budget's limit changes only through a change request. A
 * request is decided directly (`can.decide`) only when it is pending, not the caller's own, and NOT controlled by an
 * approval chain (none bound and no BUDGET_CHANGE policy matches): otherwise the server answers
 * CONTROLLED_FINANCIAL_APPROVAL_REQUIRED / APPROVAL_POLICY_REQUIRED, which this adapter reports as a reason and never
 * works around. An alert threshold is an AMOUNT in the budget currency compared with spent (SPENT) or spent +
 * reserved (COMMITTED); once fired it stays `triggered`.
 *
 * Every write that changes one resource sends a revision read just before (or the one the caller just listed);
 * a 409 is reported, never retried silently. Creates carry one caller-supplied id used as resource id and
 * Idempotency-Key, so a replay is the same request. This file replaces the legacy `budgets` and
 * `requestBudgetChange` of the finance adapter: one list per context and no per-budget request reads.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<P extends keyof paths, M extends "get" | "post"> = ResponseDataIn<
  paths,
  P,
  M
>;
type ApiBudget = Data<`${X}/finance/budgets`, "get">["items"][number];
type ApiCommitment = Data<
  `${X}/finance/budgets/{budgetId}/commitments`,
  "get"
>["items"][number];
type ApiChange = Data<
  `${X}/finance/budgets/{budgetId}/change-requests`,
  "get"
>["items"][number];
type ApiAlert = Data<`${X}/finance/budget-alerts`, "get">["items"][number];

const PAGE = 100;
const SCOPES_TTL_MS = 30_000;

/** The server's reason codes the screens explain (the message of the RepositoryError is the key). */
const REASONS: Readonly<
  Record<string, { code: RepositoryError["code"]; reason: string }>
> = {
  INVALID_EXACT_MONEY: { code: "invalid", reason: "invalid-money" },
  BUDGET_LIMIT_EXCEEDED: { code: "conflict", reason: "budget-limit" },
  BUDGET_CHANGE_PENDING: { code: "conflict", reason: "change-pending" },
  BUDGET_CHANGED: { code: "conflict", reason: "budget-changed" },
  BUDGET_CHANGE_CLOSED: { code: "conflict", reason: "change-closed" },
  CONTROLLED_FINANCIAL_APPROVAL_REQUIRED: {
    code: "conflict",
    reason: "chain-controlled",
  },
  APPROVAL_POLICY_REQUIRED: { code: "conflict", reason: "policy-applies" },
  SELF_APPROVAL_FORBIDDEN: { code: "forbidden", reason: "self-approval" },
  COMPANY_CURRENCY_REQUIRED: { code: "conflict", reason: "currency-required" },
  COMPANY_CURRENCY_MISMATCH: { code: "conflict", reason: "currency-mismatch" },
  COMMITMENT_EXHAUSTED: { code: "conflict", reason: "commitment-exhausted" },
  BUDGET_CHANGE_APPROVAL_REQUIRED: {
    code: "conflict",
    reason: "chain-controlled",
  },
};

/** Turns a refused call into the seam's error with the server's reason; anything else keeps the shared mapping. */
function reasoned<T>(call: () => Promise<T>): Promise<T> {
  return mapErrors(async () => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        for (const code of apiReasonCodes(error)) {
          const known = REASONS[code];
          if (known) throw new RepositoryError(known.code, known.reason);
        }
        if (error.status === 409)
          throw new RepositoryError("conflict", "stale");
      }
      throw error;
    }
  });
}

const manages = (scope: FinanceScope) =>
  scope.meRoles.some(
    (role) =>
      role === "OWNER" ||
      role === "ORG_ADMIN" ||
      (scope.departmentId !== null && role === "DEPT_MANAGER"),
  );

export function createCompanyBudgets(
  api: Client,
  scopesOf: (id: string) => Promise<FinanceScope[]>,
  deps: FinanceDeps,
): Partial<BudgetFlowRepository> &
  Partial<Pick<CompanyRepository, "budgets" | "requestBudgetChange">> {
  /** The contexts of a company change rarely and every lookup costs several reads: keep them briefly. */
  const memo = new Map<
    string,
    { at: number; scopes: Promise<FinanceScope[]> }
  >();
  const scopes = (id: string): Promise<FinanceScope[]> => {
    const hit = memo.get(id);
    if (hit && Date.now() - hit.at < SCOPES_TTL_MS) return hit.scopes;
    const scopes = scopesOf(id);
    memo.set(id, { at: Date.now(), scopes });
    scopes.catch(() => memo.delete(id));
    return scopes;
  };
  const scopeFor = async (
    id: string,
    departmentId: string | null,
  ): Promise<FinanceScope> => {
    const scope = (await scopes(id)).find(
      (entry) => entry.departmentId === (departmentId || null),
    );
    if (!scope) throw new RepositoryError("forbidden", "Not allowed");
    return scope;
  };
  const budgetScope = new Map<string, string>();

  const toRow = (budget: ApiBudget, scope: FinanceScope): BudgetRow => {
    budgetScope.set(budget.id, scope.scopeId);
    return {
      id: budget.id,
      departmentId: scope.departmentId,
      departmentName: scope.name,
      title: budget.title,
      currency: budget.currency,
      scale: budget.scale,
      limit: budget.limit,
      spent: budget.spent,
      reserved: budget.reserved,
      available: budget.available,
      startDate: budget.startDate,
      endDate: budget.endDate,
      timezone: budget.timezone,
      projectReferenceId: budget.projectReferenceId,
      archived: budget.archived,
      revision: budget.revision,
    };
  };
  const toCommitment = (row: ApiCommitment): BudgetCommitment => ({
    id: row.id,
    budgetId: row.budgetId,
    amount: row.amount,
    remaining: row.remaining,
    state: row.state === "ACTIVE" ? "active" : "released",
    revision: row.revision,
    createdAt: row.createdAt,
  });
  const toChange = (row: ApiChange, scope: FinanceScope): BudgetChange => ({
    id: row.id,
    budgetId: row.budgetId,
    direction: row.direction === "INCREASE" ? "increase" : "decrease",
    amount: row.amount,
    currency: row.currency,
    requesterId: row.requester.accessId,
    requesterName: row.requester.displayName ?? "",
    mine: row.requester.accessId === scope.meAccessId,
    reason: row.reason,
    state:
      row.state === "PENDING"
        ? "pending"
        : row.state === "APPROVED"
          ? "approved"
          : row.state === "REJECTED"
            ? "rejected"
            : "withdrawn",
    decidedAt: row.decidedAt,
    decisionReason: row.decisionReason,
    revision: row.revision,
    createdAt: row.createdAt,
    canDecide: row.can.decide,
    canWithdraw: row.can.withdraw,
  });
  const toAlert = (row: ApiAlert): BudgetAlertRule => ({
    id: row.id,
    budgetId: row.budgetId,
    threshold: row.threshold,
    basis: row.basis === "SPENT" ? "spent" : "committed",
    triggered: row.triggered,
    revoked: row.revokedAt !== null,
    revision: row.revision,
    createdAt: row.createdAt,
  });

  /** A context the caller cannot open (403 / 404) reads as empty; a server error is never "nothing here". */
  const hidden = <T>(error: unknown): T[] => {
    if (
      error instanceof ApiHttpError &&
      (error.status === 403 || error.status === 404)
    )
      return [];
    throw error;
  };

  async function rowsIn(id: string, scope: FinanceScope): Promise<BudgetRow[]> {
    const items = await pageAll<ApiBudget>(
      async (after) =>
        (
          await api.request(
            "get",
            `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets`,
            {
              path: { id, scopeId: scope.scopeId },
              query: { limit: PAGE, after },
            },
          )
        ).data,
    ).catch((error) => hidden<ApiBudget>(error));
    return items.map((budget) => toRow(budget, scope));
  }
  /** One list per context the caller may manage (contexts without that authority are not asked). */
  const allRows = async (id: string): Promise<BudgetRow[]> =>
    (
      await Promise.all(
        (await scopes(id)).filter(manages).map((scope) => rowsIn(id, scope)),
      )
    ).flat();

  async function readBudget(id: string, scope: FinanceScope, budgetId: string) {
    const { data, etag } = await api.request(
      "get",
      `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets/{target}`,
      { path: { id, scopeId: scope.scopeId, target: budgetId } },
    );
    budgetScope.set(budgetId, scope.scopeId);
    return { data, tag: etag ?? revisionTag(data.revision) };
  }
  async function readChange(
    id: string,
    scope: FinanceScope,
    requestId: string,
  ) {
    const { data, etag } = await api.request(
      "get",
      `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-change-requests/{requestId}`,
      { path: { id, scopeId: scope.scopeId, requestId } },
    );
    return { data, tag: etag ?? revisionTag(data.revision) };
  }

  const money = (value: string, message = "invalid-money"): string => {
    const text = value.trim();
    if (!isMoney(text) || moneyUnits(text) <= 0n) invalid(message);
    return text;
  };

  async function createChange(
    id: string,
    scope: FinanceScope,
    budgetId: string,
    input: {
      actionId: string;
      direction: "increase" | "decrease";
      amount: string;
      reason: string;
    },
  ): Promise<BudgetChange> {
    const amount = money(input.amount);
    const reason = input.reason.trim();
    if (!reason) invalid("reason-required");
    const { data } = await api.request(
      "post",
      `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets/{budgetId}/change-requests`,
      {
        path: { id, scopeId: scope.scopeId, budgetId },
        header: { "Idempotency-Key": input.actionId },
        body: {
          id: input.actionId,
          amount,
          direction: input.direction === "increase" ? "INCREASE" : "DECREASE",
          reason: reason.slice(0, 1000),
        },
      },
    );
    return toChange(data, scope);
  }

  const lineOf = (row: BudgetRow): BudgetLine => ({
    id: row.id,
    kind: row.projectReferenceId ? "project" : "department",
    name: row.title,
    departmentId: row.departmentId ?? "",
    departmentName: row.departmentName,
    budget: Number(row.limit),
    approved: Number(row.spent),
    committed: Number(row.reserved),
    pending: 0,
    versions: [],
    changeRequest: null,
  });

  return {
    // ── Legacy names kept for the other screens: one list per context, no change-request reads ──
    budgets: (id) =>
      reasoned(async () =>
        (await allRows(id)).filter((row) => !row.archived).map(lineOf),
      ),

    requestBudgetChange: (id, lineId, amount, reason) =>
      reasoned(async () => {
        if (!Number.isFinite(amount) || amount <= 0 || !reason.trim())
          invalid("Amount and reason are required");
        if (!budgetScope.has(lineId)) await allRows(id);
        const scopeId = budgetScope.get(lineId);
        const scope = (await scopes(id)).find(
          (entry) => entry.scopeId === scopeId,
        );
        if (!scope)
          throw new RepositoryError("not-found", "Budget line not found");
        const { data: budget } = await readBudget(id, scope, lineId);
        const delta = moneyUnits(String(amount)) - moneyUnits(budget.limit);
        if (delta === 0n) invalid("The new budget equals the current one");
        await createChange(id, scope, lineId, {
          actionId: newIdempotencyKey(),
          direction: delta > 0n ? "increase" : "decrease",
          amount: unitsToMoney(delta < 0n ? -delta : delta, budget.scale),
          reason,
        });
        return lineOf(toRow((await readBudget(id, scope, lineId)).data, scope));
      }),

    // ── Budgets ──
    budgetRows: (id) => reasoned(() => allRows(id)),

    budgetRow: (id, departmentId, budgetId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        return toRow((await readBudget(id, scope, budgetId)).data, scope);
      }),

    budgetCurrency: (id) => reasoned(() => deps.currencyOf(id)),

    createBudget: (id, departmentId, input) =>
      reasoned(async () => {
        const title = input.title.trim();
        if (!title) invalid("title-required");
        const amount = money(input.amount);
        if (
          !input.startDate ||
          !input.endDate ||
          input.endDate < input.startDate
        )
          invalid("window");
        const scope = await scopeFor(id, departmentId);
        const currency = await deps.currencyOf(id);
        if (!currency)
          throw new RepositoryError("conflict", "currency-required");
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets`,
          {
            path: { id, scopeId: scope.scopeId },
            header: { "Idempotency-Key": input.actionId },
            body: {
              id: input.actionId,
              title: title.slice(0, 300),
              amount,
              currency,
              startDate: input.startDate,
              endDate: input.endDate,
              timezone: getPlannerTimeZone(),
              projectReferenceId: input.projectReferenceId,
            },
          },
        );
        return toRow(data, scope);
      }),

    // The archive flag is a PATCH on the budget's own revision, read just before.
    setBudgetArchived: (id, departmentId, budgetId, archived) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { tag } = await readBudget(id, scope, budgetId);
        const { data } = await api.request(
          "patch",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets/{target}/archive`,
          {
            path: { id, scopeId: scope.scopeId, target: budgetId },
            header: { "If-Match": tag },
            body: { archived },
          },
        );
        return toRow(data, scope);
      }),

    // ── Commitments ──
    budgetCommitments: (id, departmentId, budgetId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const items = await pageAll<ApiCommitment>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets/{budgetId}/commitments`,
                {
                  path: { id, scopeId: scope.scopeId, budgetId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        );
        return items
          .map(toCommitment)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }),

    createBudgetCommitment: (id, departmentId, budgetId, input) =>
      reasoned(async () => {
        const amount = money(input.amount);
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets/{budgetId}/commitments`,
          {
            path: { id, scopeId: scope.scopeId, budgetId },
            header: { "Idempotency-Key": input.actionId },
            body: { id: input.actionId, amount },
          },
        );
        return toCommitment(data);
      }),

    // There is no single read of a commitment: the revision is the one of the row the caller just listed; a 409 is reported as stale.
    releaseBudgetCommitment: (id, departmentId, commitment) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/commitments/{target}/release`,
          {
            path: { id, scopeId: scope.scopeId, target: commitment.id },
            header: { "If-Match": revisionTag(commitment.revision) },
            body: {},
          },
        );
        return toCommitment(data);
      }),

    // ── Change requests ──
    budgetChanges: (id, departmentId, budgetId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const items = await pageAll<ApiChange>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/finance/budgets/{budgetId}/change-requests`,
                {
                  path: { id, scopeId: scope.scopeId, budgetId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        );
        return items
          .map((row) => toChange(row, scope))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }),

    budgetChange: (id, departmentId, requestId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        return toChange((await readChange(id, scope, requestId)).data, scope);
      }),

    createBudgetChange: (id, departmentId, budgetId, input) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        return createChange(id, scope, budgetId, input);
      }),

    // A direct decision. The request is read fresh for its revision; the server alone decides whether a chain controls it.
    decideBudgetChange: (id, departmentId, requestId, decision, reason) =>
      reasoned(async () => {
        const text = reason?.trim() ?? "";
        if (decision === "reject" && !text) invalid("reason-required");
        const scope = await scopeFor(id, departmentId);
        const { tag } = await readChange(id, scope, requestId);
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-change-requests/{requestId}/decision`,
          {
            path: { id, scopeId: scope.scopeId, requestId },
            header: { "If-Match": tag },
            body: {
              decision: decision === "approve" ? "APPROVE" : "REJECT",
              ...(text ? { reason: text.slice(0, 1000) } : {}),
            },
          },
        );
        return toChange(data, scope);
      }),

    withdrawBudgetChange: (id, departmentId, requestId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { tag } = await readChange(id, scope, requestId);
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-change-requests/{requestId}/withdraw`,
          {
            path: { id, scopeId: scope.scopeId, requestId },
            header: { "If-Match": tag },
            body: {},
          },
        );
        return toChange(data, scope);
      }),

    // ── Alert rules ──
    budgetAlerts: (id, departmentId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const items = await pageAll<ApiAlert>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-alerts`,
                {
                  path: { id, scopeId: scope.scopeId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        );
        return items
          .map(toAlert)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }),

    createBudgetAlert: (id, departmentId, input) =>
      reasoned(async () => {
        const threshold = money(input.threshold);
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-alerts`,
          {
            path: { id, scopeId: scope.scopeId },
            header: { "Idempotency-Key": input.actionId },
            body: {
              id: input.actionId,
              budgetId: input.budgetId,
              threshold,
              basis: input.basis === "spent" ? "SPENT" : "COMMITTED",
            },
          },
        );
        return toAlert(data);
      }),

    // Like a release: no single read of a rule exists, the revision is the listed one.
    revokeBudgetAlert: (id, departmentId, rule) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-alerts/{ruleId}/revoke`,
          {
            path: { id, scopeId: scope.scopeId, ruleId: rule.id },
            header: { "If-Match": revisionTag(rule.revision) },
            body: {},
          },
        );
        return toAlert(data);
      }),
  };
}
