import { newIdempotencyKey, type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type {
  ApprovalActionState,
  ApprovalDelegation,
  ApprovalPolicy,
  ApprovalTimelineRow,
  Expense,
  ExpenseInput,
  ExpenseRevisionRow,
  FinanceCategory,
  FinanceChain,
  FinanceChainStep,
  FinanceKind,
  FinancePerson,
  ProjectReference,
  ReviewEventRow,
  SubmitRoute,
} from "../company-domain";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import { ExpenseSubmitError, submitExpenseRoute, submitReasonOf } from "./api-company-submit";
import type { FinanceScope } from "./api-company-finance";
import { conflictAware, onConflictReason } from "./api-project-shared";
import { invalid, mapErrors, pageAll, retryOnConflict, revisionTag } from "./api-shared";

/*
 * P06-A (CO-1 · CO-2 · CO-9) — Company finance configuration and person-based approvals over the existing contract:
 * expense categories and project references, expense revisions / corrections / reversals / receipts, person-based
 * approval chains (a label, one primary person and an optional alternate per stage, at most five stages), amount
 * policies, financial delegations (never an access grant), approval action state / escalate / restart / timeline and
 * the legacy named-reviewer path. Every write sends the revision of the exact resource it changes; a 409 is read
 * again once and then reported. Nothing is invented: what the server refuses is shown with its reason.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<P extends keyof paths, M extends "get" | "post"> = ResponseDataIn<paths, P, M>;
type ApiCategory = Data<`${X}/finance/categories`, "get">["items"][number];
type ApiReference = Data<`${X}/finance/project-references`, "get">["items"][number];
type ApiWorkflow = Data<`${X}/finance/approval-workflows`, "get">["items"][number];
type ApiVersion = Data<`${X}/finance/approval-workflows/{target}/versions`, "get">["items"][number];
type ApiPolicy = Data<`${X}/finance/approval-policies`, "get">["items"][number];
type ApiDelegation = Data<`${X}/approval-delegations`, "get">["items"][number];
type ApiRevision = Data<`${X}/expenses/{target}/revisions`, "get">["items"][number];
type ApiMember = Data<`${X}/members`, "get">["items"][number];

const PAGE = 100;
const KIND_API = { expense: "EXPENSE", reimbursement: "REIMBURSEMENT", budget: "BUDGET_CHANGE" } as const;
const KIND_OF = { EXPENSE: "expense", REIMBURSEMENT: "reimbursement", BUDGET_CHANGE: "budget" } as const satisfies Record<string, FinanceKind>;
const WORKFLOW_TITLE: Record<FinanceKind, string> = { expense: "Expense approval", reimbursement: "Reimbursement approval", budget: "Budget change approval" };
const STATE = { DRAFT: "draft", PUBLISHED: "published", ARCHIVED: "archived" } as const;
const REVISION_KIND = { ORIGINAL: "original", CORRECTION: "correction", REVERSAL: "reversal" } as const;
const REVISION_STATE = { DRAFT: "draft", SUBMITTED: "submitted", APPROVED: "approved", REJECTED: "rejected", CANCELED: "canceled" } as const;
const MAX_STEPS = 5;
/** The server's reasons for refusing a chain (kept as the error message so the UI can explain each). */
const CHAIN_CONFLICTS = {
  DISTINCT_WORKFLOW_REVIEWERS_REQUIRED: new RepositoryError("conflict", "distinct-reviewers"),
  DISTINCT_STAGE_ACTORS_REQUIRED: new RepositoryError("conflict", "distinct-stage-actors"),
  WORKFLOW_KIND_MISMATCH: new RepositoryError("conflict", "kind-mismatch"),
};
const POLICY_CONFLICTS = {
  APPROVAL_POLICY_OVERLAP: new RepositoryError("conflict", "policy-overlap"),
  PUBLISHED_WORKFLOW_REQUIRED: new RepositoryError("conflict", "chain-not-published"),
  ESCALATION_DESTINATION_REQUIRED: new RepositoryError("conflict", "escalation-needs-alternate"),
  WORKFLOW_KIND_MISMATCH: new RepositoryError("conflict", "kind-mismatch"),
  INVALID_EXACT_MONEY: new RepositoryError("conflict", "invalid-money"),
  APPROVAL_POLICY_CRITERIA_INVALID: new RepositoryError("conflict", "policy-criteria"),
};
/** An expense under a chain can only be decided in that chain (and the reverse): the legacy path never bypasses it. */
const LEGACY_CONFLICTS = { CONTROLLED_FINANCIAL_APPROVAL_REQUIRED: new RepositoryError("conflict", "chain-controlled"), FINANCIAL_SOURCE_CHANGED: new RepositoryError("conflict", "source-changed") };

export function createCompanyApprovals(
  api: Client,
  scopesOf: (id: string) => Promise<FinanceScope[]>,
  deps: { currencyOf: (id: string) => Promise<string | null>; expenseRow: (id: string, expenseId: string) => Promise<Expense | undefined>; forgetReceipts: () => void },
): Partial<CompanyRepository> {
  const scopeFor = async (id: string, departmentId: string | null): Promise<FinanceScope> => {
    const scope = (await scopesOf(id)).find((entry) => entry.departmentId === (departmentId || null));
    if (!scope) throw new RepositoryError("forbidden", "Not allowed");
    return scope;
  };
  const list = <T>(fetch: (after: string | undefined) => Promise<{ items: T[]; nextCursor: string | null }>) => pageAll<T>(fetch);
  /** Hidden (403 / 404) reads as "nothing"; a server error is not hidden. */
  const orHidden = <T>(fallback: T) => (error: unknown): T => {
    if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return fallback;
    throw error;
  };
  /** The write already succeeded: a failed refresh is left to the screen's own (error-showing) re-read, never reported as a failed save. */
  const refreshed = <T>(read: () => Promise<T[]>) => read().catch(() => [] as T[]);

  // ── Categories and project references ──
  const toCategory = (row: ApiCategory, departmentId: string | null): FinanceCategory => ({ id: row.id, title: row.title, archived: row.archived, departmentId, revision: row.revision });
  const categoriesOf = async (id: string, scope: FinanceScope) =>
    (await list<ApiCategory>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/finance/categories", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data)).map((row) =>
      toCategory(row, scope.departmentId),
    );
  const toReference = (row: ApiReference, departmentId: string | null): ProjectReference => ({ id: row.id, projectId: row.project?.id ?? null, projectName: row.project?.title ?? "", departmentId });

  // ── People who may be named as an approver / reviewer ──
  /** Company root: Owner / Org Admin. A department: only people who hold a seat there (a Dept Manager, or an Owner / Org Admin who also has a seat in it) — the server cannot resolve anyone else in that context. */
  async function approverCandidates(id: string, departmentId: string | null): Promise<FinancePerson[]> {
    const scopes = await scopesOf(id);
    const scope = scopes.find((entry) => entry.departmentId === (departmentId || null));
    if (!scope) return [];
    const read = (scopeId: string) =>
      list<ApiMember>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/members", { path: { id, scopeId }, query: { limit: PAGE, after } })).data).catch(orHidden([] as ApiMember[]));
    const own = await read(scope.scopeId);
    const people = new Map<string, FinancePerson>();
    const add = (member: ApiMember) => people.set(member.id, { accessId: member.id, generation: member.generation, name: member.displayName ?? "" });
    for (const member of own) if (member.role === "OWNER" || member.role === "ORG_ADMIN" || (departmentId !== null && member.role === "DEPT_MANAGER")) add(member);
    return [...people.values()];
  }

  // ── Person-based chains ──
  const toStep = (step: ApiVersion["steps"][number]): FinanceChainStep => ({
    id: step.id,
    label: step.label,
    primary: { accessId: step.primary.accessId, generation: step.primary.generation, name: step.primary.displayName ?? "" },
    alternate: step.alternate ? { accessId: step.alternate.accessId, generation: step.alternate.generation, name: step.alternate.displayName ?? "" } : null,
  });
  const toChain = (workflow: ApiWorkflow, version: ApiVersion, departmentId: string | null): FinanceChain => ({
    id: version.id,
    workflowId: workflow.id,
    kind: KIND_OF[workflow.kind],
    title: version.title,
    version: version.number,
    status: STATE[version.state],
    steps: [...version.steps].sort((a, b) => a.position - b.position).map(toStep),
    departmentId,
    revision: version.revision,
  });
  async function chainsOf(id: string, departmentId: string | null): Promise<FinanceChain[]> {
    const scope = await scopeFor(id, departmentId);
    const path = { id, scopeId: scope.scopeId };
    const workflows = await list<ApiWorkflow>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflows", { path, query: { limit: PAGE, after } })).data);
    const rows: FinanceChain[] = [];
    for (const workflow of workflows) {
      const versions = await list<ApiVersion>(
        async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflows/{target}/versions`, { path: { ...path, target: workflow.id }, query: { limit: PAGE, after } })).data,
      );
      for (const version of versions) rows.push(toChain(workflow, version, scope.departmentId));
    }
    return rows.sort((a, b) => a.kind.localeCompare(b.kind) || b.version - a.version);
  }
  const stepBody = (steps: { label: string; primary: FinancePerson; alternate: FinancePerson | null }[]) =>
    steps.map((step) => ({
      label: step.label.trim().slice(0, 100),
      primary: { accessId: step.primary.accessId, generation: step.primary.generation },
      alternate: step.alternate ? { accessId: step.alternate.accessId, generation: step.alternate.generation } : null,
    }));
  const versionTag = async (id: string, scopeId: string, versionId: string) => {
    const { data, etag } = await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflow-versions/{target}`, { path: { id, scopeId, target: versionId } });
    return { data, tag: etag ?? revisionTag(data.revision) };
  };

  // ── Amount policies ──
  const toPolicy = (row: ApiPolicy, departmentId: string | null): ApprovalPolicy => ({
    id: row.id,
    kind: KIND_OF[row.kind],
    status: STATE[row.state],
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
    tiers: row.rules.map((rule) => ({
      minimum: Number(rule.minimum),
      maximum: rule.maximum === null ? null : Number(rule.maximum),
      categoryId: rule.categoryId,
      workflowVersionId: rule.workflowVersionId,
      escalateAfterHours: rule.escalateAfterSeconds === null ? null : Math.round(rule.escalateAfterSeconds / 3600),
    })),
    departmentId,
    revision: row.revision,
  });
  const policiesOf = async (id: string, scope: FinanceScope) =>
    (await list<ApiPolicy>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-policies", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data)).map((row) =>
      toPolicy(row, scope.departmentId),
    );

  // ── Delegations ──
  const toDelegation = (row: ApiDelegation, departmentId: string | null): ApprovalDelegation => ({
    id: row.id,
    delegatorName: row.delegator.displayName ?? "",
    delegate: { accessId: row.delegate.accessId, name: row.delegate.displayName ?? "" },
    workflowVersionId: row.workflowVersionId,
    validFrom: row.validFrom,
    expiresAt: row.expiresAt,
    revoked: row.revokedAt !== null,
    departmentId,
    revision: row.revision,
  });

  // ── Expense reads used by the details ──
  async function expenseResource(id: string, scope: FinanceScope, expenseId: string) {
    const { data, etag } = await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}`, { path: { id, scopeId: scope.scopeId, target: expenseId } });
    return { expense: data, tag: etag ?? revisionTag(data.revision) };
  }
  const reread = async (id: string, expenseId: string): Promise<Expense> => {
    const row = await deps.expenseRow(id, expenseId);
    if (!row) throw new RepositoryError("not-found", "Expense not found");
    return row;
  };
  const factsBody = async (id: string, scope: FinanceScope, input: ExpenseInput) => {
    const currency = await deps.currencyOf(id);
    if (!currency) invalid("currency-not-set");
    if (!input.title.trim() || !Number.isFinite(input.amount) || input.amount <= 0 || !input.date) invalid("Title, amount and date are required");
    const [categories, references] = await Promise.all([
      categoriesOf(id, scope),
      input.projectId
        ? list<ApiReference>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/finance/project-references", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data)
        : Promise.resolve([] as ApiReference[]),
    ]);
    const category = categories.find((row) => row.id === input.category && !row.archived);
    if (!category) invalid("category-unavailable");
    const reference = input.projectId ? references.find((row) => row.project?.id === input.projectId) : null;
    if (input.projectId && !reference) invalid("project-unavailable");
    return {
      amount: String(input.amount),
      currency: currency!,
      categoryId: category!.id,
      occurredDate: input.date,
      timezone: getPlannerTimeZone(),
      vendor: input.title.trim().slice(0, 300),
      payer: input.payer === "me" ? { accessId: scope.meAccessId, generation: scope.meGeneration } : null,
      projectReferenceId: reference?.id ?? null,
    };
  };

  return {
    // ── CO-1 · categories ──
    expenseCategories: (id, departmentId) => mapErrors(async () => categoriesOf(id, await scopeFor(id, departmentId))),

    createExpenseCategory: (id, departmentId, title) =>
      mapErrors(async () => {
        const text = title.trim();
        if (!text) invalid("title-required");
        const scope = await scopeFor(id, departmentId);
        const { data } = await onConflictReason(
          () =>
            api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/categories`, {
              path: { id, scopeId: scope.scopeId },
              header: { "Idempotency-Key": newIdempotencyKey() },
              body: { id: crypto.randomUUID(), title: text.slice(0, 300) },
            }),
          {},
        );
        return toCategory(data, scope.departmentId);
      }),

    updateExpenseCategory: (id, departmentId, categoryId, patch) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = async () => (await categoriesOf(id, scope)).find((row) => row.id === categoryId);
        let row = await current();
        if (!row) throw new RepositoryError("not-found", "Category not found");
        const body = { ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 300) } : {}), ...(patch.archived !== undefined ? { archived: patch.archived } : {}) };
        if (body.title === "") invalid("title-required");
        const send = () =>
          api.request("patch", `/api/v1/companies/{id}/contexts/{scopeId}/finance/categories/{target}`, { path: { id, scopeId: scope.scopeId, target: categoryId }, header: { "If-Match": revisionTag(row!.revision) }, body });
        const { data } = await conflictAware(() =>
          retryOnConflict(send, async () => {
            row = (await current()) ?? row;
          }),
        );
        return toCategory(data, scope.departmentId);
      }),

    // ── CO-1 · project references ──
    projectReferences: (id, departmentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        return (
          await list<ApiReference>(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/project-references`, { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data)
        ).map((row) => toReference(row, scope.departmentId));
      }),

    addProjectReference: (id, departmentId, projectId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/project-references`, {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { id: crypto.randomUUID(), projectId },
        });
        return toReference(data, scope.departmentId);
      }),

    // ── CO-1 · history, corrections, reversals ──
    expenseRevisions: (id, departmentId, expenseId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const [rows, categories, { expense }] = await Promise.all([
          list<ApiRevision>(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/revisions`, { path: { id, scopeId: scope.scopeId, target: expenseId }, query: { limit: PAGE, after } })).data),
          categoriesOf(id, scope),
          expenseResource(id, scope, expenseId),
        ]);
        return rows
          .map(
            (row): ExpenseRevisionRow => ({
              id: row.id,
              number: row.number,
              kind: REVISION_KIND[row.kind],
              state: REVISION_STATE[row.state],
              amount: Number(row.amount),
              date: row.occurredDate,
              vendor: row.vendor,
              categoryName: categories.find((category) => category.id === row.categoryId)?.title ?? null,
              requesterName: row.requester.displayName ?? "",
              reviewerName: row.reviewer?.displayName ?? null,
              submittedAt: row.submittedAt,
              decidedAt: row.decidedAt,
              current: row.id === expense.current.id,
            }),
          )
          .sort((a, b) => b.number - a.number);
      }),

    expenseReviewHistory: (id, departmentId, expenseId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await list(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{expenseId}/review-history`, { path: { id, scopeId: scope.scopeId, expenseId }, query: { limit: PAGE, after } })).data);
        return rows.map((row): ReviewEventRow => ({ id: row.id, at: row.createdAt, action: row.action, reviewerName: row.reviewer?.displayName ?? null, reason: row.reason }));
      }),

    correctExpense: (id, departmentId, expenseId, input) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const body = await factsBody(id, scope, input);
        let current = await expenseResource(id, scope, expenseId);
        const send = () =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/corrections`, {
            path: { id, scopeId: scope.scopeId, target: expenseId },
            header: { "If-Match": current.tag, "Idempotency-Key": newIdempotencyKey() },
            body,
          });
        await conflictAware(() => retryOnConflict(send, async () => (current = await expenseResource(id, scope, expenseId))));
        return reread(id, expenseId);
      }),

    reverseExpense: (id, departmentId, expenseId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        let current = await expenseResource(id, scope, expenseId);
        const send = () =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/reversals`, {
            path: { id, scopeId: scope.scopeId, target: expenseId },
            header: { "If-Match": current.tag, "Idempotency-Key": newIdempotencyKey() },
            body: {},
          });
        await conflictAware(() => retryOnConflict(send, async () => (current = await expenseResource(id, scope, expenseId))));
        return reread(id, expenseId);
      }),

    // ── CO-1 · receipts ──
    downloadReceipt: (id, departmentId, expenseId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const { expense } = await expenseResource(id, scope, expenseId);
        const path = { id, scopeId: scope.scopeId, expenseId, versionId: expense.current.id };
        const receipts = await list(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{expenseId}/revisions/{versionId}/receipts`, { path, query: { limit: PAGE, after } })).data);
        const receipt = receipts.find((row) => row.status === "READY");
        if (!receipt) throw new RepositoryError("not-found", "No receipt");
        const { data } = await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{expenseId}/revisions/{versionId}/receipts/{receiptId}/download`, { path: { ...path, receiptId: receipt.id } });
        return { name: receipt.filename, blob: data as Blob };
      }),

    removeReceipt: (id, departmentId, expenseId) =>
      mapErrors(async () => {
        deps.forgetReceipts();
        const scope = await scopeFor(id, departmentId);
        const { expense } = await expenseResource(id, scope, expenseId);
        const path = { id, scopeId: scope.scopeId, expenseId, versionId: expense.current.id };
        const receipts = await list(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{expenseId}/revisions/{versionId}/receipts`, { path, query: { limit: PAGE, after } })).data);
        const receipt = receipts.find((row) => row.status === "READY" || row.status === "INITIATED");
        if (!receipt) throw new RepositoryError("not-found", "No receipt");
        await conflictAware(() =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{expenseId}/revisions/{versionId}/receipts/{receiptId}/remove`, {
            path: { ...path, receiptId: receipt.id },
            header: { "If-Match": revisionTag(receipt.revision) },
            body: {},
          }),
        );
        return reread(id, expenseId);
      }),

    // ── CO-2 / CO-9 · sending an expense for approval ──
    submitExpense: (id, expenseId, route: SubmitRoute) =>
      mapErrors(async () => {
        const before = await deps.expenseRow(id, expenseId);
        if (!before) throw new RepositoryError("not-found", "Expense not found");
        const scope = await scopeFor(id, before.departmentId || null);
        const { tag } = await expenseResource(id, scope, expenseId);
        try {
          await submitExpenseRoute(api, id, scope.scopeId, expenseId, tag, route);
        } catch (error) {
          const mapped = submitReasonOf(error, route);
          if (mapped) throw new ExpenseSubmitError(mapped.code, mapped.reason, before);
          throw error;
        }
        return reread(id, expenseId);
      }),

    /** Published chains and named people a requester can pick when no policy applies. */
    submissionOptions: (id, departmentId, kind = "expense") =>
      mapErrors(async () => {
        const [chains, reviewers] = await Promise.all([chainsOf(id, departmentId).catch(orHidden([] as FinanceChain[])), approverCandidates(id, departmentId).catch(orHidden([] as FinancePerson[]))]);
        return { chains: chains.filter((chain) => chain.kind === kind && chain.status === "published"), reviewers };
      }),

    // ── CO-9 · legacy named reviewer ──
    reassignExpenseReviewer: (id, expenseId, reviewer) =>
      mapErrors(async () => {
        const before = await deps.expenseRow(id, expenseId);
        if (!before) throw new RepositoryError("not-found", "Expense not found");
        const scope = await scopeFor(id, before.departmentId || null);
        let current = await expenseResource(id, scope, expenseId);
        const send = () =>
          api.request("put", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/reviewer`, {
            path: { id, scopeId: scope.scopeId, target: expenseId },
            header: { "If-Match": current.tag },
            body: { reviewer: { accessId: reviewer.accessId, generation: reviewer.generation } },
          });
        await conflictAware(() => onConflictReason(() => retryOnConflict(send, async () => (current = await expenseResource(id, scope, expenseId))), LEGACY_CONFLICTS));
        return reread(id, expenseId);
      }),

    decideExpense: (id, expenseId, decision, reason) =>
      mapErrors(async () => {
        const before = await deps.expenseRow(id, expenseId);
        if (!before) throw new RepositoryError("not-found", "Expense not found");
        const text = reason?.trim() ?? "";
        if (decision === "rejected" && !text) invalid("reason-required");
        const scope = await scopeFor(id, before.departmentId || null);
        const current = await expenseResource(id, scope, expenseId);
        await conflictAware(() =>
          onConflictReason(
            () =>
              api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/decision`, {
                path: { id, scopeId: scope.scopeId, target: expenseId },
                header: { "If-Match": current.tag },
                body: { decision: decision === "approved" ? "APPROVE" : "REJECT", ...(text ? { reason: text.slice(0, 1000) } : {}) },
              }),
            LEGACY_CONFLICTS,
          ),
        );
        return reread(id, expenseId);
      }),

    // ── CO-2 · chains ──
    financeChains: (id, departmentId) => mapErrors(() => chainsOf(id, departmentId)),
    approverCandidates: (id, departmentId) => mapErrors(() => approverCandidates(id, departmentId)),

    saveFinanceChain: (id, departmentId, kind, input) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const path = { id, scopeId: scope.scopeId };
        if (input.steps.length < 1 || input.steps.length > MAX_STEPS) invalid("steps-range");
        if (input.steps.some((step) => !step.label.trim())) invalid("step-label");
        // The server refuses a chain in which one person holds two places (as primary or alternate).
        const named = input.steps.flatMap((step) => [step.primary.accessId, step.alternate?.accessId].filter((value): value is string => !!value));
        if (new Set(named).size !== named.length) invalid("distinct-reviewers");
        const title = (input.title.trim() || WORKFLOW_TITLE[kind]).slice(0, 300);
        if (input.draftId) {
          const current = await versionTag(id, scope.scopeId, input.draftId);
          const send = () =>
            api.request("patch", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflow-versions/{target}`, {
              path: { ...path, target: input.draftId! },
              header: { "If-Match": current.tag },
              body: { title, steps: stepBody(input.steps) },
            });
          await conflictAware(() => onConflictReason(() => retryOnConflict(send, async () => Object.assign(current, await versionTag(id, scope.scopeId, input.draftId!))), CHAIN_CONFLICTS));
          return refreshed(() => chainsOf(id, departmentId));
        }
        const workflows = await list<ApiWorkflow>(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflows`, { path, query: { limit: PAGE, after } })).data);
        let workflow = workflows.find((row) => row.kind === KIND_API[kind]);
        if (!workflow) {
          workflow = (
            await api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflows`, {
              path,
              header: { "Idempotency-Key": newIdempotencyKey() },
              body: { id: crypto.randomUUID(), title: WORKFLOW_TITLE[kind], kind: KIND_API[kind] },
            })
          ).data;
        }
        // Re-read the workflow itself before adding a version to it: its kind decides which requests the version can serve.
        const stored = (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflows/{target}`, { path: { ...path, target: workflow.id } })).data;
        if (stored.kind !== KIND_API[kind]) throw new RepositoryError("conflict", "kind-mismatch");
        await onConflictReason(
          () =>
            api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflows/{target}/versions`, {
              path: { ...path, target: workflow.id },
              header: { "Idempotency-Key": newIdempotencyKey() },
              body: { id: crypto.randomUUID(), title, steps: stepBody(input.steps) },
            }),
          CHAIN_CONFLICTS,
        );
        return refreshed(() => chainsOf(id, departmentId));
      }),

    setFinanceChainState: (id, departmentId, versionId, state) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = await versionTag(id, scope.scopeId, versionId);
        const send = () =>
          state === "published"
            ? api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflow-versions/{target}/publish`, { path: { id, scopeId: scope.scopeId, target: versionId }, header: { "If-Match": current.tag }, body: {} })
            : api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-workflow-versions/{target}/archive`, { path: { id, scopeId: scope.scopeId, target: versionId }, header: { "If-Match": current.tag }, body: {} });
        await conflictAware(() => onConflictReason(() => retryOnConflict(send, async () => Object.assign(current, await versionTag(id, scope.scopeId, versionId))), CHAIN_CONFLICTS));
        return refreshed(() => chainsOf(id, departmentId));
      }),

    // ── CO-2 · amount policies ──
    approvalPolicies: (id, departmentId) => mapErrors(async () => policiesOf(id, await scopeFor(id, departmentId))),

    createApprovalPolicy: (id, departmentId, kind, input) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const currency = await deps.currencyOf(id);
        if (!currency) invalid("currency-not-set");
        if (input.tiers.length < 1) invalid("tiers-required");
        for (const tier of input.tiers) if (!Number.isFinite(tier.minimum) || tier.minimum < 0 || (tier.maximum !== null && tier.maximum <= tier.minimum)) invalid("tier-range");
        const { data } = await onConflictReason(
          () =>
            api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-policies`, {
              path: { id, scopeId: scope.scopeId },
              header: { "Idempotency-Key": newIdempotencyKey() },
              body: {
                id: crypto.randomUUID(),
                kind: KIND_API[kind],
                effectiveFrom: input.effectiveFrom,
                effectiveUntil: input.effectiveUntil,
                rules: input.tiers.map((tier) => ({
                  currency: currency!,
                  minimum: String(tier.minimum),
                  maximum: tier.maximum === null ? null : String(tier.maximum),
                  categoryId: tier.categoryId,
                  workflowVersionId: tier.workflowVersionId,
                  escalateAfterSeconds: tier.escalateAfterHours === null ? null : Math.round(tier.escalateAfterHours * 3600),
                })),
              },
            }),
          POLICY_CONFLICTS,
        );
        return toPolicy(data, scope.departmentId);
      }),

    setApprovalPolicyState: (id, departmentId, policyId, state) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const find = async () => (await policiesOf(id, scope)).find((row) => row.id === policyId);
        let row = await find();
        if (!row) throw new RepositoryError("not-found", "Policy not found");
        const send = () =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approval-policies/{policyId}/state`, {
            path: { id, scopeId: scope.scopeId, policyId },
            header: { "If-Match": revisionTag(row!.revision) },
            body: { state: state === "published" ? "PUBLISHED" : "ARCHIVED" },
          });
        await conflictAware(() =>
          onConflictReason(
            () =>
              retryOnConflict(send, async () => {
                row = (await find()) ?? row;
              }),
            POLICY_CONFLICTS,
          ),
        );
        return refreshed(() => policiesOf(id, scope));
      }),

    // ── CO-2 · delegations (financial only: approving on someone's behalf for one chain version and a window) ──
    approvalDelegations: (id, departmentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await list<ApiDelegation>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/approval-delegations", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data);
        return rows.map((row) => toDelegation(row, scope.departmentId));
      }),

    createApprovalDelegation: (id, departmentId, input) =>
      mapErrors(async () => {
        if (Date.parse(input.validFrom) >= Date.parse(input.expiresAt)) invalid("window");
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/approval-delegations`, {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { id: crypto.randomUUID(), delegate: { accessId: input.delegate.accessId, generation: input.delegate.generation }, workflowVersionId: input.workflowVersionId, validFrom: input.validFrom, expiresAt: input.expiresAt },
        });
        return toDelegation(data, scope.departmentId);
      }),

    revokeApprovalDelegation: (id, departmentId, delegationId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const find = async () =>
          (await list<ApiDelegation>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/approval-delegations", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data)).find((row) => row.id === delegationId);
        let row = await find();
        if (!row) throw new RepositoryError("not-found", "Delegation not found");
        const send = () =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/approval-delegations/{delegationId}/revoke`, { path: { id, scopeId: scope.scopeId, delegationId }, header: { "If-Match": revisionTag(row!.revision) }, body: {} });
        await conflictAware(() =>
          retryOnConflict(send, async () => {
            row = (await find()) ?? row;
          }),
        );
        return toDelegation((await find()) ?? row, scope.departmentId);
      }),

    // ── CO-2 · approval state, escalation, restart and timeline ──
    approvalActionState: (id, departmentId, approvalId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approvals/{approvalId}/action-state`, { path: { id, scopeId: scope.scopeId, approvalId } });
        return { approve: data.can.approve, reject: data.can.reject, escalate: data.can.escalate, restart: data.can.restart } satisfies ApprovalActionState;
      }),

    escalateApproval: (id, departmentId, approvalId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = async () => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approvals/{target}`, { path: { id, scopeId: scope.scopeId, target: approvalId } })).data;
        let approval = await current();
        const send = () =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approvals/{target}/escalate`, { path: { id, scopeId: scope.scopeId, target: approvalId }, header: { "If-Match": revisionTag(approval.revision) }, body: {} });
        await conflictAware(() =>
          retryOnConflict(send, async () => {
            approval = await current();
          }),
        );
      }),

    restartApproval: (id, departmentId, approvalId, workflowVersionId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = async () => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approvals/{target}`, { path: { id, scopeId: scope.scopeId, target: approvalId } })).data;
        let approval = await current();
        const send = () =>
          api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approvals/{target}/restart`, { path: { id, scopeId: scope.scopeId, target: approvalId }, header: { "If-Match": revisionTag(approval.revision) }, body: { workflowVersionId } });
        await conflictAware(() =>
          onConflictReason(
            () =>
              retryOnConflict(send, async () => {
                approval = await current();
              }),
            { APPROVAL_POLICY_WORKFLOW_MISMATCH: new RepositoryError("conflict", "policy-chain-mismatch") },
          ),
        );
      }),

    approvalTimeline: (id, departmentId, approvalId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await list(async (after) => (await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/approvals/{approvalId}/timeline`, { path: { id, scopeId: scope.scopeId, approvalId }, query: { limit: PAGE, after } })).data);
        return rows.map(
          (row): ApprovalTimelineRow => ({
            id: row.id,
            at: row.createdAt,
            action: row.action,
            actorName: null,
            reviewerName: row.reviewer?.displayName ?? null,
            reason: row.reason,
            viaDelegation: row.delegationId !== null,
            resultingStatus: row.resultingStatus,
          }),
        );
      }),

    // ── CO-2 · budget change requests sent through a chain ──
    submitBudgetChangeForApproval: (id, departmentId, requestId, route) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const path = { id, scopeId: scope.scopeId, requestId };
        const { data, etag } = await api.request("get", `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-change-requests/{requestId}`, { path });
        const tag = etag ?? revisionTag(data.revision);
        if (route.kind === "reviewer") invalid("route-unsupported");
        const chosen = route.kind === "chain" ? route.workflowVersionId : null;
        await onConflictReason(
          () =>
            chosen === null
              ? api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-change-requests/{requestId}/submit-by-policy`, { path, header: { "If-Match": tag } })
              : api.request("post", `/api/v1/companies/{id}/contexts/{scopeId}/finance/budget-change-requests/{requestId}/bind-workflow`, { path, header: { "If-Match": tag }, body: { workflowVersionId: chosen } }),
          {
            APPROVAL_POLICY_REQUIRED: new RepositoryError("conflict", route.kind === "policy" ? "no-policy" : "policy-applies"),
            APPROVAL_POLICY_WORKFLOW_MISMATCH: new RepositoryError("conflict", "policy-chain-mismatch"),
            APPROVAL_ALREADY_BOUND: new RepositoryError("conflict", "already-submitted"),
          },
        );
      }),
  };
}

