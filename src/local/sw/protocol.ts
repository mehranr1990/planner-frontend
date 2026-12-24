// Page <-> worker message protocol (pure helpers, shared by index.ts and the tests).

export interface WorkerVersion {
  version: string;
  contentHash: string;
  cacheId: string;
  /** Cache entries a complete precache holds (assets + shell documents); 0 when unknown. */
  expectedEntries: number;
}

export const SKIP_WAITING_MESSAGE = { type: "SKIP_WAITING" } as const;
export const GET_VERSION_MESSAGE = { type: "GET_VERSION" } as const;

/** A well-formed VERSION reply, or null (push-only worker replies with nulls; anything else is ignored). */
export function parseVersionReply(data: unknown): WorkerVersion | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.type !== "VERSION") return null;
  if (typeof d.version !== "string" || typeof d.cacheId !== "string" || !d.version || !d.cacheId) return null;
  return {
    version: d.version,
    contentHash: typeof d.contentHash === "string" ? d.contentHash : "",
    cacheId: d.cacheId,
    expectedEntries: typeof d.expectedEntries === "number" && d.expectedEntries > 0 ? d.expectedEntries : 0,
  };
}

/** Cache Storage name of a generation (mirrors CACHE_PREFIX in public/sw.js). */
export const cacheNameFor = (cacheId: string) => `local-${cacheId}`;

const SW_PATH = "/sw.js";

/**
 * The URL to register. Push (browser-push.ts) registers /sw.js?lang=fa|en; a second, different
 * URL would replace that worker, so reuse the existing script URL and only pick a lang when none exists.
 */
export function resolveWorkerUrl(existingScriptUrls: ReadonlyArray<string | undefined | null>, lang: string | undefined, origin: string): string {
  for (const raw of existingScriptUrls) {
    if (!raw) continue;
    try {
      const u = new URL(raw, origin);
      if (u.origin === origin && u.pathname === SW_PATH) return u.pathname + u.search;
    } catch {
      // ignore malformed
    }
  }
  return `${SW_PATH}?lang=${lang === "en" ? "en" : "fa"}`;
}
