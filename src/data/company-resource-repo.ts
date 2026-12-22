/*
 * P06-C · CO-5 resource management (live only). Every method is optional on CompanyRepository and reported as
 * "unsupported" in demo mode, never faked. Every method addresses a context by `departmentId` (null = the company
 * root); resources, types, workflows and requests live in the context that owns them.
 *
 * Availability, overlap and approval are the server's: nothing here predicts a free slot, derives an approval or
 * turns a pending request into a booking. A request is accepted by the server only when the resource has a type with a
 * PUBLISHED workflow; it is approved only by the roles of its current step and never by its requester.
 */

export type ResourceRoleName = "OWNER" | "ORG_ADMIN" | "DEPT_MANAGER";
export type ResourceRequestState = "pending" | "approved" | "rejected" | "withdrawn";
export type WorkflowState = "draft" | "published" | "archived";

export interface ResourceTypeRow {
  id: string;
  departmentId: string | null;
  departmentName: string;
  title: string;
  revision: number;
}

export interface WorkflowStep {
  roles: ResourceRoleName[];
}

export interface ResourceWorkflowRow {
  id: string;
  typeId: string;
  departmentId: string | null;
  state: WorkflowState;
  steps: WorkflowStep[];
  publishedAt: string | null;
  revision: number;
  updatedAt: string;
}

export interface RoomProfile {
  /** Null = not entered; never inferred. */
  seats: number | null;
  floor: string | null;
  revision: number;
}

export interface ResourceRow {
  id: string;
  departmentId: string | null;
  departmentName: string;
  typeId: string | null;
  title: string;
  description: string | null;
  state: "active" | "retired";
  revision: number;
  /** Present when the resource is a room (has a room profile); custody and maintenance do not apply to rooms. */
  room: RoomProfile | null;
  /** The caller owns the manage authority in this context (Owner / Org Admin anywhere, Dept Manager in own department). */
  canManage: boolean;
}

export interface MemberOption {
  /** The member's access id. */
  accessId: string;
  generation: number;
  name: string;
}

export interface ResourceRequestRow {
  id: string;
  departmentId: string | null;
  departmentName: string;
  resourceId: string;
  resourceName: string;
  requesterAccessId: string;
  requesterName: string;
  startAt: string;
  endAt: string;
  reason: string | null;
  state: ResourceRequestState;
  step: number;
  stepCount: number;
  pendingRoles: ResourceRoleName[];
  allocationId: string | null;
  decidedAt: string | null;
  revision: number;
  createdAt: string;
  /** The caller wrote it (may withdraw while pending). */
  mine: boolean;
  /** The caller's effective roles overlap the pending step and the caller is not the requester (the server decides). */
  canDecide: boolean;
}

export interface ResourceRequestEvent {
  id: string;
  kind: "submit" | "approve" | "reject" | "withdraw";
  step: number | null;
  reason: string | null;
  actorName: string;
  createdAt: string;
}

export interface NewResourceRequestInput {
  /** One id per user action: resource id and Idempotency-Key, so a retry replays the same request. */
  actionId: string;
  startAt: string;
  endAt: string;
  reason: string;
}

export interface RoomRow {
  id: string;
  departmentId: string | null;
  departmentName: string;
  name: string;
  seats: number | null;
  floor: string | null;
  revision: number;
  bookings: { id: string; from: string; to: string; title: string | null; mine: boolean }[];
  canManage: boolean;
}

export interface AllocationRow {
  id: string;
  resourceId: string;
  memberAccessId: string;
  memberName: string;
  startAt: string;
  endAt: string;
  state: "allocated" | "canceled" | "returned";
  endedAt: string | null;
  revision: number;
  mine: boolean;
}

export interface NewAllocationInput {
  actionId: string;
  member: { accessId: string; generation: number };
  startAt: string;
  endAt: string;
}

export interface CustodyRow {
  id: string;
  resourceId: string;
  memberName: string;
  assignedAt: string;
  expectedReturnAt: string | null;
  returnedAt: string | null;
  revision: number;
}

export interface MaintenanceRow {
  id: string;
  resourceId: string;
  kind: string;
  reason: string | null;
  scheduledAt: string;
  completedAt: string | null;
  responsibleName: string;
  state: "scheduled" | "in-progress" | "completed" | "canceled";
  revision: number;
}

export interface UsageLine {
  resourceId: string;
  bookedMilliseconds: number;
  custodyMilliseconds: number;
  /** Basis points (0 to 10000); null when no booking was observed. */
  occupancyBasisPoints: number | null;
  occupancyObserved: boolean;
  custodyObserved: boolean;
}

export interface AvailabilityRow {
  id: string;
  memberAccessId: string;
  memberName: string;
  /** YYYY-MM-DD. */
  date: string;
  timezone: string;
  /** Null = unknown. */
  availableMinutes: number | null;
  revision: number;
  mine: boolean;
}

export interface ResourceFlowRepository {
  /** Types of every context the caller can read. */
  resourceTypeRows(id: string): Promise<ResourceTypeRow[]>;
  renameResourceType(id: string, departmentId: string | null, typeId: string, title: string): Promise<ResourceTypeRow>;

  resourceWorkflows(id: string, departmentId: string | null, typeId: string): Promise<ResourceWorkflowRow[]>;
  createResourceWorkflow(id: string, departmentId: string | null, input: { actionId: string; typeId: string; steps: WorkflowStep[] }): Promise<ResourceWorkflowRow>;
  saveResourceWorkflow(id: string, departmentId: string | null, versionId: string, steps: WorkflowStep[]): Promise<ResourceWorkflowRow>;
  publishResourceWorkflow(id: string, departmentId: string | null, versionId: string): Promise<ResourceWorkflowRow>;
  archiveResourceWorkflow(id: string, departmentId: string | null, versionId: string): Promise<ResourceWorkflowRow>;

  /** Resources of every context the caller can read (a context that refuses reads is left out). */
  resourceRows(id: string): Promise<ResourceRow[]>;
  updateResourceRow(id: string, departmentId: string | null, resourceId: string, patch: { title?: string; description?: string | null; typeId?: string | null; assetTag?: string | null }): Promise<void>;
  retireResourceRow(id: string, departmentId: string | null, resourceId: string): Promise<void>;
  resourceAssetTag(id: string, departmentId: string | null, resourceId: string): Promise<string | null>;
  setRoomProfile(id: string, departmentId: string | null, resourceId: string, profile: { seats: number | null; floor: string | null }): Promise<void>;
  roomRows(id: string, day: string): Promise<RoomRow[]>;
  scopeMembers(id: string, departmentId: string | null): Promise<MemberOption[]>;

  resourceRequestRows(id: string, state?: ResourceRequestState): Promise<ResourceRequestRow[]>;
  resourceRequestHistory(id: string, departmentId: string | null, requestId: string): Promise<ResourceRequestEvent[]>;
  submitResourceRequest(id: string, departmentId: string | null, resourceId: string, input: NewResourceRequestInput): Promise<ResourceRequestRow>;

  resourceAllocations(id: string, departmentId: string | null, resourceId: string): Promise<AllocationRow[]>;
  allocateResource(id: string, departmentId: string | null, resourceId: string, input: NewAllocationInput): Promise<AllocationRow>;
  cancelAllocation(id: string, departmentId: string | null, allocationId: string): Promise<void>;
  returnAllocation(id: string, departmentId: string | null, allocationId: string): Promise<void>;
  setAllocationTitle(id: string, departmentId: string | null, allocationId: string, input: { title: string | null; shared: boolean }): Promise<void>;

  resourceCustody(id: string, departmentId: string | null, resourceId: string): Promise<CustodyRow[]>;
  issueCustody(id: string, departmentId: string | null, resourceId: string, input: { actionId: string; member: { accessId: string; generation: number }; expectedReturnAt: string | null }): Promise<CustodyRow>;
  returnCustody(id: string, departmentId: string | null, resourceId: string, custodyId: string): Promise<void>;

  resourceMaintenance(id: string, departmentId: string | null, resourceId: string): Promise<MaintenanceRow[]>;
  scheduleMaintenance(
    id: string,
    departmentId: string | null,
    resourceId: string,
    input: { actionId: string; kind: string; reason: string | null; scheduledAt: string; responsible: { accessId: string; generation: number } },
  ): Promise<MaintenanceRow>;
  changeMaintenanceState(id: string, departmentId: string | null, resourceId: string, maintenanceId: string, state: "in-progress" | "completed" | "canceled"): Promise<void>;

  resourceUsage(id: string, departmentId: string | null, range: { from: string; to: string }): Promise<UsageLine[]>;

  memberAvailability(id: string, departmentId: string | null): Promise<AvailabilityRow[]>;
  createMemberAvailability(
    id: string,
    departmentId: string | null,
    input: { actionId: string; member: { accessId: string; generation: number }; date: string; timezone: string; availableMinutes: number | null },
  ): Promise<AvailabilityRow>;
  updateMemberAvailability(id: string, departmentId: string | null, row: AvailabilityRow, availableMinutes: number | null): Promise<AvailabilityRow>;
}

/** Roles of the caller (from the server) that overlap the pending step. */
export const rolesOverlap = (pending: readonly string[], mine: readonly string[]): boolean => pending.some((role) => mine.includes(role));
