"use client";

import { useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type { AvailabilityRow, NewAllocationInput, NewResourceRequestInput, ResourceRequestState, WorkflowStep } from "./company-resource-repo";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import { afterHydration } from "./queries";
import { RepositoryError } from "./repositories";

/*
 * P06-C · CO-5 hooks. Lists are read once per company (the adapter reads one list per readable context); the opened
 * resource reads its own allocations, custody and maintenance only while that panel is open. Nothing refetches on focus.
 */

const scopeKey = (departmentId: string | null) => departmentId ?? "root";
const refusal = (error: unknown) => error instanceof RepositoryError && ["forbidden", "not-found", "unsupported"].includes(error.code);

function need<K extends keyof CompanyRepository>(repo: CompanyRepository, name: K): NonNullable<CompanyRepository[K]> {
  const method = repo[name];
  if (!method) throw new RepositoryError("unsupported", "not-available");
  return method as NonNullable<CompanyRepository[K]>;
}

const options = { refetchOnWindowFocus: false, retry: (count: number, error: unknown) => !refusal(error) && count < 2 };
const key = (id: string, ...rest: readonly unknown[]) => companyKeys.item(id, "resource-flow", ...rest);

/** True when this data source serves the CO-5 resource flow (live mode; the demo store does not). */
export function useResourceFlowAvailable(): boolean {
  return Boolean(useCompanyRepository().resourceRows);
}

export function useResourceRows(id: string) {
  const repo = useCompanyRepository();
  const hydrated = useIsClient();
  return afterHydration(useQuery({ queryKey: key(id, "resources"), queryFn: () => need(repo, "resourceRows")(id), ...options, enabled: hydrated }), hydrated);
}
export function useResourceTypeRows(id: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "types"), queryFn: () => need(repo, "resourceTypeRows")(id), ...options, enabled });
}
export function useResourceWorkflows(id: string, departmentId: string | null, typeId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "workflows", scopeKey(departmentId), typeId), queryFn: () => need(repo, "resourceWorkflows")(id, departmentId, typeId), ...options, enabled });
}
export function useResourceRequestRows(id: string, state: ResourceRequestState | undefined) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "requests", state ?? "all"), queryFn: () => need(repo, "resourceRequestRows")(id, state), ...options });
}
export function useResourceRequestHistory(id: string, departmentId: string | null, requestId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "history", requestId), queryFn: () => need(repo, "resourceRequestHistory")(id, departmentId, requestId), ...options, enabled });
}
export function useResourceAssetTag(id: string, departmentId: string | null, resourceId: string) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "tag", resourceId), queryFn: () => need(repo, "resourceAssetTag")(id, departmentId, resourceId), ...options });
}
export function useRoomRows(id: string, day: string) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "rooms", day), queryFn: () => need(repo, "roomRows")(id, day), ...options });
}
export function useScopeMembers(id: string, departmentId: string | null, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "members", scopeKey(departmentId)), queryFn: () => need(repo, "scopeMembers")(id, departmentId), ...options, enabled });
}
export function useResourceAllocations(id: string, departmentId: string | null, resourceId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "allocations", resourceId), queryFn: () => need(repo, "resourceAllocations")(id, departmentId, resourceId), ...options, enabled });
}
export function useResourceCustody(id: string, departmentId: string | null, resourceId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "custody", resourceId), queryFn: () => need(repo, "resourceCustody")(id, departmentId, resourceId), ...options, enabled });
}
export function useResourceMaintenance(id: string, departmentId: string | null, resourceId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "maintenance", resourceId), queryFn: () => need(repo, "resourceMaintenance")(id, departmentId, resourceId), ...options, enabled });
}
export function useResourceUsage(id: string, departmentId: string | null, range: { from: string; to: string } | null) {
  const repo = useCompanyRepository();
  return useQuery({
    queryKey: key(id, "usage", scopeKey(departmentId), range?.from, range?.to),
    queryFn: () => need(repo, "resourceUsage")(id, departmentId, range!),
    ...options,
    enabled: range !== null,
  });
}
export function useMemberAvailability(id: string, departmentId: string | null, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery({ queryKey: key(id, "availability", scopeKey(departmentId)), queryFn: () => need(repo, "memberAvailability")(id, departmentId), ...options, enabled });
}

/* ── writes (each refreshes the company's queries when it settles) ── */
type D = string | null;
type Member = { accessId: string; generation: number };

export function useRenameResourceType(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; typeId: string; title: string }) => need(repo, "renameResourceType")(cid, v.departmentId, v.typeId, v.title));
}
export function useCreateResourceWorkflow(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; actionId: string; typeId: string; steps: WorkflowStep[] }) =>
    need(repo, "createResourceWorkflow")(cid, v.departmentId, { actionId: v.actionId, typeId: v.typeId, steps: v.steps }),
  );
}
export function useSaveResourceWorkflow(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; versionId: string; steps: WorkflowStep[] }) => need(repo, "saveResourceWorkflow")(cid, v.departmentId, v.versionId, v.steps));
}
export function usePublishResourceWorkflow(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; versionId: string }) => need(repo, "publishResourceWorkflow")(cid, v.departmentId, v.versionId));
}
export function useArchiveResourceWorkflow(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; versionId: string }) => need(repo, "archiveResourceWorkflow")(cid, v.departmentId, v.versionId));
}
export function useUpdateResource(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; patch: { title?: string; description?: string | null; typeId?: string | null; assetTag?: string | null } }) =>
    need(repo, "updateResourceRow")(cid, v.departmentId, v.resourceId, v.patch),
  );
}
export function useRetireResource(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string }) => need(repo, "retireResourceRow")(cid, v.departmentId, v.resourceId));
}
export function useSetRoomProfile(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; seats: number | null; floor: string | null }) =>
    need(repo, "setRoomProfile")(cid, v.departmentId, v.resourceId, { seats: v.seats, floor: v.floor }),
  );
}
export function useSubmitResourceRequest(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; input: NewResourceRequestInput }) => need(repo, "submitResourceRequest")(cid, v.departmentId, v.resourceId, v.input));
}
/** Approve / reject go through the one existing decision adapter method (`decide`, also used by the Approvals screen). */
export function useDecideResourceRequest(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { requestId: string; decision: "approved" | "rejected"; reason: string | null }) => repo.decide(cid, v.requestId, v.decision, v.reason));
}
export function useWithdrawResourceRequest(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { requestId: string }) => repo.withdrawResourceRequest(cid, v.requestId));
}
export function useAllocateResource(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; input: NewAllocationInput }) => need(repo, "allocateResource")(cid, v.departmentId, v.resourceId, v.input));
}
export function useCancelAllocation(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; allocationId: string }) => need(repo, "cancelAllocation")(cid, v.departmentId, v.allocationId));
}
export function useReturnAllocation(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; allocationId: string }) => need(repo, "returnAllocation")(cid, v.departmentId, v.allocationId));
}
export function useSetAllocationTitle(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; allocationId: string; title: string | null; shared: boolean }) =>
    need(repo, "setAllocationTitle")(cid, v.departmentId, v.allocationId, { title: v.title, shared: v.shared }),
  );
}
export function useIssueCustody(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; actionId: string; member: Member; expectedReturnAt: string | null }) =>
    need(repo, "issueCustody")(cid, v.departmentId, v.resourceId, { actionId: v.actionId, member: v.member, expectedReturnAt: v.expectedReturnAt }),
  );
}
export function useReturnCustody(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; custodyId: string }) => need(repo, "returnCustody")(cid, v.departmentId, v.resourceId, v.custodyId));
}
export function useScheduleMaintenance(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; actionId: string; kind: string; reason: string | null; scheduledAt: string; responsible: Member }) =>
    need(repo, "scheduleMaintenance")(cid, v.departmentId, v.resourceId, { actionId: v.actionId, kind: v.kind, reason: v.reason, scheduledAt: v.scheduledAt, responsible: v.responsible }),
  );
}
export function useChangeMaintenance(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; resourceId: string; maintenanceId: string; state: "in-progress" | "completed" | "canceled" }) =>
    need(repo, "changeMaintenanceState")(cid, v.departmentId, v.resourceId, v.maintenanceId, v.state),
  );
}
export function useCreateAvailability(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; actionId: string; member: Member; date: string; timezone: string; availableMinutes: number | null }) =>
    need(repo, "createMemberAvailability")(cid, v.departmentId, { actionId: v.actionId, member: v.member, date: v.date, timezone: v.timezone, availableMinutes: v.availableMinutes }),
  );
}
export function useUpdateAvailability(id: string) {
  return useCompanyMutation(id, (repo, cid, v: { departmentId: D; row: AvailabilityRow; availableMinutes: number | null }) =>
    need(repo, "updateMemberAvailability")(cid, v.departmentId, v.row, v.availableMinutes),
  );
}
