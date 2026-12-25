// Test-only helpers: a synthetic API behind a fake fetch (NOT the real Backend). Imported by *.test.* files only.
import { createApiClient } from "@/api/client";

export interface FakeUser {
  id: string;
  email: string;
  name: string;
}

export interface FakeServer {
  /** The cookie session as the server sees it: null = signed out / expired. */
  session: { user: FakeUser; expiresAt: string } | null;
  /** How the server behaves for every request. */
  mode: "ok" | "offline" | "http500" | "http401" | "http403" | "hang";
  calls: string[];
}

export const userA: FakeUser = { id: "00000000-0000-4000-8000-00000000000a", email: "a@example.test", name: "Account A" };
export const userB: FakeUser = { id: "00000000-0000-4000-8000-00000000000b", email: "b@example.test", name: "Account B" };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function createFakeServer(): FakeServer & { client: ReturnType<typeof createApiClient> } {
  const server: FakeServer = { session: null, mode: "ok", calls: [] };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    server.calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (server.mode === "offline") throw new TypeError("Failed to fetch");
    if (server.mode === "hang") {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    if (server.mode === "http500") return json(500, { error: { code: "INTERNAL", message: "x", requestId: "r" } });
    if (server.mode === "http401") return json(401, { error: { code: "UNAUTHENTICATED", message: "x", requestId: "r" } });
    if (server.mode === "http403") return json(403, { error: { code: "FORBIDDEN", message: "x", requestId: "r" } });
    if (url.pathname === "/api/v1/auth/get-session") {
      const s = server.session;
      if (!s) return json(200, null);
      const now = new Date().toISOString();
      return json(200, {
        session: { id: "s-" + s.user.id, userId: s.user.id, token: "never-used", expiresAt: s.expiresAt, createdAt: now, updatedAt: now },
        user: { ...s.user, emailVerified: true, image: null, createdAt: now, updatedAt: now },
      });
    }
    if (url.pathname === "/api/v1/auth/sign-out" && init?.method === "POST") {
      server.session = null;
      return json(200, { success: true });
    }
    return json(404, { error: { code: "NOT_FOUND", message: "x", requestId: "r" } });
  }) as typeof fetch;
  const client = createApiClient({ origin: "http://api.test", fetch: fetchImpl });
  return Object.assign(server, { client });
}

export const inOneHour = () => new Date(Date.now() + 3_600_000).toISOString();
