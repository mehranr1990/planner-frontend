# P13 browser-storage isolation notes (REPO agent, read-only analysis of P11 code)

Scope: every `localStorage` / `sessionStorage` literal under `src/` (non-test). `src/lib` has none. Cookies are out of scope
(`mp-preferences`, `mp-planner` are display preferences).

## Keys

| Key | Storage | Where | Account data? | Cleared on logout / expiry? | Account-scoped key? |
|---|---|---|---|---|---|
| `mp-focus-session` (FOCUS_STORAGE_KEY) | local | features/focus/focus-store.ts | yes (running timer, task ids) | yes (ACCOUNT_STORAGE_KEYS) | no |
| `mp-overview-slot-dismissals` | local | features/overview/domain/slot-dismissals.ts | yes (per-account UI state tied to account content) | yes | no |
| `mp-sheet-opened` (OPENED_KEY; also used by company/messaging/project/social/team sheet-params) | session | features/sheets/sheet-params.ts | yes (last opened sheet URL, may contain ids) | yes | no |
| `mp-focus-pending-entries` (FOCUS_PENDING_KEY) | local | features/focus/focus-store.ts | YES: finished focus cycles not yet confirmed written (opId, day, ms, timezone) | NO | no |
| `mp-focus-server` (MIRROR_KEY) | local | features/focus/focus-recovery.ts | YES: mirror of the server focus session + in-flight command key | NO | no |
| `mp-msg-search-history` | local | features/messages/search/search-screen.tsx | yes (private search terms) | NO | no |
| `planner.push.device` | local | features/push/browser-push.ts | account-bound (server push-subscription id + endpoint registered for the signed-in user) | NO | no |
| `company-scope:<companyId>` | session | features/companies/company-gate.tsx | account-ish (department scope per company) | NO (tab-scoped, dies with the tab) | by company id, not user id |
| `mp-calendar-hidden-layers` | local | features/calendar/calendar-context.tsx | no (device UI preference) | no (intended) | n/a |
| `mp-task-create-more` | local | features/tasks/create/task-create-screen.tsx | no (device UI preference) | no (intended) | n/a |

Cleanup runs in exactly one place: `leaveToSignIn` -> `clearPrivateStorage` (features/auth/session.tsx), which calls
`clearPrivateDrafts()` (in-memory only) and removes `ACCOUNT_STORAGE_KEYS = [mp-focus-session, mp-overview-slot-dismissals, mp-sheet-opened]`.
It runs on explicit sign-out and on a 401 (`handleApiErrorGlobally`). Nothing runs on an account switch that does not pass through
`leaveToSignIn`, and nothing is user-id scoped. No key contains the user id.

## Findings

1. Focus is NOT account-scoped today. `mp-focus-session` is cleared on logout/401, but `mp-focus-pending-entries` and
   `mp-focus-server` are not in `ACCOUNT_STORAGE_KEYS`. Account A's unconfirmed focus cycles (and A's server-session mirror) survive logout.
   After B signs in on the same browser, the pending queue (`pendingStore`) loads from the same key and its drain appears to POST (drain code not traced) A's focus
   entries (with A's opIds / timezone) under B's session; `mp-focus-server` would make B's recovery controller send heartbeat/FINISH/DISCARD
   commands for A's server session id. Same exposure for `mp-msg-search-history` (A's search terms visible to B) and
   `planner.push.device` (B sees "this browser is subscribed" with A's subscription id).
2. Not a P13 local-profile problem: local data (tasks, outbox, drafts) is per-profile IndexedDB (`planexa-local-<profileId>`) and is
   isolated by construction (tests: account A -> B -> A). The risk is confined to these legacy localStorage keys of the online tree.
3. Also relevant to P13 local mode: if local screens start reusing the Focus store, a signed-out/device profile and an account profile would
   share `mp-focus-session` (single key). Local focus state must move to the profile DB `drafts` table (key per feature) before reuse.

## Smallest remaining change (NOT applied; P11 code untouched)

Add the four missing keys to the cleanup list in `features/auth/session.tsx`:

```ts
export const ACCOUNT_STORAGE_KEYS = [FOCUS_STORAGE_KEY, FOCUS_PENDING_KEY, "mp-focus-server", "mp-msg-search-history", SLOT_DISMISSALS_KEY, OPENED_KEY];
```

(export `MIRROR_KEY` and `HISTORY_KEY` from their modules). Caveat: clearing `mp-focus-pending-entries` on logout discards unsent
focus entries; if that data loss is unacceptable, scope the key by user id instead (`mp-focus-pending-entries:<userId>`) and leave it
uncleared, which also covers account switches that bypass `leaveToSignIn`. `planner.push.device` should be cleared together with the
server unsubscribe on logout, or checked against the current user.
