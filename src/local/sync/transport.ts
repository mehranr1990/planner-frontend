/** HTTP of /sync (protocol 2). Cookie session; the origin is set by the browser. Parsing is deliberately relaxed. */
import type { ServerItem } from "./types";

export const SYNC_PROTOCOL = 2;

export class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly retryAfter: number | undefined,
  ) {
    super(code ?? `HTTP ${status}`);
    this.name = "SyncHttpError";
  }
}

/** The request never produced an HTTP answer. Any other error is a bug and surfaces. */
export class SyncNetworkError extends Error {
  constructor() {
    super("Network request failed");
    this.name = "SyncNetworkError";
  }
}

export interface PullPage {
  status: string;
  scopeId: string | null;
  phase: "BOOTSTRAP" | "INCREMENTAL";
  reset: boolean;
  reason?: string;
  epoch: string | null;
  cursor: string | null;
  hasMore: boolean;
  serverTime?: string;
  recoverableUntil?: string;
  items: ServerItem[];
}

export interface PushResult {
  clientMutationId: string;
  status: "APPLIED" | "DUPLICATE" | "CONFLICT" | "REJECTED";
  originalStatus: "APPLIED" | "CONFLICT" | "REJECTED" | null;
  resource: ServerItem | null;
  resultExpired: boolean;
  error: { code: string; server: ServerItem | null; client: unknown } | null;
  affected?: ServerItem[];
  resourceRef?: { entity: string; id: string };
  scope?: { scopeId: string; epoch: string };
}

export interface ScopeInfo {
  scopeId: string;
  projectId: string;
  status: string;
  epoch: string | null;
  mode: "READ_WRITE" | "READ_ONLY";
}

export interface SyncTransport {
  status(): Promise<{ epoch: string; entities: string[]; operations: string[] }>;
  scopes(): Promise<ScopeInfo[]>;
  pull(query: { scope?: string; cursor?: string; limit?: number }): Promise<PullPage>;
  /** `body` is sent byte for byte. */
  push(body: string): Promise<PushResult[]>;
}

export function createHttpTransport(options: { baseUrl: string; fetch?: typeof fetch }): SyncTransport {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  async function call<T>(path: string, body?: string): Promise<T> {
    const send = () => request(`${options.baseUrl}/api/v1/sync/${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "include",
      headers: { "X-Planexa-Sync-Protocol": String(SYNC_PROTOCOL), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body }),
    });
    let response: Response;
    let payload: unknown;
    try {
      response = await send();
      payload = await response.json().catch((error: unknown) => {
        if (response.ok) throw error;
        return null;
      });
    } catch {
      throw new SyncNetworkError();
    }
    if (!response.ok) {
      const envelope = payload as { error?: { code?: string; details?: { code?: string }[] }; code?: string } | null;
      const retry = Number(response.headers.get("Retry-After") ?? "");
      throw new SyncHttpError(
        response.status,
        // The public reason (e.g. RESYNC_REQUIRED) is more precise than the status family code.
        envelope?.error?.details?.[0]?.code ?? envelope?.error?.code ?? envelope?.code,
        Number.isFinite(retry) && retry > 0 ? retry : response.status === 429 ? 60 : undefined,
      );
    }
    return payload as T;
  }
  return {
    status: () => call("status"),
    scopes: async () => (await call<{ scopes: ScopeInfo[] }>("scopes")).scopes,
    pull: ({ scope, cursor, limit }) => {
      const query = new URLSearchParams();
      if (scope) query.set("scope", scope);
      if (cursor) query.set("cursor", cursor);
      if (limit) query.set("limit", String(limit));
      return call<PullPage>(`pull${query.size ? `?${query}` : ""}`);
    },
    push: async (body) => (await call<{ results: PushResult[] }>("push", body)).results,
  };
}
