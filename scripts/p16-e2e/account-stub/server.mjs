// SYNTHETIC API STUB. This is NOT the real Planexa Backend: a test double for the local-tree sign-in
// acceptance run (P16). It implements only what the client calls for sign-in, the session read, /me,
// /me/spaces, /me/settings (read) and sign-out, for two made-up users, with a cookie session. Everything
// else is a 404 that is LOGGED, so an acceptance run can prove the client never called /sync etc.
//
//   node scripts/p16-e2e/account-stub/server.mjs            (PORT=4010, STUB_APP_ORIGINS=http://localhost:3000)
//
// Control endpoints (not part of any real API, prefix /__stub): see README.md.
import http from "node:http";
import { randomUUID } from "node:crypto";

export const USERS = {
  a: { id: "00000000-0000-4000-8000-00000000000a", email: "a@example.test", name: "Account A", password: "password-a-123" },
  b: { id: "00000000-0000-4000-8000-00000000000b", email: "b@example.test", name: "Account B", password: "password-b-123" },
};
const COOKIE = "stub_session";
const SESSION_MS = 60 * 60 * 1000;

export function createStub({ appOrigins = ["http://localhost:3000", "http://127.0.0.1:3000"], now = () => Date.now() } = {}) {
  /** token -> { userId, expiresAt (ms), createdAt } */
  const sessions = new Map();
  const log = [];
  let mode = "ok"; // ok | http500 | down (down: the socket is destroyed, like an unreachable Backend)

  const envelope = (code) => ({ error: { code, message: code, requestId: randomUUID() } });
  const userBy = (pred) => Object.values(USERS).find(pred);
  const publicUser = (u) => ({
    id: u.id,
    email: u.email,
    emailVerified: true,
    name: u.name,
    image: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  function cors(origin) {
    if (!origin || !appOrigins.includes(origin)) return {};
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Headers": "Content-Type, If-Match, Idempotency-Key, X-Request-Id",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
      "Access-Control-Expose-Headers": "ETag, X-Request-Id",
      Vary: "Origin",
    };
  }

  function cookieToken(header) {
    for (const part of String(header ?? "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === COOKIE) return v.join("=");
    }
    return null;
  }

  function currentSession(token) {
    const s = token ? sessions.get(token) : undefined;
    if (!s) return null;
    if (s.expiresAt <= now()) {
      sessions.delete(token);
      return null;
    }
    return { token, ...s };
  }

  /** Pure routing: { method, path, headers, body } -> { status, headers, body, destroy? }. No sockets. */
  function route({ method, path, headers = {}, body }) {
    const origin = headers.origin;
    const base = { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(origin) };
    const reply = (status, payload, extra = {}) => ({ status, headers: { ...base, ...extra }, body: payload === undefined ? "" : JSON.stringify(payload) });

    if (path.startsWith("/__stub/")) return control({ method, path, body }, reply);

    log.push({ method, path, at: new Date(now()).toISOString(), user: currentSession(cookieToken(headers.cookie))?.userId ?? null });
    if (method === "OPTIONS") return { status: 204, headers: { ...cors(origin) }, body: "" };
    if (mode === "down") return { status: 0, headers: {}, body: "", destroy: true };
    if (mode === "http500") return reply(500, envelope("INTERNAL"));

    const session = currentSession(cookieToken(headers.cookie));
    const user = session ? userBy((u) => u.id === session.userId) : null;

    if (method === "POST" && path === "/api/v1/auth/sign-in/email") {
      // The real Backend requires a trusted Origin for state-changing auth calls.
      if (origin && !appOrigins.includes(origin)) return reply(403, envelope("FORBIDDEN"));
      const found = userBy((u) => u.email === String(body?.email ?? "").toLowerCase() && u.password === body?.password);
      if (!found) return reply(401, envelope("UNAUTHENTICATED"));
      const token = randomUUID();
      sessions.set(token, { userId: found.id, createdAt: now(), expiresAt: now() + SESSION_MS });
      return reply(
        200,
        { redirect: false, token, user: publicUser(found) },
        { "Set-Cookie": `${COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_MS / 1000}` },
      );
    }
    if (method === "GET" && path === "/api/v1/auth/get-session") {
      if (!session || !user) return reply(200, null);
      const iso = (ms) => new Date(ms).toISOString();
      return reply(200, {
        session: { id: session.token, userId: user.id, token: session.token, expiresAt: iso(session.expiresAt), createdAt: iso(session.createdAt), updatedAt: iso(session.createdAt) },
        user: publicUser(user),
      });
    }
    if (method === "POST" && path === "/api/v1/auth/sign-out") {
      if (session) sessions.delete(session.token);
      return reply(200, { success: true }, { "Set-Cookie": `${COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0` });
    }
    // Everything below needs a session, like the real API (401 envelope, no data).
    if (path === "/api/v1/me" || path === "/api/v1/me/spaces" || path === "/api/v1/me/settings") {
      if (!user) return reply(401, envelope("UNAUTHENTICATED"));
      if (method === "GET" && path === "/api/v1/me") return reply(200, publicUser(user));
      if (method === "GET" && path === "/api/v1/me/spaces") {
        return reply(200, [{ id: "10000000-0000-4000-8000-" + user.id.slice(-12), kind: "PERSONAL", ownerUserId: user.id, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
      }
      if (method === "GET" && path === "/api/v1/me/settings") {
        return reply(200, { locale: "en", timezone: "UTC", preferredCalendar: "GREGORIAN", firstDayOfWeek: 1 }, { ETag: '"1"' });
      }
    }
    return reply(404, envelope("NOT_FOUND"));
  }

  function control({ method, path, body }, reply) {
    if (method === "GET" && path === "/__stub/state") {
      return reply(200, { mode, sessions: [...sessions.entries()].map(([token, s]) => ({ token: token.slice(0, 8), ...s })) });
    }
    if (method === "GET" && path === "/__stub/log") return reply(200, log);
    if (method === "POST" && path === "/__stub/expire") {
      // body.user = "a" | "b" | omitted (all). The session disappears server-side: the next session read is signed out.
      const wanted = body?.user ? USERS[body.user]?.id : null;
      let n = 0;
      for (const [token, s] of sessions) if (!wanted || s.userId === wanted) (sessions.delete(token), n++);
      return reply(200, { expired: n });
    }
    if (method === "POST" && path === "/__stub/mode") {
      if (!["ok", "http500", "down"].includes(body?.mode)) return reply(400, envelope("BAD_REQUEST"));
      mode = body.mode;
      return reply(200, { mode });
    }
    if (method === "POST" && path === "/__stub/reset") {
      sessions.clear();
      log.length = 0;
      mode = "ok";
      return reply(200, { ok: true });
    }
    return reply(404, envelope("NOT_FOUND"));
  }

  return { route, sessions, log, setMode: (m) => (mode = m) };
}

export function startServer({ port = Number(process.env.PORT ?? 4010), appOrigins } = {}) {
  const origins = appOrigins ?? (process.env.STUB_APP_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000").split(",").map((s) => s.trim());
  const stub = createStub({ appOrigins: origins });
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body;
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
      } catch {
        body = undefined;
      }
      const out = stub.route({ method: req.method, path: new URL(req.url, "http://stub").pathname, headers: req.headers, body });
      if (out.destroy) return req.socket.destroy();
      res.writeHead(out.status, out.headers);
      res.end(out.body);
    });
  });
  server.listen(port, () => console.log(`[account-stub] SYNTHETIC API STUB (not the real Backend) on http://localhost:${port}, app origins: ${origins.join(", ")}`));
  return server;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("account-stub/server.mjs") || process.argv[1]?.endsWith("account-stub\\server.mjs")) startServer();
