import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "@/data/repositories";

/*
 * P06-C · The key (`CompanyKnowledgeFlow.errors.<key>`) that explains a refused knowledge call. The server's own
 * reason travels as the RepositoryError message; anything unknown falls back to the generic key of its kind, so a
 * refusal is always said as a refusal and a failure is never shown as an empty list.
 */
export const KNOWLEDGE_REASONS = [
  "stale",
  "ack-not-required",
  "version-limit",
  "evidence-changed",
  "folder-conflict",
  "page-not-saved",
  "page-not-published",
  "upload-rejected",
  "upload-incomplete",
  "publish-conflict",
  "remove-conflict",
  "published-version",
  "not-ready",
  "title-required",
  "title-too-long",
  "description-too-long",
  "page-too-long",
  "too-large",
  "file-type",
  "file-size",
  "file-empty",
  "file-name",
  "not-available",
  "scanner-unavailable",
] as const;

export type KnowledgeErrorKey = (typeof KNOWLEDGE_REASONS)[number] | "forbidden" | "invalid" | "unsupported" | "notFound" | "busy" | "upload-unavailable" | "failed";

export function knowledgeErrorKey(error: unknown): KnowledgeErrorKey {
  if (error instanceof ApiHttpError && error.status === 429) return "busy";
  if (error instanceof ApiHttpError && error.status === 503) return "upload-unavailable";
  if (!(error instanceof RepositoryError)) return "failed";
  if ((KNOWLEDGE_REASONS as readonly string[]).includes(error.message)) return error.message as KnowledgeErrorKey;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "stale";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}

/** A stale-revision refusal: the screen offers to reload instead of re-sending. */
export const isStaleKnowledgeError = (error: unknown): boolean => knowledgeErrorKey(error) === "stale";
