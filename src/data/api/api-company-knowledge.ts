import { type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-companies";
import {
  knowledgeFileProblem,
  KNOWLEDGE_DESCRIPTION_MAX,
  KNOWLEDGE_NOTE_MAX,
  KNOWLEDGE_PAGE_MAX,
  KNOWLEDGE_TITLE_MAX,
  type KnowledgeAckReport,
  type KnowledgeContext,
  type KnowledgeDocumentRow,
  type KnowledgeFileVersion,
  type KnowledgeFlowRepository,
  type KnowledgeFolderRow,
  type KnowledgePageState,
} from "../company-knowledge-repo";
import type { CompanyRepository } from "../company-repositories";
import { RepositoryError } from "../repositories";
import type { FinanceScope } from "./api-company-finance";
import { invalid, mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * P06-C · CO-6 live adapter: company knowledge (folders, documents, Markdown pages, file versions,
 * acknowledgements) per knowledge context (company root or one department / unit).
 *
 * What the Backend allows (read from its source): an Owner / Org Admin anywhere or a Dept Manager inside their own
 * department manages knowledge; the server decides again on every call. Other members read only published,
 * unarchived documents inside unarchived folders and never a draft. There is NO move operation: a folder has a
 * title and an archived flag, a document a title, a description and an archived flag. A Markdown page keeps
 * immutable versions; saving never publishes; publishing one number carries the acknowledgement rule and resets
 * everyone's acknowledgement (they are keyed to the published number). File versions go INITIATED → READY (or
 * REJECTED) → published; only the uploader completes, only a READY version publishes, a published one cannot be
 * removed. Every revision sent in If-Match is read just before the write; a stale 409 on a single write is re-read
 * and re-sent once, a composite write is never replayed blindly. Reads that hit 429 wait Retry-After once.
 */

type Client = ApiClientFor<paths>;
type X = "/api/v1/companies/{id}/contexts/{scopeId}";
type Data<P extends keyof paths, M extends "get" | "post"> = ResponseDataIn<paths, P, M>;
type ApiFolder = Data<`${X}/knowledge/folders`, "get">["items"][number];
type ApiDocument = Data<`${X}/knowledge/documents`, "get">["items"][number];
type ApiVersion = Data<`${X}/knowledge/documents/{documentId}/versions`, "get">["items"][number];
type ApiPage = Data<`${X}/knowledge/documents/{documentId}/page`, "get">;
type ApiAcks = Data<`${X}/knowledge/documents/{documentId}/page/acknowledgements`, "get">;

const PAGE = 100;
const SCOPES_TTL_MS = 30_000;
const MAX_WAIT_MS = 10_000;
const PAGE_PATH = `${"/api/v1/companies/{id}/contexts/{scopeId}"}/knowledge/documents/{documentId}/page` as const;

const manages = (scope: FinanceScope) => scope.meRoles.some((role) => role === "OWNER" || role === "ORG_ADMIN" || (scope.departmentId !== null && role === "DEPT_MANAGER"));

/** The server's reason codes that survive its public allowlist (the message of the RepositoryError is the key). */
const REASONS: Readonly<Record<string, string>> = {
  ACKNOWLEDGEMENT_NOT_REQUIRED: "ack-not-required",
  PAGE_VERSION_LIMIT: "version-limit",
  KNOWLEDGE_EVIDENCE_CHANGED: "evidence-changed",
  STALE_REVISION: "stale",
  UNSCANNED_FILES_BLOCKED: "scanner-unavailable",
};

/** Maps a refused call to the seam's error. `conflict` names what a bare 409 means for that operation. */
function reasoned<T>(call: () => Promise<T>, conflict = "stale"): Promise<T> {
  return mapErrors(async () => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        // Business file IO is blocked while no malware scanner is available: said as that, never bypassed.
        if (apiReasonCodes(error).includes("UNSCANNED_FILES_BLOCKED")) throw new RepositoryError("forbidden", "scanner-unavailable");
        if (error.status === 409) {
          for (const code of apiReasonCodes(error)) if (REASONS[code]) throw new RepositoryError("conflict", REASONS[code]);
          throw new RepositoryError("conflict", conflict);
        }
        if (error.status === 413) throw new RepositoryError("invalid", "too-large");
        if (error.status === 415) throw new RepositoryError("invalid", "file-type");
      }
      throw error;
    }
  });
}

const isStale = (error: unknown) => error instanceof ApiHttpError && error.status === 409;
const isHiddenStatus = (error: unknown) => error instanceof ApiHttpError && (error.status === 403 || error.status === 404);

/** Retry-After seconds of a 429 (capped), else null. */
const throttled = (error: unknown): number | null => (error instanceof ApiHttpError && error.status === 429 ? Math.min(error.retryAfter ?? 2, MAX_WAIT_MS / 1000) * 1000 : null);

/** A read waits Retry-After once on 429; writes are never replayed on a throttle. */
async function read<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const wait = throttled(error);
    if (wait === null) throw error;
    await new Promise((resolve) => setTimeout(resolve, wait));
    return call();
  }
}

const hex = async (blob: Blob): Promise<string | null> => {
  try {
    if (!globalThis.crypto?.subtle) return null;
    return [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
};

export function createCompanyKnowledge(api: Client, scopesOf: (id: string) => Promise<FinanceScope[]>): Partial<CompanyRepository> {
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

  const toFolder = (row: ApiFolder, scope: FinanceScope): KnowledgeFolderRow => ({
    id: row.id,
    departmentId: scope.departmentId,
    parentId: row.parentId,
    title: row.title,
    archived: row.archived,
    revision: row.revision,
  });
  const toDocument = (row: ApiDocument, scope: FinanceScope): KnowledgeDocumentRow => ({
    id: row.id,
    departmentId: scope.departmentId,
    folderId: row.folderId,
    title: row.title,
    description: row.description,
    archived: row.archived,
    publishedVersionId: row.publishedVersionId,
    revision: row.revision,
    updatedAt: row.updatedAt,
  });
  const toVersion = (row: ApiVersion, currentId: string | null): KnowledgeFileVersion => ({
    id: row.id,
    documentId: row.documentId,
    filename: row.filename,
    mimeType: row.mimeType,
    expectedSize: row.expectedSize,
    actualSize: row.actualSize,
    status: row.status === "READY" ? "ready" : row.status === "REJECTED" ? "rejected" : row.status === "DELETED" ? "deleted" : "initiated",
    published: row.publishedAt !== null,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    revision: row.revision,
    current: row.id === currentId,
  });
  const toPage = (page: ApiPage): KnowledgePageState => ({
    documentId: page.documentId,
    title: page.title,
    number: page.number,
    body: page.body,
    note: page.note,
    publishedNumber: page.publishedNumber,
    versions: [...page.versions]
      .sort((a, b) => b.number - a.number)
      .map((version) => ({ number: version.number, at: version.at, by: version.author.displayName ?? "", note: version.note ?? "" })),
    ackRequired: page.ackRequired,
    acknowledged: page.acknowledged,
    remindedNumber: page.remindedNumber,
    canEdit: page.canEdit,
    revision: page.revision,
  });
  const toAcks = (report: ApiAcks): KnowledgeAckReport => ({
    number: report.number,
    audience: report.audience,
    acknowledged: report.acknowledged,
    members: report.members.map((entry) => ({ accessId: entry.member.accessId, name: entry.member.displayName ?? "", acknowledgedAt: entry.acknowledgedAt })),
  });

  const rawPage = (id: string, scopeId: string, documentId: string, number?: number) =>
    read(async () => (await api.request("get", PAGE_PATH, { path: { id, scopeId, documentId }, query: number === undefined ? undefined : { number } })).data);
  const rawDocument = (id: string, scopeId: string, target: string) =>
    read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{target}", { path: { id, scopeId, target } })).data);
  const rawVersion = (id: string, scopeId: string, documentId: string, target: string) =>
    read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions/{target}", { path: { id, scopeId, documentId, target } })).data);
  const rawVersions = (id: string, scopeId: string, documentId: string) =>
    pageAll<ApiVersion>((after) =>
      read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions", { path: { id, scopeId, documentId }, query: { limit: PAGE, after } })).data),
    );

  /** One safe single write: read the revision, send, and on a stale 409 re-read and send once more. */
  async function once<T>(attempt: () => Promise<T>): Promise<T> {
    try {
      return await attempt();
    } catch (error) {
      if (!isStale(error)) throw error;
      return attempt();
    }
  }

  const savePage = async (id: string, scope: FinanceScope, documentId: string, body: string, note: string) => {
    if (body.length > KNOWLEDGE_PAGE_MAX) invalid("page-too-long");
    return once(async () => {
      const current = await rawPage(id, scope.scopeId, documentId);
      return (
        await api.request("post", `${PAGE_PATH}/versions`, {
          path: { id, scopeId: scope.scopeId, documentId },
          header: { "If-Match": revisionTag(current.revision) },
          body: { body, note: note.trim().slice(0, KNOWLEDGE_NOTE_MAX) || null },
        })
      ).data;
    });
  };
  const publishPage = async (id: string, scope: FinanceScope, documentId: string, number: number, ackRequired: boolean) =>
    once(async () => {
      const current = await rawPage(id, scope.scopeId, documentId);
      return (
        await api.request("post", `${PAGE_PATH}/publish`, {
          path: { id, scopeId: scope.scopeId, documentId },
          header: { "If-Match": revisionTag(current.revision) },
          body: { number, ackRequired },
        })
      ).data;
    });

  const patchDocument = (id: string, scope: FinanceScope, documentId: string, change: { title?: string; description?: string | null; archived?: boolean }) =>
    once(async () => {
      const current = await rawDocument(id, scope.scopeId, documentId);
      return (
        await api.request("patch", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{target}", {
          path: { id, scopeId: scope.scopeId, target: documentId },
          header: { "If-Match": revisionTag(current.revision) },
          body: change,
        })
      ).data;
    });

  const upload = async (id: string, scope: FinanceScope, documentId: string, versionId: string, file: File) => {
    const fresh = await rawVersion(id, scope.scopeId, documentId, versionId);
    const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions/{target}/complete", {
      path: { id, scopeId: scope.scopeId, documentId, target: versionId },
      header: { "If-Match": revisionTag(fresh.revision) },
      body: file,
    });
    return data;
  };

  const repo: KnowledgeFlowRepository = {
    knowledgeContexts: (id) =>
      mapErrors(async (): Promise<KnowledgeContext[]> => (await scopes(id)).map((scope) => ({ departmentId: scope.departmentId, name: scope.name, manages: manages(scope) }))),

    knowledgeFolders: (id, departmentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        try {
          const rows = await pageAll<ApiFolder>((after) =>
            read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/folders", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data),
          );
          return rows.map((row) => toFolder(row, scope));
        } catch (error) {
          // A context the caller cannot read stays hidden; any other failure is an error, never "empty".
          if (isHiddenStatus(error)) return [];
          throw error;
        }
      }),

    knowledgeDocuments: (id, departmentId, query = {}) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        const search = query.search?.trim();
        try {
          const rows = await pageAll<ApiDocument>((after) =>
            read(
              async () =>
                (
                  await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents", {
                    path: { id, scopeId: scope.scopeId },
                    query: { limit: PAGE, after, ...(query.folderId ? { folderId: query.folderId } : {}), ...(search ? { search } : {}) },
                  })
                ).data,
            ),
          );
          return rows.map((row) => toDocument(row, scope));
        } catch (error) {
          if (isHiddenStatus(error)) return [];
          throw error;
        }
      }),

    knowledgeDocument: (id, departmentId, documentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        try {
          return toDocument(await rawDocument(id, scope.scopeId, documentId), scope);
        } catch (error) {
          if (isHiddenStatus(error)) return null;
          throw error;
        }
      }),

    createKnowledgeFolder: (id, departmentId, input) =>
      reasoned(async () => {
        const title = input.title.trim();
        if (!title) invalid("title-required");
        if (title.length > KNOWLEDGE_TITLE_MAX) invalid("title-too-long");
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/folders", {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, parentId: input.parentId, title },
        });
        return toFolder(data, scope);
      }, "folder-conflict"),

    updateKnowledgeFolder: (id, departmentId, folder, change) =>
      reasoned(async () => {
        const title = change.title?.trim();
        if (change.title !== undefined && !title) invalid("title-required");
        if (title && title.length > KNOWLEDGE_TITLE_MAX) invalid("title-too-long");
        const scope = await scopeFor(id, departmentId);
        const body = { ...(title !== undefined ? { title } : {}), ...(change.archived !== undefined ? { archived: change.archived } : {}) };
        const send = (revision: number) =>
          api.request("patch", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/folders/{target}", {
            path: { id, scopeId: scope.scopeId, target: folder.id },
            header: { "If-Match": revisionTag(revision) },
            body,
          });
        try {
          return toFolder((await send(folder.revision)).data, scope);
        } catch (error) {
          if (!isStale(error)) throw error;
          // The list carried a revision that moved on: re-read the folder once, send once more.
          const rows = await pageAll<ApiFolder>((after) =>
            read(async () => (await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/folders", { path: { id, scopeId: scope.scopeId }, query: { limit: PAGE, after } })).data),
          );
          const fresh = rows.find((row) => row.id === folder.id);
          if (!fresh) throw new RepositoryError("not-found", "Not found");
          return toFolder((await send(fresh.revision)).data, scope);
        }
      }),

    createKnowledgeDocument: (id, departmentId, input) =>
      reasoned(async () => {
        const title = input.title.trim();
        if (!title || !input.folderId) invalid("title-required");
        if (title.length > KNOWLEDGE_TITLE_MAX) invalid("title-too-long");
        const description = input.description?.trim() || null;
        if (description && description.length > KNOWLEDGE_DESCRIPTION_MAX) invalid("description-too-long");
        if (input.body.length > KNOWLEDGE_PAGE_MAX) invalid("page-too-long");
        const scope = await scopeFor(id, departmentId);
        // 1. The document. The same action id is its id and Idempotency-Key, so a retry replays the same request.
        const { data: document } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents", {
          path: { id, scopeId: scope.scopeId },
          header: { "Idempotency-Key": input.actionId },
          body: { id: input.actionId, folderId: input.folderId, title, description },
        });
        if (!input.body.trim()) return { documentId: document.id, page: "none" as const };
        // 2. The first page version, only when none exists yet (a retry after a later failure must not add a second).
        let page = await rawPage(id, scope.scopeId, document.id);
        let result: "draft" | "published" = "draft";
        try {
          if (page.number === null) {
            await savePage(id, scope, document.id, input.body, "");
            page = await rawPage(id, scope.scopeId, document.id);
          }
          // 3. Publish it (with the explicit acknowledgement rule), unless a version is already published.
          if (input.publish && page.publishedNumber === null && page.number !== null) {
            await publishPage(id, scope, document.id, page.number, input.publish.ackRequired);
            result = "published";
          } else if (page.publishedNumber !== null) result = "published";
        } catch (error) {
          if (error instanceof ApiHttpError || error instanceof RepositoryError) {
            // The document exists; the screen reports which step failed and a retry continues from there.
            throw new RepositoryError("conflict", page.number === null ? "page-not-saved" : "page-not-published");
          }
          throw error;
        }
        return { documentId: document.id, page: result };
      }, "stale"),

    updateKnowledgeDocument: (id, departmentId, documentId, change) =>
      reasoned(async () => {
        const title = change.title?.trim();
        if (change.title !== undefined && !title) invalid("title-required");
        if (title && title.length > KNOWLEDGE_TITLE_MAX) invalid("title-too-long");
        const description = change.description === undefined ? undefined : change.description?.trim() || null;
        if (description && description.length > KNOWLEDGE_DESCRIPTION_MAX) invalid("description-too-long");
        const scope = await scopeFor(id, departmentId);
        const body = {
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(change.archived !== undefined ? { archived: change.archived } : {}),
        };
        return toDocument(await patchDocument(id, scope, documentId, body), scope);
      }),

    knowledgePage: (id, departmentId, documentId, number) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        try {
          return toPage(await rawPage(id, scope.scopeId, documentId, number));
        } catch (error) {
          // No page / unreadable / unpublished for this caller: the same answer, no discovery.
          if (isHiddenStatus(error)) return null;
          throw error;
        }
      }),

    saveKnowledgePageDraft: (id, departmentId, documentId, body, note) =>
      reasoned(async () => toPage(await savePage(id, await scopeFor(id, departmentId), documentId, body, note))),

    publishKnowledgePage: (id, departmentId, documentId, number, ackRequired) =>
      reasoned(async () => toPage(await publishPage(id, await scopeFor(id, departmentId), documentId, number, ackRequired))),

    acknowledgeKnowledgePage: (id, departmentId, documentId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        return toPage((await api.request("post", `${PAGE_PATH}/acknowledge`, { path: { id, scopeId: scope.scopeId, documentId }, body: {} })).data);
      }, "ack-not-required"),

    knowledgeAcknowledgements: (id, departmentId, documentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        try {
          return toAcks((await read(async () => (await api.request("get", `${PAGE_PATH}/acknowledgements`, { path: { id, scopeId: scope.scopeId, documentId } })).data)));
        } catch (error) {
          // Managers only; nothing published yet also answers 404. Both read as "no report".
          if (isHiddenStatus(error)) return null;
          throw error;
        }
      }),

    remindKnowledgePage: (id, departmentId, documentId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("post", `${PAGE_PATH}/remind`, { path: { id, scopeId: scope.scopeId, documentId }, body: {} });
        return { delivered: data.delivered };
      }, "ack-not-required"),

    knowledgeFileVersions: (id, departmentId, documentId) =>
      mapErrors(async () => {
        const scope = await scopeFor(id, departmentId);
        try {
          const rows = (await rawVersions(id, scope.scopeId, documentId)).filter((row) => row.status !== "DELETED");
          const current = rows
            .filter((row) => row.publishedAt !== null)
            .sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!))[0]?.id ?? null;
          return rows.map((row) => toVersion(row, current)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        } catch (error) {
          if (isHiddenStatus(error)) return [];
          throw error;
        }
      }),

    uploadKnowledgeFile: (id, departmentId, documentId, file, actionId) =>
      reasoned(async () => {
        const problem = knowledgeFileProblem(file);
        if (problem) invalid(`file-${problem}`);
        const scope = await scopeFor(id, departmentId);
        const sha256 = await hex(file);
        // Intent. The same action id is the version id and the Idempotency-Key (a replay is the same intent).
        const { data: intent } = await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions", {
          path: { id, scopeId: scope.scopeId, documentId },
          header: { "Idempotency-Key": actionId },
          body: { id: actionId, filename: file.name, mimeType: file.type as "text/plain", expectedSize: file.size, ...(sha256 ? { sha256 } : {}) },
        });
        // Complete: the bytes. A failure here leaves the version INITIATED / REJECTED, which the list reads honestly.
        try {
          return toVersion(await upload(id, scope, documentId, intent.id, file), null);
        } catch (error) {
          if (error instanceof ApiHttpError && [403, 429, 503].includes(error.status)) throw error;
          const state = await rawVersion(id, scope.scopeId, documentId, intent.id).catch(() => null);
          if (state?.status === "READY") return toVersion(state, null);
          throw new RepositoryError("conflict", state?.status === "REJECTED" ? "upload-rejected" : "upload-incomplete");
        }
      }, "upload-incomplete"),

    completeKnowledgeFile: (id, departmentId, documentId, versionId, file) =>
      reasoned(async () => {
        const problem = knowledgeFileProblem(file);
        if (problem) invalid(`file-${problem}`);
        const scope = await scopeFor(id, departmentId);
        try {
          return toVersion(await upload(id, scope, documentId, versionId, file), null);
        } catch (error) {
          if (error instanceof ApiHttpError && [403, 429, 503].includes(error.status)) throw error;
          const state = await rawVersion(id, scope.scopeId, documentId, versionId).catch(() => null);
          if (state?.status === "READY") return toVersion(state, null);
          throw new RepositoryError("conflict", state?.status === "REJECTED" ? "upload-rejected" : "upload-incomplete");
        }
      }, "upload-incomplete"),

    publishKnowledgeFile: (id, departmentId, documentId, versionId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const send = async () => {
          const [version, document] = await Promise.all([rawVersion(id, scope.scopeId, documentId, versionId), rawDocument(id, scope.scopeId, documentId)]);
          if (version.status !== "READY") throw new RepositoryError("conflict", "not-ready");
          return (
            await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions/{target}/publish", {
              path: { id, scopeId: scope.scopeId, documentId, target: versionId },
              header: { "If-Match": revisionTag(version.revision) },
              body: { documentRevision: document.revision },
            })
          ).data;
        };
        return toVersion(await once(send), versionId);
      }, "publish-conflict"),

    removeKnowledgeFile: (id, departmentId, documentId, versionId) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const send = async () => {
          const version = await rawVersion(id, scope.scopeId, documentId, versionId);
          if (version.publishedAt) throw new RepositoryError("conflict", "published-version");
          return (
            await api.request("post", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions/{target}/remove", {
              path: { id, scopeId: scope.scopeId, documentId, target: versionId },
              header: { "If-Match": revisionTag(version.revision) },
              body: {},
            })
          ).data;
        };
        return toVersion(await once(send), null);
      }, "remove-conflict"),

    downloadKnowledgeFile: (id, departmentId, documentId, version) =>
      reasoned(async () => {
        const scope = await scopeFor(id, departmentId);
        const { data } = await api.request("get", "/api/v1/companies/{id}/contexts/{scopeId}/knowledge/documents/{documentId}/versions/{target}/download", {
          path: { id, scopeId: scope.scopeId, documentId, target: version.id },
        });
        const raw: unknown = data;
        // The server serves octet-stream: keep the real type so the browser can name and open it.
        const blob = raw instanceof Blob ? raw : new Blob([typeof raw === "string" ? raw : ""]);
        return { file: new Blob([blob], { type: version.mimeType }), name: version.filename };
      }, "evidence-changed"),
  };
  return repo;
}
