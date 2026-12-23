import { isSharedNotEnabled } from "@/api/errors";
import { MessagingError } from "@/data/messaging-repositories";

/** The reason a SH-3 command was refused, as a SharedSh3 `errors.*` key (never a raw server string). */
export function sh3ErrorKey(error: unknown): "forbidden" | "notFound" | "conflict" | "rateLimited" | "pushUnavailable" | "contactUnavailable" | "notEnabled" | "generic" {
  if (isSharedNotEnabled(error)) return "notEnabled";
  if (error instanceof MessagingError) {
    if (error.code === "unavailable" && error.message === "push-unavailable") return "pushUnavailable";
    if (error.code === "unavailable" && error.message === "rate-limited") return "rateLimited";
    if (error.code === "forbidden" && error.message === "contact-unavailable") return "contactUnavailable";
    if (error.code === "forbidden") return "forbidden";
    if (error.code === "not-found") return "notFound";
    if (error.code === "invalid" && error.message === "Changed elsewhere") return "conflict";
  }
  return "generic";
}
