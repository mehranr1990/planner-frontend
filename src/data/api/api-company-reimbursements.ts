import type { ApiClientFor, ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import { parseDecimalInput } from "@/lib/locale/decimal";
import type { SubmitRoute } from "../company-domain";
import type {
  AcknowledgementCorrection,
  EligiblePaymentItem,
  PaymentAcknowledgement,
  PaymentRunRecord,
  ReimbursableExpense,
  ReimbursementBalance,
  ReimbursementEffect,
  ReimbursementFlowRepository,
  ReimbursementPerson,
  ReimbursementRequest,
} from "../company-reimbursement-repo";
import { RepositoryError } from "../repositories";
import { submitReasonOf } from "./api-company-submit";
import type { FinanceDeps, FinanceScope } from "./api-company-finance";
import {
  invalid,
  isConflict,
  mapErrors,
  pageAll,
  revisionTag,
} from "./api-shared";

/*
 * P06-B · CO-3 live adapter: reimbursement requests, payment runs, payment acknowledgements and corrections.
 * - Money is the API's exact decimal string end to end (typed amounts are normalised with `parseDecimalInput`, never Number).
 * - Every write that carries If-Match reads the resource first; a 409 is retried ONLY when the fresh read shows a different
 *   revision (a stale write), never when the server refused on business grounds. Creates carry a caller-stable Idempotency-Key
 *   (= the new resource's id), so a retry of the same action replays and never duplicates.
 * - Context resolution (the caller's seat per context) is memoised for a short time: a write does not cost a context walk.
 * - Refusals keep their status as the seam code: 403 forbidden (self-payment / not the claimant / not a manager), 409 conflict.
 *   The Backend strips most 409 reasons, so only the few it publishes are told apart.
 * - Nothing here moves money: a payment run / acknowledgement is an internal record.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<
  P extends keyof paths,
  M extends "get" | "post" | "patch",
> = ResponseDataIn<paths, P, M>;
type ApiRequest = Data<`${X}/reimbursements`, "get">["items"][number];
type ApiExpense = Data<`${X}/expenses`, "get">["items"][number];
type ApiBalance = Data<
  `${X}/expenses/{target}/reimbursement-balances`,
  "get"
>["items"][number];
type ApiEffect = Data<
  `${X}/reimbursements/{target}/history`,
  "get"
>["items"][number];
type ApiPayment = Data<`${X}/payment-acknowledgements/{target}`, "get">;
type ApiCorrection = Data<
  `${X}/payment-acknowledgements/{target}/corrections`,
  "get"
>["items"][number];
type ApiRun = Data<`${X}/finance/payment-runs/{runId}`, "get">;
type ApiPerson = {
  accessId: string;
  generation: number;
  displayName?: string | null;
};

const PAGE = 100;
const SCOPE_TTL_MS = 30_000;

const REQUEST_STATE: Record<
  ApiRequest["state"],
  ReimbursementRequest["state"]
> = {
  DRAFT: "draft",
  SUBMITTED: "submitted",
  APPROVED: "approved",
  REJECTED: "rejected",
  CANCELED: "canceled",
  CLOSED: "closed",
  INVALIDATED: "invalidated",
};
const SETTLEMENT: Record<
  ApiRequest["settlement"],
  ReimbursementRequest["settlement"]
> = { UNACKNOWLEDGED: "unacknowledged", PARTIAL: "partial", FULL: "full" };
const EFFECT_KIND: Record<ApiEffect["kind"], ReimbursementEffect["kind"]> = {
  INITIAL: "initial",
  APPROVAL: "approval",
  PROPOSE: "propose",
  ACKNOWLEDGE: "acknowledge",
  DISPUTE: "dispute",
  CANCEL: "cancel",
  CLOSE: "close",
  CORRECTION: "correction",
  SUPERSEDE: "supersede",
};
const PAYMENT_STATE: Record<
  ApiPayment["state"],
  PaymentAcknowledgement["state"]
> = {
  PROPOSED: "proposed",
  ACKNOWLEDGED: "acknowledged",
  DISPUTED: "disputed",
  CANCELED: "canceled",
  INVALIDATED: "invalidated",
};
const CORRECTION_STATE: Record<
  ApiCorrection["state"],
  AcknowledgementCorrection["state"]
> = {
  PROPOSED: "proposed",
  ACKNOWLEDGED: "acknowledged",
  DECLINED: "declined",
  CANCELED: "canceled",
};
const RUN_STATE: Record<ApiRun["state"], PaymentRunRecord["state"]> = {
  OPEN: "open",
  CONFIRMED: "confirmed",
  CANCELED: "canceled",
};

const personOf = (person: ApiPerson): ReimbursementPerson => ({
  accessId: person.accessId,
  name: person.displayName ?? "",
});

/** The seam's reasons for the few 409s the Backend publishes; every other 409 stays a plain "conflict". */
const REASONS: Readonly<
  Record<string, { code: RepositoryError["code"]; reason: string }>
> = {
  INVALID_EXACT_MONEY: { code: "invalid", reason: "invalid-money" },
  NOT_ELIGIBLE: { code: "conflict", reason: "not-eligible" },
  RUN_CLOSED: { code: "conflict", reason: "run-closed" },
  RUN_ITEM_CHANGED: { code: "conflict", reason: "run-item-changed" },
  REIMBURSEMENT_BALANCE_CONFLICT: {
    code: "conflict",
    reason: "balance-conflict",
  },
  REIMBURSEMENT_SOURCE_SUPERSEDED: {
    code: "conflict",
    reason: "source-superseded",
  },
  EFFECTIVE_APPROVED_EXPENSE_REQUIRED: {
    code: "conflict",
    reason: "approved-expense-required",
  },
  DUPLICATE_ITEM: { code: "conflict", reason: "duplicate-item" },
  COMPANY_CURRENCY_MISMATCH: { code: "conflict", reason: "currency-mismatch" },
  SELF_PAYMENT_FORBIDDEN: { code: "forbidden", reason: "self-payment" },
  SELF_APPROVAL_FORBIDDEN: { code: "forbidden", reason: "self-approval" },
};

function refused(error: unknown): never {
  if (
    error instanceof ApiHttpError &&
    (error.status === 409 || error.status === 403)
  ) {
    for (const code of apiReasonCodes(error)) {
      const known = REASONS[code];
      if (known) throw new RepositoryError(known.code, known.reason);
    }
    if (error.status === 409) throw new RepositoryError("conflict", "conflict");
  }
  throw error;
}

/** An exact positive decimal for the wire from what was typed (Persian digits and grouping allowed); never a Number. */
function exact(amount: string): string {
  const value = parseDecimalInput(amount, 4);
  if (!value) invalid("invalid-money");
  return value;
}

/** The API's own answer to "is this expected-hidden": 403 / 404 on a read of a context the caller cannot open reads as nothing. */
function orHidden<T>(fallback: T) {
  return (error: unknown): T => {
    if (
      error instanceof ApiHttpError &&
      (error.status === 403 || error.status === 404)
    )
      return fallback;
    throw error;
  };
}

/**
 * Reads the resource fresh, sends with its revision, and — only on a 409 whose fresh re-read shows a NEWER revision —
 * sends once more. An unchanged revision means the server refused on the merits: that refusal is reported, not replayed.
 */
async function writeFresh<R extends { revision: number }, T>(
  read: () => Promise<R>,
  send: (current: R) => Promise<T>,
): Promise<T> {
  const first = await read();
  try {
    return await send(first);
  } catch (error) {
    if (!isConflict(error)) throw error;
    const second = await read();
    if (second.revision === first.revision) throw error;
    return send(second);
  }
}

export function createCompanyReimbursements(
  api: Client,
  scopesOf: (id: string) => Promise<FinanceScope[]>,
  deps: FinanceDeps,
): Partial<ReimbursementFlowRepository> {
  void deps;
  const scopeCache = new Map<
    string,
    { at: number; scopes: Promise<FinanceScope[]> }
  >();
  const scopes = (id: string): Promise<FinanceScope[]> => {
    const hit = scopeCache.get(id);
    if (hit && Date.now() - hit.at < SCOPE_TTL_MS) return hit.scopes;
    const entry = { at: Date.now(), scopes: scopesOf(id) };
    scopeCache.set(id, entry);
    entry.scopes.catch(() => {
      if (scopeCache.get(id) === entry) scopeCache.delete(id);
    });
    return entry.scopes;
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
  /** Every call: seam errors for 400 / 403 / 404, 409 → conflict (with the few published reasons). */
  const guarded = <T>(call: () => Promise<T>) =>
    mapErrors(() => call().catch(refused));

  const toRequest = (
    scope: FinanceScope,
    row: ApiRequest,
  ): ReimbursementRequest => ({
    id: row.id,
    departmentId: scope.departmentId,
    contextName: scope.name,
    revision: row.revision,
    state: REQUEST_STATE[row.state],
    settlement: SETTLEMENT[row.settlement],
    beneficiary: personOf(row.beneficiary),
    mine: row.beneficiary.accessId === scope.meAccessId,
    amount: row.amount,
    reserved: row.reserved,
    acknowledged: row.acknowledged,
    pending: row.pending,
    currency: row.currency,
    scale: row.scale,
    expenseVersionId: row.expenseVersionId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
  const toPayment = (
    scope: FinanceScope,
    row: ApiPayment,
  ): PaymentAcknowledgement => ({
    id: row.id,
    requestId: row.requestId,
    revision: row.revision,
    state: PAYMENT_STATE[row.state],
    amount: row.amount,
    reference: row.reference,
    author: personOf(row.author),
    authorIsMe: row.author.accessId === scope.meAccessId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
  const toCorrection = (
    scope: FinanceScope,
    row: ApiCorrection,
  ): AcknowledgementCorrection => ({
    id: row.id,
    paymentId: row.paymentId,
    revision: row.revision,
    state: CORRECTION_STATE[row.state],
    amount: row.amount,
    reason: row.reason,
    author: personOf(row.author),
    authorIsMe: row.author.accessId === scope.meAccessId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
  const toRun = (scope: FinanceScope, row: ApiRun): PaymentRunRecord => ({
    id: row.id,
    departmentId: scope.departmentId,
    label: row.label,
    state: RUN_STATE[row.state],
    currency: row.currency,
    total: row.total,
    reference: row.reference,
    items: row.items.map((item) => ({
      reimbursementId: item.reimbursementId,
      amount: item.amount,
      acknowledgementId: item.acknowledgementId,
    })),
    closedAt: row.closedAt,
    revision: row.revision,
    createdAt: row.createdAt,
    can: { confirm: row.can.confirm, cancel: row.can.cancel },
  });

  const readRequest = async (
    id: string,
    scope: FinanceScope,
    requestId: string,
  ) =>
    (
      await api.request(
        "get",
        `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}`,
        { path: { id, scopeId: scope.scopeId, target: requestId } },
      )
    ).data;
  const readPayment = async (
    id: string,
    scope: FinanceScope,
    paymentId: string,
  ) =>
    (
      await api.request(
        "get",
        `/api/v1/companies/{id}/contexts/{scopeId}/payment-acknowledgements/{target}`,
        { path: { id, scopeId: scope.scopeId, target: paymentId } },
      )
    ).data;
  const readCorrections = (
    id: string,
    scope: FinanceScope,
    paymentId: string,
  ) =>
    pageAll<ApiCorrection>(
      async (after) =>
        (
          await api.request(
            "get",
            `/api/v1/companies/{id}/contexts/{scopeId}/payment-acknowledgements/{target}/corrections`,
            {
              path: { id, scopeId: scope.scopeId, target: paymentId },
              query: { limit: PAGE, after },
            },
          )
        ).data,
    );
  const readRun = async (id: string, scope: FinanceScope, runId: string) =>
    (
      await api.request(
        "get",
        `/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs/{runId}`,
        { path: { id, scopeId: scope.scopeId, runId } },
      )
    ).data;
  const correctionOf = async (
    id: string,
    scope: FinanceScope,
    paymentId: string,
    correctionId: string,
  ): Promise<ApiCorrection> => {
    const row = (await readCorrections(id, scope, paymentId)).find(
      (entry) => entry.id === correctionId,
    );
    if (!row) throw new RepositoryError("not-found", "Not found");
    return row;
  };

  /** A request write: fresh read → send with If-Match → the request as the server now has it. Raw: errors are not yet mapped. */
  const requestWriteRaw = async (
    id: string,
    departmentId: string | null,
    requestId: string,
    send: (scope: FinanceScope, tag: string) => Promise<unknown>,
  ) => {
    const scope = await scopeFor(id, departmentId);
    await writeFresh(
      () => readRequest(id, scope, requestId),
      (current) => send(scope, revisionTag(current.revision)),
    );
    return toRequest(scope, await readRequest(id, scope, requestId));
  };
  const requestWrite = (
    id: string,
    departmentId: string | null,
    requestId: string,
    send: (scope: FinanceScope, tag: string) => Promise<unknown>,
  ) => guarded(() => requestWriteRaw(id, departmentId, requestId, send));

  return {
    // ── Requests ─────────────────────────────────────────────────────────────
    reimbursementRequests: (id, departmentId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await pageAll<ApiRequest>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements`,
                {
                  path: { id, scopeId: scope.scopeId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        ).catch(orHidden([] as ApiRequest[]));
        return rows.map((row) => toRequest(scope, row));
      }),

    reimbursementRequest: (id, departmentId, requestId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        return toRequest(scope, await readRequest(id, scope, requestId));
      }),

    reimbursableExpenses: (id, departmentId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await pageAll<ApiExpense>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/expenses`,
                {
                  path: { id, scopeId: scope.scopeId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        ).catch(orHidden([] as ApiExpense[]));
        // Only an APPROVED expense whose effective version the caller paid can be claimed (Backend: eligibleSource).
        return rows
          .filter(
            (row) =>
              row.state === "APPROVED" &&
              row.effectiveVersionId !== null &&
              row.current.id === row.effectiveVersionId &&
              row.current.payer?.accessId === scope.meAccessId,
          )
          .map((row): ReimbursableExpense => ({
            id: row.id,
            departmentId: scope.departmentId,
            title: row.current.vendor ?? "",
            amount: row.current.amount,
            currency: row.current.currency,
            scale: row.current.scale,
            date: row.current.occurredDate,
            effectiveVersionId: row.effectiveVersionId!,
          }));
      }),

    reimbursementBalances: (id, departmentId, expenseId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        try {
          const rows = await pageAll<ApiBalance>(
            async (after) =>
              (
                await api.request(
                  "get",
                  `/api/v1/companies/{id}/contexts/{scopeId}/expenses/{target}/reimbursement-balances`,
                  {
                    path: { id, scopeId: scope.scopeId, target: expenseId },
                    query: { limit: PAGE, after },
                  },
                )
              ).data,
          );
          return rows.map((row): ReimbursementBalance => ({
            beneficiaryName: row.beneficiaryDisplayName ?? null,
            currency: row.currency,
            scale: row.scale,
            entitlement: row.entitlement,
            reserved: row.reserved,
            acknowledged: row.acknowledged,
            pending: row.pending,
            available: row.available,
            excess: row.excess,
            reconciliationRequired: row.reconciliationRequired,
          }));
        } catch (error) {
          // Balances are a manager read: anyone else is told nothing here, and the server checks the amount on create.
          if (error instanceof ApiHttpError && error.status === 403)
            return null;
          throw error;
        }
      }),

    createReimbursement: (id, departmentId, input) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const amount = exact(input.amount);
        // The action key is the request's id AND the Idempotency-Key: the same action retried replays, a new action gets a new key.
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements`,
          {
            path: { id, scopeId: scope.scopeId },
            header: { "Idempotency-Key": input.actionKey },
            body: { id: input.actionKey, expenseId: input.expenseId, amount },
          },
        );
        return toRequest(scope, data);
      }),

    updateReimbursementAmount: (id, departmentId, requestId, amount) =>
      guarded(async () => {
        const value = exact(amount);
        return requestWriteRaw(id, departmentId, requestId, (scope, tag) =>
          api.request(
            "patch",
            `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}`,
            {
              path: { id, scopeId: scope.scopeId, target: requestId },
              header: { "If-Match": tag },
              body: { amount: value },
            },
          ),
        );
      }),

    submitReimbursement: (id, departmentId, requestId, route: SubmitRoute) => {
      if (route.kind === "reviewer")
        return Promise.reject(
          new RepositoryError("invalid", "route-unsupported"),
        );
      const send = (scope: FinanceScope, tag: string) =>
        route.kind === "policy"
          ? api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/finance/reimbursements/{requestId}/submit-by-policy`,
              {
                path: { id, scopeId: scope.scopeId, requestId },
                header: { "If-Match": tag },
              },
            )
          : api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}/submit`,
              {
                path: { id, scopeId: scope.scopeId, target: requestId },
                header: { "If-Match": tag },
                body: { workflowVersionId: route.workflowVersionId },
              },
            );
      return mapErrors(async () => {
        try {
          return await requestWriteRaw(id, departmentId, requestId, send);
        } catch (error) {
          // Routing refusals keep their reason (no policy applies, a policy names another chain, …) so the screen says why.
          const mapped = submitReasonOf(error, route);
          if (mapped) throw new RepositoryError(mapped.code, mapped.reason);
          throw error;
        }
      });
    },

    cancelReimbursement: (id, departmentId, requestId) =>
      requestWrite(id, departmentId, requestId, (scope, tag) =>
        api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}/cancel`,
          {
            path: { id, scopeId: scope.scopeId, target: requestId },
            header: { "If-Match": tag },
            body: {},
          },
        ),
      ),

    closeReimbursement: (id, departmentId, requestId) =>
      requestWrite(id, departmentId, requestId, (scope, tag) =>
        api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}/close`,
          {
            path: { id, scopeId: scope.scopeId, target: requestId },
            header: { "If-Match": tag },
            body: {},
          },
        ),
      ),

    reimbursementHistory: (id, departmentId, requestId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await pageAll<ApiEffect>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}/history`,
                {
                  path: { id, scopeId: scope.scopeId, target: requestId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        );
        return rows
          .map((row): ReimbursementEffect => ({
            id: row.id,
            kind: EFFECT_KIND[row.kind],
            createdAt: row.createdAt,
            by: row.createdByDisplayName ?? null,
            entitlement: row.entitlement,
            reserved: row.reserved,
            acknowledged: row.acknowledged,
            pending: row.pending,
          }))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }),

    // ── Payment acknowledgements (an internal record that a payment was made outside the app) ──
    paymentAcknowledgements: (id, departmentId, requestId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await pageAll<ApiPayment>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}/payment-acknowledgements`,
                {
                  path: { id, scopeId: scope.scopeId, target: requestId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        );
        return rows.map((row) => toPayment(scope, row));
      }),

    proposePaymentAcknowledgement: (id, departmentId, requestId, input) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const amount = exact(input.amount);
        const reference = input.reference.trim();
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/reimbursements/{target}/payment-acknowledgements`,
          {
            path: { id, scopeId: scope.scopeId, target: requestId },
            header: { "Idempotency-Key": input.actionKey },
            body: {
              id: input.actionKey,
              amount,
              reference: reference ? reference.slice(0, 300) : null,
            },
          },
        );
        return toPayment(scope, data);
      }),

    decidePaymentAcknowledgement: (id, departmentId, paymentId, decision) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        await writeFresh(
          () => readPayment(id, scope, paymentId),
          (current) =>
            api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/payment-acknowledgements/{target}/decision`,
              {
                path: { id, scopeId: scope.scopeId, target: paymentId },
                header: { "If-Match": revisionTag(current.revision) },
                body: {
                  decision:
                    decision === "acknowledge" ? "ACKNOWLEDGE" : "DISPUTE",
                },
              },
            ),
        );
        return toPayment(scope, await readPayment(id, scope, paymentId));
      }),

    cancelPaymentAcknowledgement: (id, departmentId, paymentId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        await writeFresh(
          () => readPayment(id, scope, paymentId),
          (current) =>
            api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/payment-acknowledgements/{target}/cancel`,
              {
                path: { id, scopeId: scope.scopeId, target: paymentId },
                header: { "If-Match": revisionTag(current.revision) },
                body: {},
              },
            ),
        );
        return toPayment(scope, await readPayment(id, scope, paymentId));
      }),

    acknowledgementCorrections: (id, departmentId, paymentId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        return (await readCorrections(id, scope, paymentId)).map((row) =>
          toCorrection(scope, row),
        );
      }),

    proposeAcknowledgementCorrection: (id, departmentId, paymentId, input) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const amount = exact(input.amount);
        const reason = input.reason.trim();
        if (!reason) invalid("reason-required");
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/payment-acknowledgements/{target}/corrections`,
          {
            path: { id, scopeId: scope.scopeId, target: paymentId },
            header: { "Idempotency-Key": input.actionKey },
            body: {
              id: input.actionKey,
              amount,
              reason: reason.slice(0, 1000),
            },
          },
        );
        return toCorrection(scope, data);
      }),

    decideAcknowledgementCorrection: (
      id,
      departmentId,
      paymentId,
      correctionId,
      decision,
    ) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        await writeFresh(
          () => correctionOf(id, scope, paymentId, correctionId),
          (current) =>
            api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/acknowledgement-corrections/{target}/decision`,
              {
                path: { id, scopeId: scope.scopeId, target: correctionId },
                header: { "If-Match": revisionTag(current.revision) },
                body: {
                  decision:
                    decision === "acknowledge" ? "ACKNOWLEDGE" : "DECLINE",
                },
              },
            ),
        );
        return toCorrection(
          scope,
          await correctionOf(id, scope, paymentId, correctionId),
        );
      }),

    cancelAcknowledgementCorrection: (
      id,
      departmentId,
      paymentId,
      correctionId,
    ) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        await writeFresh(
          () => correctionOf(id, scope, paymentId, correctionId),
          (current) =>
            api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/acknowledgement-corrections/{target}/cancel`,
              {
                path: { id, scopeId: scope.scopeId, target: correctionId },
                header: { "If-Match": revisionTag(current.revision) },
                body: {},
              },
            ),
        );
        return toCorrection(
          scope,
          await correctionOf(id, scope, paymentId, correctionId),
        );
      }),

    // ── Payment runs (managers; an internal batch record, no money moves) ──
    eligiblePaymentItems: (id, departmentId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const { items } = await api
          .request(
            "get",
            `/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs/eligible`,
            { path: { id, scopeId: scope.scopeId } },
          )
          .then(
            (result) => result.data,
            orHidden({
              items: [] as {
                reimbursementId: string;
                beneficiary: ApiPerson;
                amount: string;
                currency: string;
              }[],
            }),
          );
        return items.map((item): EligiblePaymentItem => ({
          reimbursementId: item.reimbursementId,
          beneficiaryName: item.beneficiary.displayName ?? "",
          amount: item.amount,
          currency: item.currency,
        }));
      }),

    listPaymentRuns: (id, departmentId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const rows = await pageAll<ApiRun>(
          async (after) =>
            (
              await api.request(
                "get",
                `/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs`,
                {
                  path: { id, scopeId: scope.scopeId },
                  query: { limit: PAGE, after },
                },
              )
            ).data,
        ).catch(orHidden([] as ApiRun[]));
        return rows.map((row) => toRun(scope, row));
      }),

    paymentRunRecord: (id, departmentId, runId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        return toRun(scope, await readRun(id, scope, runId));
      }),

    createPaymentRun: (id, departmentId, input) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const label = input.label.trim();
        if (!label) invalid("label-required");
        const ids = [...new Set(input.reimbursementIds)];
        if (ids.length === 0) invalid("items-required");
        const { data } = await api.request(
          "post",
          `/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs`,
          {
            path: { id, scopeId: scope.scopeId },
            header: { "Idempotency-Key": input.actionKey },
            body: {
              id: input.actionKey,
              label: label.slice(0, 200),
              reimbursementIds: ids,
            },
          },
        );
        return toRun(scope, data);
      }),

    confirmPaymentRun: (id, departmentId, runId, reference) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        const text = reference.trim();
        if (!text) invalid("reference-required");
        await writeFresh(
          () => readRun(id, scope, runId),
          (current) =>
            api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs/{runId}/confirm`,
              {
                path: { id, scopeId: scope.scopeId, runId },
                header: { "If-Match": revisionTag(current.revision) },
                body: { reference: text.slice(0, 300) },
              },
            ),
        );
        return toRun(scope, await readRun(id, scope, runId));
      }),

    cancelPaymentRun: (id, departmentId, runId) =>
      guarded(async () => {
        const scope = await scopeFor(id, departmentId);
        await writeFresh(
          () => readRun(id, scope, runId),
          (current) =>
            api.request(
              "post",
              `/api/v1/companies/{id}/contexts/{scopeId}/finance/payment-runs/{runId}/cancel`,
              {
                path: { id, scopeId: scope.scopeId, runId },
                header: { "If-Match": revisionTag(current.revision) },
                body: {},
              },
            ),
        );
        return toRun(scope, await readRun(id, scope, runId));
      }),
  };
}
