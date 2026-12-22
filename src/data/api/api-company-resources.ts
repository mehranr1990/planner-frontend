import { type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { CompanyRepository } from "../company-repositories";
import {
  rolesOverlap,
  type AllocationRow,
  type AvailabilityRow,
  type CustodyRow,
  type MaintenanceRow,
  type MemberOption,
  type ResourceFlowRepository,
  type ResourceRequestEvent,
  type ResourceRequestRow,
  type ResourceRoleName,
  type ResourceRow,
  type ResourceTypeRow,
  type ResourceWorkflowRow,
  type RoomRow,
  type UsageLine,
  type WorkflowStep,
} from "../company-resource-repo";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { invalid, isConflict, mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * P06-C · CO-5 live adapter: resource types, approval workflows, resources and rooms, requests, allocations,
 * custody, maintenance, the usage report and the per-member availability (a capacity input).
 *
 * What the Backend allows (read from its source):
 * - Writing types, workflows, resources, rooms, allocations, custody and maintenance needs the "manage" authority of the
 *   context: an Owner or Org Admin anywhere, or a Dept Manager inside their own department (never the root). Any member
 *   except a Viewer may request a resource and edit their own availability.
 * - A request is accepted only when the resource has a type with a PUBLISHED workflow (else a plain 409); it binds that
 *   version, runs its role steps in order, is never decided by its requester, and is allocated only by the final
 *   approval (which re-checks overlap, open custody and open maintenance). This adapter never creates an allocation for
 *   a request. A manager may allocate directly (the server's own manager rule).
 * - The reviewed reason codes (RESOURCE_UNAVAILABLE, RESOURCE_APPROVAL_WORKFLOW_REQUIRED, PHYSICAL_ASSET_REQUIRED,
 *   WORKFLOW_VERSION_IMMUTABLE, ASSET_TAG_CONFLICT, RETURN_DATE_INVALID, APPROVAL_ROLE_REQUIRED) are public (P06-C); any other
 *   409 stays a bare conflict and the RepositoryError names the operation's likely cause, never a guessed fact.
 *
 * Every write that changes one resource sends a revision read just before. A single-field safe write is re-sent once
 * only when the fresh read shows the revision really changed; a state change (publish, archive, cancel, return, retire,
 * custody return, maintenance state) is read fresh and sent once. A composite edit never replays: it stops at the first
 * refusal and reports what was saved. Creates carry one caller-supplied id used as resource id and Idempotency-Key.
 * A throttled (429) read waits the server's Retry-After once; a write is never replayed.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<P extends keyof paths, M extends "get" | "post" | "put" | "patch"> = ResponseDataIn<paths, P, M>;
type ApiType = Data<`${X}/resource-types`, "get">["items"][number];
type ApiWorkflow = Data<`${X}/resource-workflows/{versionId}`, "get">;
type ApiResource = Data<`${X}/resources`, "get">["items"][number];
type ApiRoom = Data<`${X}/rooms`, "get">["items"][number];
type ApiRequest = Data<`${X}/resource-requests`, "get">["items"][number];
type ApiAllocation = Data<`${X}/resources/{resourceId}/allocations`, "get">["items"][number];
type ApiCustody = Data<`${X}/resources/{resourceId}/custody`, "get">["items"][number];
type ApiMaintenance = Data<`${X}/resources/{resourceId}/maintenance`, "get">["items"][number];
type ApiAvailability = Data<`${X}/availability`, "get">["items"][number];
type ApiMember = Data<`${X}/members`, "get">["items"][number];

const PAGE = 100;
const SCOPES_TTL_MS = 30_000;
const MAX_WAIT_SECONDS = 30;
const TITLE_PROBES = 5;

/** Reasons the server may name once its allowlist grows (today they arrive as a bare 409 / 403). */
const REASONS: Readonly<Record<string, { code: RepositoryError["code"]; reason: string }>> = {
  RESOURCE_APPROVAL_WORKFLOW_REQUIRED: { code: "conflict", reason: "workflow-required" },
  RESOURCE_UNAVAILABLE: { code: "conflict", reason: "unavailable" },
  PHYSICAL_ASSET_REQUIRED: { code: "conflict", reason: "physical-asset-required" },
  WORKFLOW_VERSION_IMMUTABLE: { code: "conflict", reason: "workflow-immutable" },
  ASSET_TAG_CONFLICT: { code: "conflict", reason: "tag-taken" },
  RETURN_DATE_INVALID: { code: "invalid", reason: "return-date" },
  SELF_APPROVAL_FORBIDDEN: { code: "forbidden", reason: "self-approval" },
  APPROVAL_ROLE_REQUIRED: { code: "forbidden", reason: "role-required" },
};

/** The seam's error for a refused call; `conflictAs` names a bare 409 of this operation. */
function reasoned<T>(call: () => Promise<T>, conflictAs = "changed"): Promise<T> {
  return mapErrors(async () => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        for (const code of apiReasonCodes(error)) {
          const known = REASONS[code];
          if (known) throw new RepositoryError(known.code, known.reason);
        }
        if (error.status === 409) throw new RepositoryError("conflict", conflictAs);
      }
      throw error;
    }
  });
}

/** A throttled read waits the server's Retry-After (bounded) and is asked once more; writes never go through here. */
async function paced<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 429 && error.retryAfter !== undefined && error.retryAfter <= MAX_WAIT_SECONDS) {
      await new Promise((resolve) => setTimeout(resolve, error.retryAfter! * 1000));
      return call();
    }
    throw error;
  }
}

/** Reads fresh, sends; re-sends once only when the item really changed meanwhile (a 409 with the same revision is a state conflict). */
async function safeWrite<R extends { revision: number }, T>(read: () => Promise<R>, send: (current: R) => Promise<T>): Promise<T> {
  const first = await read();
  try {
    return await send(first);
  } catch (error) {
    if (!isConflict(error)) throw error;
    const fresh = await read();
    if (fresh.revision === first.revision) throw error;
    return send(fresh);
  }
}

const manages = (scope: FinanceScope) => scope.meRoles.some((role) => role === "OWNER" || role === "ORG_ADMIN" || (scope.departmentId !== null && role === "DEPT_MANAGER"));
const isHidden = (error: unknown) => error instanceof ApiHttpError && (error.status === 403 || error.status === 404);
/** A context the caller cannot open (403 / 404) reads as empty; a server error is never "nothing here". */
const hidden = <T>(error: unknown): T[] => {
  if (isHidden(error)) return [];
  throw error;
};

const ROLES: readonly ResourceRoleName[] = ["OWNER", "ORG_ADMIN", "DEPT_MANAGER"];

function checkSteps(steps: readonly WorkflowStep[]): void {
  if (steps.length < 1 || steps.length > 10) invalid("steps");
  for (const step of steps) {
    if (step.roles.length < 1 || step.roles.length > 3 || new Set(step.roles).size !== step.roles.length || step.roles.some((role) => !ROLES.includes(role))) invalid("steps");
  }
}

export function createCompanyResources(api: Client, scopesOf: (id: string) => Promise<FinanceScope[]>): Partial<CompanyRepository> & Partial<ResourceFlowRepository> {
  const memo = new Map<string, { at: number; scopes: Promise<FinanceScope[]> }>();
  const scopes = (id: string): Promise<FinanceScope[]> => {
    const hit = memo.get(id);
    if (hit && Date.now() - hit.at < SCOPES_TTL_MS) return hit.scopes;
    const next = scopesOf(id);
    memo.set(id, { at: Date.now(), scopes: next });
    next.catch(() => memo.delete(id));
    return next;
  };
  const scopeFor = async (id: string, departmentId: string | null): Promise<FinanceScope> => {
    const scope = (await scopes(id)).find((entry) => entry.departmentId === (departmentId || null));
    if (!scope) throw new RepositoryError("forbidden", "Not allowed");
    return scope;
  };
  /** The booking title revision the server last returned (no read exposes it; an unset title is revision 1). */
  const titleRevision = new Map<string, number>();

  const list = <T>(fetch: (after: string | undefined) => Promise<{ items: T[]; nextCursor: string | null }>) => pageAll<T>((after) => paced(() => fetch(after))).catch((error: unknown) => hidden<T>(error));

  // ── raw reads ──
  const typesIn = (id: string, scope: FinanceScope) =>
    list<ApiType>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resource-types", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data);
  const resourcesIn = (id: string, scope: FinanceScope) =>
    list<ApiResource>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data);
  const roomsIn = async (id: string, scope: FinanceScope, day: string): Promise<ApiRoom[]> =>
    paced(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/rooms", { path: { id, scopeId: scope.scopeId }, query: { day, timezone: getPlannerTimeZone() } })).data.items).catch((error: unknown) => hidden<ApiRoom>(error));
  const membersIn = (id: string, scope: FinanceScope) =>
    list<ApiMember>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/members", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data);
  const readResource = async (id: string, scope: FinanceScope, resourceId: string) =>
    (await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}", { path: { id, scopeId: scope.scopeId, resourceId } }))).data;
  const readAllocation = async (id: string, scope: FinanceScope, allocationId: string) =>
    (await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/allocations/{allocationId}", { path: { id, scopeId: scope.scopeId, allocationId } }))).data;
  const readWorkflow = async (id: string, scope: FinanceScope, versionId: string) =>
    (await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resource-workflows/{versionId}", { path: { id, scopeId: scope.scopeId, versionId } }))).data;
  const custodyIn = (id: string, scope: FinanceScope, resourceId: string) =>
    list<ApiCustody>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/custody", { path: { id, scopeId: scope.scopeId, resourceId }, query: { limit: PAGE, after } })).data);
  const maintenanceIn = (id: string, scope: FinanceScope, resourceId: string) =>
    list<ApiMaintenance>(async (after) =>
      (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/maintenance", { path: { id, scopeId: scope.scopeId, resourceId }, query: { limit: PAGE, after } })).data,
    );
  const availabilityIn = (id: string, scope: FinanceScope) =>
    list<ApiAvailability>(async (after) => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/availability", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data);

  const nameOf = (member: { displayName?: string | null }) => member.displayName ?? "";
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: getPlannerTimeZone() });

  // ── mappers ──
  const toType = (row: ApiType, scope: FinanceScope): ResourceTypeRow => ({ id: row.id, departmentId: scope.departmentId, departmentName: scope.name, title: row.title, revision: row.revision });
  const toWorkflow = (row: ApiWorkflow, scope: FinanceScope): ResourceWorkflowRow => ({
    id: row.id,
    typeId: row.typeId,
    departmentId: scope.departmentId,
    state: row.state === "DRAFT" ? "draft" : row.state === "PUBLISHED" ? "published" : "archived",
    steps: row.steps.map((step) => ({ roles: [...step.roles] })),
    publishedAt: row.publishedAt,
    revision: row.revision,
    updatedAt: row.updatedAt,
  });
  const toResource = (row: ApiResource, scope: FinanceScope, room: ApiRoom | undefined): ResourceRow => ({
    id: row.id,
    departmentId: scope.departmentId,
    departmentName: scope.name,
    typeId: row.typeId,
    title: row.title,
    description: row.description,
    state: row.state === "RETIRED" ? "retired" : "active",
    revision: row.revision,
    room: room ? { seats: room.seats, floor: room.floor, revision: room.revision } : null,
    canManage: manages(scope),
  });
  const toRequest = (row: ApiRequest, scope: FinanceScope, resourceNames: ReadonlyMap<string, string>, memberNames: ReadonlyMap<string, string>): ResourceRequestRow => {
    const state = row.state === "PENDING" ? "pending" : row.state === "APPROVED" ? "approved" : row.state === "REJECTED" ? "rejected" : "withdrawn";
    const mine = row.requester.accessId === scope.meAccessId;
    return {
      id: row.id,
      departmentId: scope.departmentId,
      departmentName: scope.name,
      resourceId: row.resourceId,
      resourceName: resourceNames.get(row.resourceId) ?? "",
      requesterAccessId: row.requester.accessId,
      requesterName: row.requester.displayName ?? memberNames.get(row.requester.accessId) ?? "",
      startAt: row.startAt,
      endAt: row.endAt,
      reason: row.reason,
      state,
      step: row.step,
      stepCount: row.stepCount,
      pendingRoles: [...row.pendingRoles],
      allocationId: row.allocationId,
      decidedAt: row.decidedAt,
      revision: row.revision,
      createdAt: row.createdAt,
      mine,
      canDecide: state === "pending" && !mine && rolesOverlap(row.pendingRoles, scope.meRoles),
    };
  };
  const toAllocation = (row: ApiAllocation, scope: FinanceScope): AllocationRow => ({
    id: row.id,
    resourceId: row.resourceId,
    memberAccessId: row.member.accessId,
    memberName: nameOf(row.member),
    startAt: row.startAt,
    endAt: row.endAt,
    state: row.state === "ALLOCATED" ? "allocated" : row.state === "CANCELED" ? "canceled" : "returned",
    endedAt: row.endedAt,
    revision: row.revision,
    mine: row.member.accessId === scope.meAccessId,
  });
  const toCustody = (row: ApiCustody): CustodyRow => ({
    id: row.id,
    resourceId: row.resourceId,
    memberName: nameOf(row.member),
    assignedAt: row.assignedAt,
    expectedReturnAt: row.expectedReturnAt,
    returnedAt: row.returnedAt,
    revision: row.revision,
  });
  const MAINTENANCE_STATE = { SCHEDULED: "scheduled", IN_PROGRESS: "in-progress", COMPLETED: "completed", CANCELED: "canceled" } as const;
  const toMaintenance = (row: ApiMaintenance): MaintenanceRow => ({
    id: row.id,
    resourceId: row.resourceId,
    kind: row.kind,
    reason: row.reason,
    scheduledAt: row.scheduledAt,
    completedAt: row.completedAt,
    responsibleName: nameOf(row.responsible),
    state: MAINTENANCE_STATE[row.state],
    revision: row.revision,
  });
  const toAvailability = (row: ApiAvailability, scope: FinanceScope, names: ReadonlyMap<string, string>): AvailabilityRow => ({
    id: row.id,
    memberAccessId: row.member.accessId,
    memberName: row.member.displayName ?? names.get(row.member.accessId) ?? "",
    date: row.date,
    timezone: row.timezone,
    availableMinutes: row.availableMinutes,
    revision: row.revision,
    mine: row.member.accessId === scope.meAccessId,
  });

  const nameMaps = async (id: string, scope: FinanceScope) => {
    const [resources, members] = await Promise.all([resourcesIn(id, scope), membersIn(id, scope)]);
    return { resources: new Map(resources.map((row) => [row.id, row.title])), members: new Map(members.map((row) => [row.id, row.displayName ?? ""])) };
  };

  async function requestRows(id: string, scope: FinanceScope, state?: ResourceRequestRow["state"]): Promise<ResourceRequestRow[]> {
    const items = await list<ApiRequest>(async (after) =>
      (
        await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resource-requests", {
          path: { id, scopeId: scope.scopeId },
          query: { limit: PAGE, after, ...(state ? { state: state.toUpperCase() as "PENDING" } : {}) },
        })
      ).data,
    );
    if (!items.length) return [];
    const names = await nameMaps(id, scope);
    return items.map((row) => toRequest(row, scope, names.resources, names.members));
  }

  const memberRef = (member: { accessId: string; generation: number }) => ({ accessId: member.accessId, generation: member.generation });
  const instant = (value: string) => {
    if (Number.isNaN(Date.parse(value))) invalid("dates");
    return new Date(value).toISOString();
  };
  const ordered = (from: string, to: string) => {
    const start = instant(from);
    const end = instant(to);
    if (Date.parse(start) >= Date.parse(end)) invalid("dates");
    return { start, end };
  };

  return {
    // ── Types ──
    resourceTypeRows: (id) =>
      mapErrors(async () => (await Promise.all((await scopes(id)).map(async (scope) => (await typesIn(id, scope)).map((row) => toType(row, scope))))).flat()),

    renameResourceType: (id, departmentId, typeId, title) =>
      reasoned(async () => {
        const text = title.trim();
        if (!text) invalid("title-required");
        const scope = await scopeFor(id, departmentId);
        const read = async () => {
          const row = (await typesIn(id, scope)).find((entry) => entry.id === typeId);
          if (!row) throw new RepositoryError("not-found", "Not found");
          return row;
        };
        const { data } = await safeWrite(read, (current) =>
          api.request("patch", "/api/v1/companies/{id}/contexts/{scopeId}/resource-types/{typeId}", {
            path: { id, scopeId: scope.scopeId, typeId },
            header: { "If-Match": revisionTag(current.revision) },
            body: { title: text.slice(0, 300) },
          }),
        );
        return toType(data, scope);
      }),

    // ── Workflows (manager-only reads and writes) ──
    resourceWorkflows: (id, departmentId, typeId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const items = await list<ApiWorkflow>(async (after) =>
          (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resource-workflows", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after, typeId } })).data,
        );
        return items.map((row) => toWorkflow(row, scope));
      }),

    createResourceWorkflow: (id, departmentId, input) =>
      reasoned(async () => {
        checkSteps(input.steps);
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resource-workflows", {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, typeId: input.typeId, steps: input.steps.map((step) => ({ roles: step.roles })) },
        });
        return toWorkflow(data, scope);
      }),

    saveResourceWorkflow: (id, departmentId, versionId, steps) =>
      reasoned(async () => {
        checkSteps(steps);
        const scope = await scopeFor(id, departmentId);
        const read = async () => {
          const row = await readWorkflow(id, scope, versionId);
          if (row.state !== "DRAFT") throw new RepositoryError("conflict", "workflow-immutable");
          return row;
        };
        const { data } = await safeWrite(read, (current) =>
          api.request("patch", "/api/v1/companies/{id}/contexts/{scopeId}/resource-workflows/{versionId}", {
            path: { id, scopeId: scope.scopeId, versionId },
            header: { "If-Match": revisionTag(current.revision) },
            body: { steps: steps.map((step) => ({ roles: step.roles })) },
          }),
        );
        return toWorkflow(data, scope);
      }, "workflow-immutable"),

    publishResourceWorkflow: (id, departmentId, versionId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = await readWorkflow(id, scope, versionId);
        if (current.state !== "DRAFT") throw new RepositoryError("conflict", "workflow-immutable");
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resource-workflows/{versionId}/publish", {
          path: { id, scopeId: scope.scopeId, versionId },
          header: { "If-Match": revisionTag(current.revision) },
          body: {},
        });
        return toWorkflow(data, scope);
      }, "workflow-immutable"),

    archiveResourceWorkflow: (id, departmentId, versionId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = await readWorkflow(id, scope, versionId);
        if (current.state === "ARCHIVED") throw new RepositoryError("conflict", "workflow-immutable");
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resource-workflows/{versionId}/archive", {
          path: { id, scopeId: scope.scopeId, versionId },
          header: { "If-Match": revisionTag(current.revision) },
          body: {},
        });
        return toWorkflow(data, scope);
      }, "workflow-immutable"),

    // ── Resources and rooms ──
    resourceRows: (id) =>
      mapErrors(async () => {
        const day = today();
        const perScope = await Promise.all(
          (await scopes(id)).map(async (scope) => {
            const [items, rooms] = await Promise.all([resourcesIn(id, scope), roomsIn(id, scope, day)]);
            const byId = new Map(rooms.map((room) => [room.id, room]));
            return items.map((row) => toResource(row, scope, byId.get(row.id)));
          }),
        );
        return perScope.flat();
      }),

    resourceAssetTag: (id, departmentId, resourceId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        return (await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/asset-tag", { path: { id, scopeId: scope.scopeId, resourceId } }))).data.assetTag;
      }),

    // Composite edit: title / description, then type, then asset tag, each on the revision the previous call returned.
    // A refusal stops the sequence ("partial" when something was already saved); nothing is replayed.
    updateResourceRow: (id, departmentId, resourceId, patch) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const path = { id, scopeId: scope.scopeId, resourceId };
        const current = await readResource(id, scope, resourceId);
        if (current.state !== "ACTIVE") throw new RepositoryError("conflict", "resource-retired");
        let revision = current.revision;
        let saved = false;
        const step = async <T extends { revision: number }>(conflictAs: string, send: () => Promise<{ data: T }>) => {
          try {
            const { data } = await send();
            revision = data.revision;
            saved = true;
          } catch (error) {
            const mapped = await reasoned(() => Promise.reject(error), conflictAs).catch((reason: unknown) => reason);
            if (saved && mapped instanceof RepositoryError) throw new RepositoryError("partial", mapped.message);
            throw mapped;
          }
        };
        const title = patch.title?.trim();
        if (patch.title !== undefined && !title) invalid("title-required");
        const body: { title?: string; description?: string | null } = {};
        if (title !== undefined && title !== current.title) body.title = title.slice(0, 300);
        if (patch.description !== undefined && (patch.description?.trim() || null) !== current.description) body.description = patch.description?.trim().slice(0, 10000) || null;
        if (Object.keys(body).length) {
          await step("changed", () => api.request("patch", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}", { path, header: { "If-Match": revisionTag(revision) }, body }));
        }
        if (patch.typeId !== undefined && patch.typeId !== current.typeId) {
          await step("changed", () => api.request("put", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/type", { path, header: { "If-Match": revisionTag(revision) }, body: { typeId: patch.typeId! } }));
        }
        if (patch.assetTag !== undefined) {
          const tag = patch.assetTag?.trim().slice(0, 100) || null;
          const existing = (await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/asset-tag", { path }))).data.assetTag;
          if (tag !== existing) await step("tag-taken", () => api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/asset-tag", { path, header: { "If-Match": revisionTag(revision) }, body: { assetTag: tag } }));
        }
      }),

    retireResourceRow: (id, departmentId, resourceId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = await readResource(id, scope, resourceId);
        if (current.state !== "ACTIVE") throw new RepositoryError("conflict", "resource-retired");
        await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/retire", {
          path: { id, scopeId: scope.scopeId, resourceId },
          header: { "If-Match": revisionTag(current.revision) },
          body: {},
        });
      }, "retire-blocked"),

    setRoomProfile: (id, departmentId, resourceId, profile) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        if (profile.seats !== null && (!Number.isInteger(profile.seats) || profile.seats < 1 || profile.seats > 100000)) invalid("seats");
        const floor = profile.floor?.trim().slice(0, 60) || null;
        // The profile revision is 1 until the first save; the rooms read returns it afterwards.
        const read = async () => ({ revision: (await roomsIn(id, scope, today())).find((room) => room.id === resourceId)?.revision ?? 1 });
        await safeWrite(read, (current) =>
          api.request("put", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/room", {
            path: { id, scopeId: scope.scopeId, resourceId },
            header: { "If-Match": revisionTag(current.revision) },
            body: { seats: profile.seats, floor },
          }),
        );
      }),

    roomRows: (id, day) =>
      mapErrors(async () =>
        (
          await Promise.all(
            (await scopes(id)).map(async (scope) =>
              (await roomsIn(id, scope, day)).map(
                (room): RoomRow => ({
                  id: room.id,
                  departmentId: scope.departmentId,
                  departmentName: scope.name,
                  name: room.name,
                  seats: room.seats,
                  floor: room.floor,
                  revision: room.revision,
                  bookings: room.bookings.map((booking) => ({ id: booking.id, from: booking.from, to: booking.to, title: booking.title, mine: booking.mine })),
                  canManage: manages(scope),
                }),
              ),
            ),
          )
        ).flat(),
      ),

    scopeMembers: (id, departmentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        return (await membersIn(id, scope)).filter((member) => member.state === "ACTIVE").map((member): MemberOption => ({ accessId: member.id, generation: member.generation, name: member.displayName ?? "" }));
      }),

    // ── Requests ──
    resourceRequestRows: (id, state) =>
      mapErrors(async () => (await Promise.all((await scopes(id)).map((scope) => requestRows(id, scope, state)))).flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt))),

    resourceRequestHistory: (id, departmentId, requestId) =>
      mapErrors(async (): Promise<ResourceRequestEvent[]> => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resource-requests/{requestId}/history", { path: { id, scopeId: scope.scopeId, requestId } }));
        return data.items.map((event) => ({
          id: event.id,
          kind: event.kind === "SUBMIT" ? "submit" : event.kind === "APPROVE" ? "approve" : event.kind === "REJECT" ? "reject" : "withdraw",
          step: event.step,
          reason: event.reason,
          actorName: event.actorDisplayName ?? "",
          createdAt: event.createdAt,
        }));
      }),

    // The server accepts a request only for an active resource with a typed, published workflow that is free for the
    // window; any refusal is a 409 whose reason is not public. Whole-resource availability is never predicted here.
    submitResourceRequest: (id, departmentId, resourceId, input) =>
      reasoned(async () => {
        const { start, end } = ordered(input.startAt, input.endAt);
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/requests", {
          path: { id, scopeId: scope.scopeId, resourceId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, startAt: start, endAt: end, reason: input.reason.trim().slice(0, 2000) || null },
        });
        return toRequest(data, scope, new Map(), new Map());
      }, "request-refused"),

    // ── Allocations ──
    resourceAllocations: (id, departmentId, resourceId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const [items, members] = await Promise.all([
          list<ApiAllocation>(async (after) =>
            (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/allocations", { path: { id, scopeId: scope.scopeId, resourceId }, query: { limit: PAGE, after } })).data,
          ),
          membersIn(id, scope),
        ]);
        const names = new Map(members.map((member) => [member.id, member.displayName ?? ""]));
        return items.map((row) => {
          const mapped = toAllocation(row, scope);
          return { ...mapped, memberName: mapped.memberName || names.get(mapped.memberAccessId) || "" };
        });
      }),

    allocateResource: (id, departmentId, resourceId, input) =>
      reasoned(async () => {
        const { start, end } = ordered(input.startAt, input.endAt);
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/allocations", {
          path: { id, scopeId: scope.scopeId, resourceId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, member: memberRef(input.member), startAt: start, endAt: end },
        });
        return toAllocation(data, scope);
      }, "unavailable"),

    cancelAllocation: (id, departmentId, allocationId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = await readAllocation(id, scope, allocationId);
        if (current.state !== "ALLOCATED") throw new RepositoryError("conflict", "allocation-changed");
        await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/allocations/{allocationId}/cancel", {
          path: { id, scopeId: scope.scopeId, allocationId },
          header: { "If-Match": revisionTag(current.revision) },
          body: {},
        });
      }, "allocation-changed"),

    // The server refuses a return before the allocation has started.
    returnAllocation: (id, departmentId, allocationId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = await readAllocation(id, scope, allocationId);
        if (current.state !== "ALLOCATED") throw new RepositoryError("conflict", "allocation-changed");
        await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/allocations/{allocationId}/return", {
          path: { id, scopeId: scope.scopeId, allocationId },
          header: { "If-Match": revisionTag(current.revision) },
          body: {},
        });
      }, "return-refused"),

    // Only the booker may set it. The title revision is 1 while unset and no read returns it afterwards: the last returned
    // one is kept for the session and a stale guess is bounded (a mismatched revision writes nothing).
    setAllocationTitle: (id, departmentId, allocationId, input) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const title = input.title?.trim().slice(0, 120) || null;
        let revision = titleRevision.get(allocationId) ?? 1;
        for (let attempt = 0; attempt < TITLE_PROBES; attempt += 1) {
          try {
            const { data } = await api.request("put", "/api/v1/companies/{id}/contexts/{scopeId}/allocations/{allocationId}/title", {
              path: { id, scopeId: scope.scopeId, allocationId },
              header: { "If-Match": revisionTag(revision) },
              body: { title, shared: input.shared },
            });
            titleRevision.set(allocationId, data.revision);
            return;
          } catch (error) {
            if (!isConflict(error)) throw error;
            if (attempt === 0) {
              const current = await readAllocation(id, scope, allocationId);
              if (current.state !== "ALLOCATED") throw new RepositoryError("conflict", "allocation-changed");
            }
            revision += 1;
          }
        }
        titleRevision.delete(allocationId);
        throw new RepositoryError("conflict", "title-revision");
      }, "allocation-changed"),

    // ── Custody ──
    resourceCustody: (id, departmentId, resourceId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        return (await custodyIn(id, scope, resourceId)).map(toCustody);
      }),

    issueCustody: (id, departmentId, resourceId, input) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/custody", {
          path: { id, scopeId: scope.scopeId, resourceId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, member: memberRef(input.member), expectedReturnAt: input.expectedReturnAt ? instant(input.expectedReturnAt) : null },
        });
        return toCustody(data);
      }, "asset-unavailable"),

    returnCustody: (id, departmentId, resourceId, custodyId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = (await custodyIn(id, scope, resourceId)).find((row) => row.id === custodyId);
        if (!current) throw new RepositoryError("not-found", "Not found");
        if (current.returnedAt) throw new RepositoryError("conflict", "custody-returned");
        await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/custody/{custodyId}/return", {
          path: { id, scopeId: scope.scopeId, resourceId, custodyId },
          header: { "If-Match": revisionTag(current.revision) },
          body: {},
        });
      }, "custody-returned"),

    // ── Maintenance ──
    resourceMaintenance: (id, departmentId, resourceId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        return (await maintenanceIn(id, scope, resourceId)).map(toMaintenance);
      }),

    scheduleMaintenance: (id, departmentId, resourceId, input) =>
      reasoned(async () => {
        const kind = input.kind.trim();
        if (!kind) invalid("kind-required");
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/maintenance", {
          path: { id, scopeId: scope.scopeId, resourceId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, kind: kind.slice(0, 100), reason: input.reason?.trim().slice(0, 2000) || null, scheduledAt: instant(input.scheduledAt), responsible: memberRef(input.responsible) },
        });
        return toMaintenance(data);
      }, "asset-unavailable"),

    changeMaintenanceState: (id, departmentId, resourceId, maintenanceId, state) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const current = (await maintenanceIn(id, scope, resourceId)).find((row) => row.id === maintenanceId);
        if (!current) throw new RepositoryError("not-found", "Not found");
        await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/resources/{resourceId}/maintenance/{maintenanceId}/state", {
          path: { id, scopeId: scope.scopeId, resourceId, maintenanceId },
          header: { "If-Match": revisionTag(current.revision) },
          body: { state: state === "in-progress" ? "IN_PROGRESS" : state === "completed" ? "COMPLETED" : "CANCELED" },
        });
      }, "maintenance-changed"),

    // ── Usage report ──
    resourceUsage: (id, departmentId, range) =>
      mapErrors(async () => {
        const { start, end } = ordered(range.from, range.to);
        if (Date.parse(end) - Date.parse(start) > 366 * 86_400_000) invalid("range");
        const scope = await scopeFor(id, departmentId);
        const { data } = await paced(() => api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/reports/resource-usage", { path: { id, scopeId: scope.scopeId }, query: { from: start, to: end } }));
        return data.items.map(
          (line): UsageLine => ({
            resourceId: line.resourceId,
            bookedMilliseconds: line.bookedMilliseconds,
            custodyMilliseconds: line.custodyMilliseconds,
            occupancyBasisPoints: line.occupancyBasisPoints,
            occupancyObserved: line.occupancyEvidence === "OBSERVED",
            custodyObserved: line.custodyEvidence === "OBSERVED",
          }),
        );
      }),

    // ── Member availability (capacity input) ──
    memberAvailability: (id, departmentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const [items, members] = await Promise.all([availabilityIn(id, scope), membersIn(id, scope)]);
        const names = new Map(members.map((member) => [member.id, member.displayName ?? ""]));
        return items.map((row) => toAvailability(row, scope, names)).sort((a, b) => b.date.localeCompare(a.date));
      }),

    createMemberAvailability: (id, departmentId, input) =>
      reasoned(async () => {
        if (input.availableMinutes !== null && (!Number.isInteger(input.availableMinutes) || input.availableMinutes < 0 || input.availableMinutes > 1440)) invalid("minutes");
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/availability", {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, member: memberRef(input.member), date: input.date, timezone: input.timezone, availableMinutes: input.availableMinutes },
        });
        return toAvailability(data, scope, new Map());
      }, "availability-exists"),

    updateMemberAvailability: (id, departmentId, row, availableMinutes) =>
      reasoned(async () => {
        if (availableMinutes !== null && (!Number.isInteger(availableMinutes) || availableMinutes < 0 || availableMinutes > 1440)) invalid("minutes");
        const scope = await scopeFor(id, departmentId);
        // No single read exists: the list is the fresh read.
        const read = async () => {
          const found = (await availabilityIn(id, scope)).find((entry) => entry.id === row.id);
          if (!found) throw new RepositoryError("not-found", "Not found");
          return found;
        };
        const { data } = await safeWrite(read, (current) =>
          api.request("patch", "/api/v1/companies/{id}/contexts/{scopeId}/availability/{availabilityId}", {
            path: { id, scopeId: scope.scopeId, availabilityId: row.id },
            header: { "If-Match": revisionTag(current.revision) },
            body: { availableMinutes },
          }),
        );
        return toAvailability(data, scope, new Map([[row.memberAccessId, row.memberName]]));
      }),
  };
}

