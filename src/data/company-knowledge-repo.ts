/*
 * P06-C · CO-6 knowledge management (live only). Every method is optional on CompanyRepository and reported as
 * "unsupported" in demo mode, never faked. Each method addresses one knowledge context: `departmentId` is the
 * department / unit id, or null for the company root.
 *
 * Backend rules the types reflect (read from its source): folders and documents are managed by an Owner / Org Admin
 * anywhere or a Dept Manager inside their own department. Other members read only published, unarchived documents
 * whose folders are all unarchived. A folder has only a title and an archived flag (no move), a document only a
 * title, a description and an archived flag (no move either). A document holds an optional Markdown page (versions
 * saved as drafts, one published per save, acknowledgements keyed to the published number) and optional file
 * versions (INITIATED, READY, REJECTED; only a READY version can be published; a published one cannot be removed).
 */

export type KnowledgeFileStatus = "initiated" | "ready" | "rejected" | "deleted";

/** MIME types the Backend accepts for a knowledge file version (PD-04: never widened or bypassed here). */
export const KNOWLEDGE_FILE_TYPES = ["text/plain", "application/pdf", "image/png", "image/jpeg"] as const;
export type KnowledgeFileType = (typeof KNOWLEDGE_FILE_TYPES)[number];
/** 10 MiB: the Backend default FILE_MAX_BYTES (the contract allows up to 100 MiB, the server limit wins and its refusal is shown). */
export const KNOWLEDGE_FILE_MAX_BYTES = 10_485_760;
export const KNOWLEDGE_FILENAME_MAX = 180;
export const KNOWLEDGE_TITLE_MAX = 300;
export const KNOWLEDGE_DESCRIPTION_MAX = 10_000;
export const KNOWLEDGE_PAGE_MAX = 100_000;
export const KNOWLEDGE_NOTE_MAX = 300;

export interface KnowledgeContext {
  /** Department / unit id, or null for the company root. */
  departmentId: string | null;
  name: string;
  /** True when this caller manages knowledge here (the server decides again on every write). */
  manages: boolean;
}

export interface KnowledgeFolderRow {
  id: string;
  departmentId: string | null;
  parentId: string | null;
  title: string;
  archived: boolean;
  revision: number;
}

export interface KnowledgeDocumentRow {
  id: string;
  departmentId: string | null;
  folderId: string;
  title: string;
  description: string | null;
  archived: boolean;
  /** The published FILE version, if any. */
  publishedVersionId: string | null;
  revision: number;
  updatedAt: string;
}

export interface KnowledgeFileVersion {
  id: string;
  documentId: string;
  filename: string;
  mimeType: string;
  expectedSize: number;
  actualSize: number | null;
  status: KnowledgeFileStatus;
  published: boolean;
  publishedAt: string | null;
  createdAt: string;
  /** The file's revision: the If-Match of complete / publish / remove. */
  revision: number;
  /** True when this version is the one the document currently publishes. */
  current: boolean;
}

export interface KnowledgePageVersion {
  number: number;
  at: string;
  by: string;
  note: string;
}

export interface KnowledgePageState {
  documentId: string;
  title: string;
  /** The version served in `body` (managers: the latest, members: the published one); null = no text yet. */
  number: number | null;
  body: string | null;
  note: string | null;
  publishedNumber: number | null;
  versions: KnowledgePageVersion[];
  ackRequired: boolean;
  /** The caller acknowledged the published version. */
  acknowledged: boolean;
  remindedNumber: number | null;
  canEdit: boolean;
  revision: number;
}

export interface KnowledgeAckMember {
  accessId: string;
  name: string;
  acknowledgedAt: string | null;
}

export interface KnowledgeAckReport {
  number: number;
  audience: number;
  acknowledged: number;
  members: KnowledgeAckMember[];
}

export interface NewKnowledgeFolderInput {
  /** One id per user action: the resource id and the Idempotency-Key, so a retry replays the same request. */
  actionId: string;
  parentId: string | null;
  title: string;
}

export interface NewKnowledgeDocumentInput {
  actionId: string;
  folderId: string;
  title: string;
  description: string | null;
  /** Markdown of the first page version; empty = create the document only. */
  body: string;
  /** Publish the first version at once, with this acknowledgement rule; null = keep it as a draft. */
  publish: { ackRequired: boolean } | null;
}

export interface KnowledgeCreateResult {
  documentId: string;
  /** Which steps finished (the screen says so when a later step failed and what a retry continues). */
  page: "none" | "draft" | "published";
}

export interface KnowledgeDownload {
  file: Blob;
  name: string;
}

export interface KnowledgeFileIntent {
  actionId: string;
  file: { name: string; type: string; size: number };
  sha256: string | null;
}

export interface KnowledgeFlowRepository {
  knowledgeContexts: (id: string) => Promise<KnowledgeContext[]>;
  /** Every folder the caller may read in one context (managers also get archived ones). A hidden context reads as empty. */
  knowledgeFolders: (id: string, departmentId: string | null) => Promise<KnowledgeFolderRow[]>;
  /** One read of a context's documents (title / description / state), optionally one folder or a search. */
  knowledgeDocuments: (id: string, departmentId: string | null, query?: { folderId?: string; search?: string }) => Promise<KnowledgeDocumentRow[]>;
  knowledgeDocument: (id: string, departmentId: string | null, documentId: string) => Promise<KnowledgeDocumentRow | null>;
  createKnowledgeFolder: (id: string, departmentId: string | null, input: NewKnowledgeFolderInput) => Promise<KnowledgeFolderRow>;
  updateKnowledgeFolder: (id: string, departmentId: string | null, folder: KnowledgeFolderRow, change: { title?: string; archived?: boolean }) => Promise<KnowledgeFolderRow>;
  /** Creates the document and, when a body is given, its first page version (see NewKnowledgeDocumentInput). */
  createKnowledgeDocument: (id: string, departmentId: string | null, input: NewKnowledgeDocumentInput) => Promise<KnowledgeCreateResult>;
  updateKnowledgeDocument: (
    id: string,
    departmentId: string | null,
    documentId: string,
    change: { title?: string; description?: string | null; archived?: boolean },
  ) => Promise<KnowledgeDocumentRow>;
  knowledgePage: (id: string, departmentId: string | null, documentId: string, number?: number) => Promise<KnowledgePageState | null>;
  /** Saves Markdown as a new, unpublished version. */
  saveKnowledgePageDraft: (id: string, departmentId: string | null, documentId: string, body: string, note: string) => Promise<KnowledgePageState>;
  /** Publishes one saved version with an explicit acknowledgement rule. */
  publishKnowledgePage: (id: string, departmentId: string | null, documentId: string, number: number, ackRequired: boolean) => Promise<KnowledgePageState>;
  acknowledgeKnowledgePage: (id: string, departmentId: string | null, documentId: string) => Promise<KnowledgePageState>;
  knowledgeAcknowledgements: (id: string, departmentId: string | null, documentId: string) => Promise<KnowledgeAckReport | null>;
  remindKnowledgePage: (id: string, departmentId: string | null, documentId: string) => Promise<{ delivered: number }>;
  knowledgeFileVersions: (id: string, departmentId: string | null, documentId: string) => Promise<KnowledgeFileVersion[]>;
  /** Intent → complete(bytes): the version it returns reads READY, or REJECTED / INITIATED when the upload failed. */
  uploadKnowledgeFile: (id: string, departmentId: string | null, documentId: string, file: File, actionId: string) => Promise<KnowledgeFileVersion>;
  /** Sends the bytes of an INITIATED version again (the same uploader, the same file). */
  completeKnowledgeFile: (id: string, departmentId: string | null, documentId: string, versionId: string, file: File) => Promise<KnowledgeFileVersion>;
  publishKnowledgeFile: (id: string, departmentId: string | null, documentId: string, versionId: string) => Promise<KnowledgeFileVersion>;
  removeKnowledgeFile: (id: string, departmentId: string | null, documentId: string, versionId: string) => Promise<KnowledgeFileVersion>;
  downloadKnowledgeFile: (id: string, departmentId: string | null, documentId: string, version: KnowledgeFileVersion) => Promise<KnowledgeDownload>;
}

/** Why a file cannot be offered to the Backend (checked before any request; the contract limits, never wider). */
export type KnowledgeFileProblem = "type" | "size" | "empty" | "name";

export function knowledgeFileProblem(file: { name: string; type: string; size: number }): KnowledgeFileProblem | null {
  if (!(KNOWLEDGE_FILE_TYPES as readonly string[]).includes(file.type)) return "type";
  if (file.size <= 0) return "empty";
  if (file.size > KNOWLEDGE_FILE_MAX_BYTES) return "size";
  if (!file.name.trim() || file.name.length > KNOWLEDGE_FILENAME_MAX) return "name";
  return null;
}
