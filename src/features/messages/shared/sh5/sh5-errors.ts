import { ApiHttpError } from "@/api/errors";
import { MessagingError } from "@/data/messaging-repositories";

/** Where a failure happened; only the file upload turns a 403 into "scanning is off". */
export type Sh5ErrorContext = "command" | "upload" | "files";

/** SharedSh5 `errors.*` key for a failure (server statuses only; never a guess). */
export function sh5ErrorKey(error: unknown, context: Sh5ErrorContext = "command"): string {
  if (error instanceof MessagingError) {
    if (error.code === "forbidden") return context === "upload" ? "errors.scanOff" : "errors.forbidden";
    if (error.code === "not-found") return "errors.notFound";
    if (error.code === "too-large") return "errors.tooLarge";
    if (error.code === "invalid" && error.message === "Changed elsewhere") return "errors.conflict";
    if (error.code === "invalid") return "errors.invalid";
    return "errors.generic";
  }
  if (error instanceof ApiHttpError) {
    if (error.status === 413) return "errors.tooLarge";
    if (error.status === 415) return "errors.unsupportedType";
    if (error.status === 429) return "errors.rateLimited";
    if (error.status === 503) return "errors.unavailable";
  }
  return "errors.generic";
}
