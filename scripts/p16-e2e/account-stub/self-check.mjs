// In-process check of the stub routing (no sockets, no server): node scripts/p16-e2e/account-stub/self-check.mjs
import { createStub, USERS } from "./server.mjs";
import assert from "node:assert/strict";
let t = 1000; const s = createStub({ now: () => t });
const O = { origin: "http://localhost:3000" };
let r = s.route({ method: "GET", path: "/api/v1/auth/get-session", headers: O });
assert.equal(r.body, "null"); assert.equal(r.headers["Access-Control-Allow-Origin"], O.origin);
r = s.route({ method: "POST", path: "/api/v1/auth/sign-in/email", headers: O, body: { email: "a@example.test", password: "bad" } }); assert.equal(r.status, 401);
r = s.route({ method: "POST", path: "/api/v1/auth/sign-in/email", headers: { origin: "http://evil.test" }, body: { email: "a@example.test", password: USERS.a.password } }); assert.equal(r.status, 403);
r = s.route({ method: "POST", path: "/api/v1/auth/sign-in/email", headers: O, body: { email: "a@example.test", password: USERS.a.password } }); assert.equal(r.status, 200);
const cookie = r.headers["Set-Cookie"].split(";")[0];
const H = { ...O, cookie };
r = s.route({ method: "GET", path: "/api/v1/auth/get-session", headers: H }); assert.equal(JSON.parse(r.body).user.id, USERS.a.id);
assert.equal(s.route({ method: "GET", path: "/api/v1/me/spaces", headers: H }).status, 200);
assert.equal(s.route({ method: "GET", path: "/api/v1/me", headers: O }).status, 401);
assert.equal(s.route({ method: "OPTIONS", path: "/api/v1/me", headers: O }).status, 204);
assert.equal(s.route({ method: "POST", path: "/__stub/expire", body: { user: "a" } }).body, '{"expired":1}');
assert.equal(s.route({ method: "GET", path: "/api/v1/auth/get-session", headers: H }).body, "null");
s.route({ method: "POST", path: "/__stub/mode", body: { mode: "http500" } }); assert.equal(s.route({ method: "GET", path: "/api/v1/auth/get-session", headers: H }).status, 500);
s.route({ method: "POST", path: "/__stub/mode", body: { mode: "ok" } });
r = s.route({ method: "POST", path: "/api/v1/auth/sign-in/email", headers: O, body: { email: "b@example.test", password: USERS.b.password } });
const hb = { ...O, cookie: r.headers["Set-Cookie"].split(";")[0] }; t += 3_700_000;
assert.equal(s.route({ method: "GET", path: "/api/v1/auth/get-session", headers: hb }).body, "null"); // natural expiry
assert.ok(s.log.some((e) => e.path === "/api/v1/me/spaces"));
console.log("stub ok");
