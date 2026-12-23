"use client";

import { useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import type { EmployeeDocumentDownload, NewStaffProfileInput, OwnStaffProfile, StaffPrivacyFlowRepository, StaffProfileTarget } from "./company-staff-privacy-repo";
import { RepositoryError } from "./repositories";

/*
 * P06-D hooks. Reads run only for the opened profile card (one request per card, never per row) and only where the
 * data source serves the flow (live mode). Nothing refetches on focus; a writer refreshes the company's queries.
 */

type Repo = CompanyRepository & Partial<StaffPrivacyFlowRepository>;

const refusal = (error: unknown) => error instanceof RepositoryError && ["forbidden", "not-found", "unsupported"].includes(error.code);
const options = {
  refetchOnWindowFocus: false,
  retry: (count: number, error: unknown) => !refusal(error) && count < 2,
} as const;

function need<K extends keyof StaffPrivacyFlowRepository>(repo: Repo, name: K): NonNullable<StaffPrivacyFlowRepository[K]> {
  const method = repo[name];
  if (!method) throw new RepositoryError("unsupported", "not-available");
  return method as NonNullable<StaffPrivacyFlowRepository[K]>;
}

/** True when this data source serves the profile privacy flow (live mode; the demo store does not). */
export function useStaffPrivacyAvailable(): boolean {
  return Boolean((useCompanyRepository() as Repo).ownStaffProfiles);
}

/** The caller's own staff profile(s); disabled until `enabled` (the card of the caller's own row is open). */
export function useOwnStaffProfiles(id: string, enabled: boolean) {
  const repo = useCompanyRepository() as Repo;
  const hydrated = useIsClient();
  return useQuery<OwnStaffProfile[]>({
    queryKey: companyKeys.item(id, "sp", "own"),
    queryFn: () => need(repo, "ownStaffProfiles")(id),
    ...options,
    enabled: enabled && hydrated && Boolean(repo.ownStaffProfiles),
  });
}

/** Where the caller may create this person's profile; only asked for a person without one. */
export function useStaffProfileTargets(id: string, personId: string, enabled: boolean) {
  const repo = useCompanyRepository() as Repo;
  const hydrated = useIsClient();
  return useQuery<StaffProfileTarget[]>({
    queryKey: companyKeys.item(id, "sp", "targets", personId),
    queryFn: () => need(repo, "staffProfileTargets")(id, personId),
    ...options,
    enabled: enabled && hydrated && Boolean(repo.staffProfileTargets),
  });
}

export function useCreateStaffProfile(id: string) {
  return useCompanyMutation(id, (repo, cid, input: NewStaffProfileInput) => need(repo as Repo, "createStaffProfile")(cid, input));
}
export function useSetWorkContact(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { profile: OwnStaffProfile; published: boolean }) => need(repo as Repo, "setWorkContactPublished")(cid, vars.profile, vars.published));
}
export function useEraseStaffProfile(id: string) {
  return useCompanyMutation(id, (repo, cid, profile: OwnStaffProfile) => need(repo as Repo, "eraseStaffProfile")(cid, profile));
}
export function useEraseEmployeeCase(id: string) {
  return useCompanyMutation(id, (repo, cid, caseId: string) => need(repo as Repo, "eraseEmployeeCase")(cid, caseId));
}
export function useDownloadEmployeeDocument(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { personId: string; document: { id: string; name: string } }): Promise<EmployeeDocumentDownload> =>
    need(repo as Repo, "downloadEmployeeDocument")(cid, vars.personId, vars.document),
  );
}
export function useRemoveEmployeeDocument(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: { personId: string; documentId: string }) => need(repo as Repo, "removeEmployeeDocument")(cid, vars.personId, vars.documentId));
}
