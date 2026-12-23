import { ApiHttpError } from "@/api/errors";
import { RepositoryError } from "@/data/repositories";

/*
 * P06-D · The key (`CompanyStaffPrivacy.errors.<key>`) that explains a refused staff-privacy / employee-file call.
 * The adapter's reason travels as the RepositoryError message; anything unknown falls back to the generic key of its
 * kind, so a refusal is always said as a refusal. Two causes the server does not publish (a retention hold on an
 * erasure, file scanning on a download) are never claimed unless the adapter could tell.
 */
export const PRIVACY_REASONS = [
  "changed",
  "erasure-held",
  "erase-self-only",
  "case-erase-forbidden",
  "remove-held",
  "scan-unavailable",
  "profile-erased",
  "no-work-email",
  "contact-forbidden",
  "profile-forbidden",
  "member-ineligible",
  "profile-exists",
  "profile-limit",
  "download-refused",
  "download-unavailable",
  "remove-hr-only",
  "document-gone",
  "not-available",
] as const;

export type PrivacyErrorKey = (typeof PRIVACY_REASONS)[number] | "forbidden" | "invalid" | "unsupported" | "notFound" | "busy" | "unavailable" | "failed";

export function privacyErrorKey(error: unknown): PrivacyErrorKey {
  if (error instanceof ApiHttpError && error.status === 429) return "busy";
  if (error instanceof ApiHttpError && error.status === 503) return "unavailable";
  if (!(error instanceof RepositoryError)) return "failed";
  if ((PRIVACY_REASONS as readonly string[]).includes(error.message)) return error.message as PrivacyErrorKey;
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "conflict") return "changed";
  if (error.code === "invalid") return "invalid";
  if (error.code === "unsupported") return "unsupported";
  if (error.code === "not-found") return "notFound";
  return "failed";
}
