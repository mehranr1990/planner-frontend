# Account stub (SYNTHETIC API, not the real Backend)

A plain `node:http` test double for the P16 sign-in acceptance run. It is NOT the Planexa Backend, has no database,
and proves nothing about the real server. It exists so the real client sign-in path can be driven with two made-up users.

Run (no install needed, Node >= 18):

    PORT=4010 STUB_APP_ORIGINS=http://localhost:3000 node scripts/p16-e2e/account-stub/server.mjs

Build the app variant with `NEXT_PUBLIC_API_ORIGIN=http://localhost:4010` and `NEXT_PUBLIC_API_MODE=live`, and open the app on
`http://localhost:3000` (use `localhost` for both: the session cookie is HttpOnly, SameSite=Lax, same-site across ports).

## Implemented (what the client calls)
| Endpoint | Behaviour |
|---|---|
| `POST /api/v1/auth/sign-in/email` | `{email,password}`; 401 envelope on mismatch; 403 if the `Origin` header is not an allowed app origin; sets cookie `stub_session` (1 h) |
| `GET /api/v1/auth/get-session` | `200 null` without a valid session, else `{session,user}` (what `probeSession` reads) |
| `POST /api/v1/auth/sign-out` | drops the session, clears the cookie |
| `GET /api/v1/me`, `/me/spaces`, `/me/settings` | session required (401 envelope otherwise); minimal valid shapes |
| any other path | 404 envelope, and it is LOGGED (so a run can prove no `/sync` or upload call happened) |
| `OPTIONS *` | CORS preflight for the allowed app origins, with credentials |

Users: `a@example.test` / `password-a-123` (id `...000a`), `b@example.test` / `password-b-123` (id `...000b`).

## Control endpoints (stub only, prefix `/__stub`)
- `POST /__stub/expire` body `{"user":"a"|"b"}` (omit = all): the session vanishes server-side; next session read answers `200 null`.
- `POST /__stub/mode` body `{"mode":"ok"|"http500"|"down"}`: `http500` answers 500 to everything; `down` destroys the socket (unreachable Backend).
- `GET /__stub/log`: every non-control request (method, path, user). `GET /__stub/state`. `POST /__stub/reset`.

Not implemented: sign-up, verification, password flows, `/me/settings` PATCH, sessions list, every non-auth module.
