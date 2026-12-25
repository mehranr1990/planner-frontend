# Account and local profile (P16 lane K)

Scope: complete the EXISTING sign-in (`/sign-in`, cookie session) and its relation to the local profile. No new auth system,
no Sync engine, no linking/merge (that is P18). Decisions D-08, R-11..R-14, OD-03, OD-09 of P12.

## Rules (each one has a test in `account.test.ts` / `account-ui.test.tsx`)
1. A profile id is a pure function of the server user id; each profile is its own IndexedDB (rows, outbox, drafts). Nothing here reads one profile to write another.
2. Signed in does not mean Sync: the profile mode stays `account-sync-off`, the outbox is never drained, and the only network call this folder makes is `GET /api/v1/auth/get-session` (+ `POST /auth/sign-out` on the person's click).
3. Device (no-account) data is never copied, merged, uploaded or deleted by signing in, switching or logging out.
4. Logout, expiry, 401, 403, 5xx, offline and timeout never delete data and never close or swap the open profile.

## When a request is allowed at all (gating)
A device that never signed in makes ZERO requests (boot, focus, online, timers, "Check again"). `source.probe()` only reads the server when
(a) the registry already has an account profile or a cached session record, or (b) the "sign-in started" marker exists, written by
`startLocalSignIn()` right before leaving for `/sign-in` (valid 15 min; spent by the first probe on return, whatever the answer). With no reason the
answer is `unknown/no-account` (shown as "no account", not as a failure). A signed-out answer never creates a cache record on a device without one.
Tests: `account-gating.test.tsx` (fresh device zero calls with real providers; one call after the marker; one call with an account profile).

## How the local tree learns the session (no blocking)
`LocalProfileProvider` takes `getSession`. `source.getSession` (the one passed in `local-providers.tsx`) makes ONE `get-session` read (when allowed, see above) through the
existing client (`probeSession`) with a 2.5 s abort timeout, and:
- resolves `{userId}` ONLY for a definite signed-in answer -> that account's own profile opens (an empty one the first time);
- REJECTS for everything else (signed out, expired, offline, timeout, 403, 5xx, no API configured) -> the provider opens the LAST ACTIVE profile. It never resolves `null` (that would mean "switch to the device profile").
Cache (registry `meta`, own connection, best-effort): `account.lastSession` (state, user id, label, expiry: display and an offline expiry inference only; it never selects a profile), `account.declinedUserId`, `account.transition`. `repos/account-hint` (localStorage) is also written on a signed-in answer.
A mock build with no API origin makes no request at all.

## Session changes while the tab is open
`LocalAccountProvider` only OBSERVES (re-reads on focus, `online`, every 2 min, throttled to 15 s). It never reopens a profile by itself:
- other account signed in -> `mismatch`: non-blocking notice "A different account is signed in" with "Open this account's data" (explicit switch) or "Keep what is open" (also persisted as `declinedUserId`, so a reload does not switch either);
- signed out / expired -> same profile stays open and editable, status "Signed out", banner with Sign in; offline/unreachable is reported as "could not be checked", not as signed out (only a passed cached expiry time reads as expired).
A switch = `persistAllDirty()`, `source.requestSwitch(...)`, `refreshSession()`. The request is consumed by the next `getSession` with no network, so switching works offline too. Switching to another account opens THAT account's profile DB; a different account never inherits rows.

## First sign-in with existing device data
Boot opens the account's own profile (empty). If the previously open profile differs (device or another account) a `transition` is stored and shown once as a dismissible notice: "Nothing was copied, merged or uploaded ... linking is a later step you choose". Button "Use device data" returns to the device profile (and remembers the choice while that account stays signed in). Linking/merge is NOT implemented.

## Return path
`startLocalSignIn()` navigates to the existing `/sign-in?next=<current local URL>`; the existing `SignInScreen` already hard-navigates to a `safeNextPath` target, and `/local/...` (or `/personal/...` under takeover) is one. No change in `features/auth`. A non-local current page falls back to the local tasks URL.

## Known limits
- `registry-meta.ts` opens the registry DB itself (registry.ts keeps its handle private); it hard-codes registry schema version 1 like registry.ts does.
- Another tab signing in/out is noticed on the next focus/timer, not instantly.
- After signing out you reach an account's data again by signing in as that account (a "use account data while signed out" switch is not offered).
- Persian strings are AI-written, need human review.
