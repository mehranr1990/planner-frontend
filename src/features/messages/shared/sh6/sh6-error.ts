import { Sh6Error } from "@/data/shared/sh6";

type Reason = "forbidden" | "notFound" | "invalid" | "conflict" | "alreadyPending" | "rateLimited" | "unavailable" | "generic";
const KEY: Record<Sh6Error["reason"], Reason> = {
  forbidden: "forbidden",
  "not-found": "notFound",
  invalid: "invalid",
  conflict: "conflict",
  "already-pending": "alreadyPending",
  "rate-limited": "rateLimited",
  unavailable: "unavailable",
};

/** The `SharedSh6.errors.*` key for a failed SH-6 call (never the server message). */
export const sh6ErrorKey = (error: unknown): Reason => (error instanceof Sh6Error ? KEY[error.reason] : "generic");
