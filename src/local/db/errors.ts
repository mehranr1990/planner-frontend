import type { StorageErrorKind } from "./types";

export class LocalStorageError extends Error {
  kind: StorageErrorKind;
  declare cause?: unknown;
  constructor(kind: StorageErrorKind, message: string, cause?: unknown) {
    super(message);
    this.name = "LocalStorageError";
    this.kind = kind;
    this.cause = cause;
  }
}

const BY_NAME: Record<string, StorageErrorKind> = {
  QuotaExceededError: "quota",
  VersionError: "version-downgrade",
  DatabaseClosedError: "closed",
  AbortError: "aborted",
  TransactionInactiveError: "aborted",
  InvalidStateError: "unavailable",
  SecurityError: "unavailable",
  NotAllowedError: "unavailable",
  MissingAPIError: "unavailable",
  BlockedError: "blocked-version",
};

// Dexie wraps the real DOMException in `inner`; bulk errors keep theirs in `failures`.
function chain(e: unknown): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<unknown>();
  const visit = (x: unknown, depth: number) => {
    if (!x || typeof x !== "object" || seen.has(x) || depth > 5) return;
    seen.add(x);
    out.push(x);
    const o = x as { inner?: unknown; cause?: unknown; failures?: unknown };
    visit(o.inner, depth + 1);
    visit(o.cause, depth + 1);
    if (Array.isArray(o.failures)) o.failures.slice(0, 3).forEach((f) => visit(f, depth + 1));
  };
  visit(e, 0);
  return out;
}

export function classifyStorageError(e: unknown): LocalStorageError {
  if (e instanceof LocalStorageError) return e;
  const items = chain(e);
  let kind: StorageErrorKind = "unknown";
  for (const it of items) {
    const k = BY_NAME[String((it as { name?: unknown }).name ?? "")];
    if (k) {
      kind = k;
      break;
    }
  }
  if (kind === "unknown") {
    const msg = items.map((i) => String((i as { message?: unknown }).message ?? "")).join(" ");
    if (/quota/i.test(msg)) kind = "quota";
    else if (/blocked/i.test(msg)) kind = "blocked-version";
    else if (/private (browsing )?mode/i.test(msg)) kind = "unavailable";
  }
  const message = e instanceof Error ? e.message : String(e);
  return new LocalStorageError(kind, message, e);
}
