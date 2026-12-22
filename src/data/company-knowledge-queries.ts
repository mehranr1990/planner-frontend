"use client";

import { useQuery } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type { KnowledgeAckReport, KnowledgeContext, KnowledgeDocumentRow, KnowledgeFileVersion, KnowledgeFolderRow, KnowledgePageState, NewKnowledgeDocumentInput, NewKnowledgeFolderInput, KnowledgeDownload } from "./company-knowledge-repo";
import { companyKeys, useCompanyMutation } from "./company-queries";
import { useCompanyRepository } from "./company-provider";
import type { CompanyRepository } from "./company-repositories";
import { afterHydration } from "./queries";
import { RepositoryError } from "./repositories";

/*
 * P06-C · CO-6 hooks. One folder list and one document list per context, and the page, acknowledgements and file
 * versions of the OPENED document only (enabled while that part of the screen is open): no per-row requests.
 * Nothing refetches on focus (the Backend throttles reads); a writer refreshes the company's queries.
 */

const scopeKey = (departmentId: string | null) => departmentId ?? "root";
const refusal = (error: unknown) => error instanceof RepositoryError && ["forbidden", "not-found", "unsupported"].includes(error.code);

function need<K extends keyof CompanyRepository>(repo: CompanyRepository, name: K): NonNullable<CompanyRepository[K]> {
  const method = repo[name];
  if (!method) throw new RepositoryError("unsupported", "not-available");
  return method as NonNullable<CompanyRepository[K]>;
}

const options = {
  refetchOnWindowFocus: false,
  retry: (count: number, error: unknown) => !refusal(error) && count < 2,
} as const;

/** True when this data source serves the CO-6 knowledge flow (live mode; the demo store does not). */
export function useKnowledgeFlowAvailable(): boolean {
  return Boolean(useCompanyRepository().knowledgeContexts);
}

export function useKnowledgeContexts(id: string) {
  const repo = useCompanyRepository();
  const hydrated = useIsClient();
  return afterHydration(
    useQuery<KnowledgeContext[]>({ queryKey: companyKeys.item(id, "kn", "contexts"), queryFn: () => need(repo, "knowledgeContexts")(id), ...options, enabled: hydrated }),
    hydrated,
  );
}

export function useKnowledgeFolders(id: string, departmentId: string | null, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<KnowledgeFolderRow[]>({
    queryKey: companyKeys.item(id, "kn", "folders", scopeKey(departmentId)),
    queryFn: () => need(repo, "knowledgeFolders")(id, departmentId),
    ...options,
    enabled,
  });
}

export function useKnowledgeDocuments(id: string, departmentId: string | null, search: string, enabled = true) {
  const repo = useCompanyRepository();
  const term = search.trim();
  return useQuery<KnowledgeDocumentRow[]>({
    queryKey: companyKeys.item(id, "kn", "documents", scopeKey(departmentId), term),
    queryFn: () => need(repo, "knowledgeDocuments")(id, departmentId, term ? { search: term } : {}),
    ...options,
    enabled,
  });
}

export function useKnowledgeDocument(id: string, departmentId: string | null, documentId: string | undefined, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<KnowledgeDocumentRow | null>({
    queryKey: companyKeys.item(id, "kn", "document", scopeKey(departmentId), documentId),
    queryFn: () => need(repo, "knowledgeDocument")(id, departmentId, documentId!),
    ...options,
    enabled: enabled && documentId !== undefined,
  });
}

export function useKnowledgePage(id: string, departmentId: string | null, documentId: string | undefined, number?: number, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<KnowledgePageState | null>({
    queryKey: companyKeys.item(id, "kn", "page", scopeKey(departmentId), documentId, number ?? "served"),
    queryFn: () => need(repo, "knowledgePage")(id, departmentId, documentId!, number),
    ...options,
    enabled: enabled && documentId !== undefined,
  });
}

export function useKnowledgeAcknowledgements(id: string, departmentId: string | null, documentId: string, enabled: boolean) {
  const repo = useCompanyRepository();
  return useQuery<KnowledgeAckReport | null>({
    queryKey: companyKeys.item(id, "kn", "acks", scopeKey(departmentId), documentId),
    queryFn: () => need(repo, "knowledgeAcknowledgements")(id, departmentId, documentId),
    ...options,
    enabled,
  });
}

export function useKnowledgeFileVersions(id: string, departmentId: string | null, documentId: string, enabled = true) {
  const repo = useCompanyRepository();
  return useQuery<KnowledgeFileVersion[]>({
    queryKey: companyKeys.item(id, "kn", "files", scopeKey(departmentId), documentId),
    queryFn: () => need(repo, "knowledgeFileVersions")(id, departmentId, documentId),
    ...options,
    enabled,
  });
}

/* ── writes (each refreshes the company's queries when it settles) ── */

type Ctx = { departmentId: string | null };

export function useCreateKnowledgeFolder(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { input: NewKnowledgeFolderInput }) => need(repo, "createKnowledgeFolder")(cid, vars.departmentId, vars.input));
}
export function useUpdateKnowledgeFolder(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { folder: KnowledgeFolderRow; change: { title?: string; archived?: boolean } }) =>
    need(repo, "updateKnowledgeFolder")(cid, vars.departmentId, vars.folder, vars.change),
  );
}
export function useCreateKnowledgeDocument(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { input: NewKnowledgeDocumentInput }) => need(repo, "createKnowledgeDocument")(cid, vars.departmentId, vars.input));
}
export function useUpdateKnowledgeDocument(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; change: { title?: string; description?: string | null; archived?: boolean } }) =>
    need(repo, "updateKnowledgeDocument")(cid, vars.departmentId, vars.documentId, vars.change),
  );
}
export function useSaveKnowledgeDraft(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; body: string; note: string }) =>
    need(repo, "saveKnowledgePageDraft")(cid, vars.departmentId, vars.documentId, vars.body, vars.note),
  );
}
export function usePublishKnowledgePage(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; number: number; ackRequired: boolean }) =>
    need(repo, "publishKnowledgePage")(cid, vars.departmentId, vars.documentId, vars.number, vars.ackRequired),
  );
}
export function useAcknowledgeKnowledgePage(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string }) => need(repo, "acknowledgeKnowledgePage")(cid, vars.departmentId, vars.documentId));
}
export function useRemindKnowledgePage(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string }) => need(repo, "remindKnowledgePage")(cid, vars.departmentId, vars.documentId));
}
export function useUploadKnowledgeFile(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; file: File; actionId: string }) =>
    need(repo, "uploadKnowledgeFile")(cid, vars.departmentId, vars.documentId, vars.file, vars.actionId),
  );
}
export function useCompleteKnowledgeFile(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; versionId: string; file: File }) =>
    need(repo, "completeKnowledgeFile")(cid, vars.departmentId, vars.documentId, vars.versionId, vars.file),
  );
}
export function usePublishKnowledgeFile(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; versionId: string }) =>
    need(repo, "publishKnowledgeFile")(cid, vars.departmentId, vars.documentId, vars.versionId),
  );
}
export function useRemoveKnowledgeFile(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; versionId: string }) =>
    need(repo, "removeKnowledgeFile")(cid, vars.departmentId, vars.documentId, vars.versionId),
  );
}
export function useDownloadKnowledgeFile(id: string) {
  return useCompanyMutation(id, (repo, cid, vars: Ctx & { documentId: string; version: KnowledgeFileVersion }): Promise<KnowledgeDownload> =>
    need(repo, "downloadKnowledgeFile")(cid, vars.departmentId, vars.documentId, vars.version),
  );
}

