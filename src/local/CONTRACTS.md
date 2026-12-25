# P13 local-first foundation — module contracts (owned by the main agent; agents must not edit)

Worktree `D:\New folder\planner-p13`, branch `feature/p13-offline-foundation`, base Client `d4e46da5ab280eacc2794ac01709cde268851213`.
Next 16.4.6 + React 19.3 + TS strict. Dexie 4.4.7, dexie-react-hooks 4.4.0, fake-indexeddb 6.2.9 (dev, unit tests only). Online tree lives in `src/app/(online)/**` (moved, unchanged). Local tree: `src/app/(local)/**`.
Source style: double quotes, 2 spaces, short "why" comments. No new dependencies without telling the main agent.

## Hard rules for every agent
- Edit ONLY the files you own (listed in your brief). Anything else: tell the main agent in your report.
- Never run `next build`, `next dev`, `next start`, `npm install/ci`, Playwright, or start any server/browser. The main agent builds and runs browsers sequentially.
- You MAY run `npx vitest run <your test files>` and (at most twice) `npx tsc --noEmit -p tsconfig.json`; ignore errors in files you do not own but report them.
- No git commit/stash/reset/checkout/clean. No edits outside `D:\New folder\planner-p13`. Do not touch `compose.yaml`, Backend, or other worktrees.
- Never invent success: an unfinished repository must refuse with `LocalUnavailableError` (see below), never return fabricated data.
- No Sentry, OpenTelemetry, custom encryption, rollback feature, Serwist, Vite.

## Identity & modes (vocabulary)
- Profile id: `"device"` (no account) or `"acct-<first 24 hex of sha256(serverUserId)>"`. One IndexedDB per profile: `planexa-local-<profileId>`. Registry DB: `planexa-local-registry` (list of profiles, active profile id).
- Modes: `no-account` | `account-sync-off` | `account-sync-on`. Signing up/in NEVER uploads or migrates data automatically; Sync is a separate explicit opt-in (not built in P13: only the flag + outbox exist). Logout / session expiry never deletes a profile DB, drafts or outbox.
- Local `Task`/records use stable client-generated ids (`crypto.randomUUID()`), `rev` integer, `updatedAt` epoch ms.

## `src/local/db/index.ts` (owner: DB agent) — public API
```ts
export type ProfileId = string;
export type ProfileMode = "no-account" | "account-sync-off" | "account-sync-on";
export interface ProfileRecord { id: ProfileId; mode: ProfileMode; accountRef?: string; createdAt: number; lastOpenedAt: number }
export const DEVICE_PROFILE: ProfileId; // "device"
export function profileIdForAccount(serverUserId: string): Promise<ProfileId>; // sha256 based, async (crypto.subtle)
export function dbNameFor(profile: ProfileId): string;

// registry
export function listProfiles(): Promise<ProfileRecord[]>;
export function ensureProfile(p: { id: ProfileId; mode: ProfileMode; accountRef?: string }): Promise<ProfileRecord>;
export function setProfileMode(id: ProfileId, mode: ProfileMode): Promise<void>;
export function getActiveProfile(): Promise<ProfileId | undefined>;
export function setActiveProfile(id: ProfileId): Promise<void>;
export function removeProfileData(id: ProfileId): Promise<void>; // explicit user action only; never called by logout

// per-profile database
export interface LocalDb extends Dexie { /* tables below */ }
export function openLocalDb(profile: ProfileId): Promise<LocalDb>; // one cached instance per profile; runs migrations; throws LocalStorageError
export function closeLocalDb(profile: ProfileId): void;
export const SCHEMA_VERSION: number; // latest Dexie version declared
// tables (v1): meta{key}, outbox{++seq,&opId,entityType,entityId,status,createdAt}, drafts{key}, tasks{id,updatedAt,date,done}, tombstones{id}

// atomic primitives
export interface OutboxOp { opId?: string; entityType: string; entityId: string; op: "create"|"update"|"delete"; baseRev?: number; payload: unknown }
export function writeAtomic<T>(db: LocalDb, tables: Table[], work: (tx) => Promise<T>, ops?: OutboxOp[]): Promise<T>; // entity writes + outbox rows in ONE rw transaction, any throw rolls back everything; classifies errors
export function listOutbox(db: LocalDb, filter?: { status?: "pending"|"sending"|"failed" }): Promise<OutboxRecord[]>;
export function countPending(db: LocalDb): Promise<number>;

// drafts (unsaved form/timer state that must survive navigation, reload and old-tab closure)
export function saveDraft(db: LocalDb, key: string, value: unknown): Promise<void>;
export function loadDraft<T>(db: LocalDb, key: string): Promise<T | undefined>;
export function clearDraft(db: LocalDb, key: string): Promise<void>;

// storage / quota / errors
export type StorageErrorKind = "quota" | "blocked-version" | "version-downgrade" | "closed" | "unavailable" | "aborted" | "unknown";
export class LocalStorageError extends Error { kind: StorageErrorKind; cause?: unknown }
export function classifyStorageError(e: unknown): LocalStorageError;
export interface StorageStatus { persisted: boolean | null; usage: number | null; quota: number | null; ratio: number | null; level: "ok"|"warn"|"critical"|"unknown" }
export function getStorageStatus(): Promise<StorageStatus>;
export function requestPersistence(): Promise<boolean>;
// connection-closed handling (another tab upgraded the schema)
export function onDbClosed(profile: ProfileId, cb: (reason: "versionchange"|"close") => void): () => void;
```
Migration registry: `src/local/db/migrations/v<N>.ts`, each exports `{ version, stores, upgrade? }`; `schema.ts` applies them in order. Later phases only append.

## `src/local/repos/index.ts` (owner: REPO agent)
```ts
export class LocalUnavailableError extends Error { feature: string }
export function createLocalRepositories(db: LocalDb): Repositories; // every slot of `Repositories` (src/data/repositories.ts) is either real (Dexie) or a refusing stub
export function useLocalProfile(): { profile: ProfileId; mode: ProfileMode; db: LocalDb | null; status: "opening"|"ready"|"error"; error?: LocalStorageError }
export function LocalProfileProvider(props: { children }): JSX.Element
export function resolveProfileForSession(session: { userId: string } | null, opts: { syncEnabled: boolean }): Promise<{ profile: ProfileId; mode: ProfileMode }>
```
Real in P13: `tasks` (minimal, Dexie-backed, via `writeAtomic`, outbox row per write). Everything else refuses.

## `src/local/sw/**`, `public/sw.js`, `scripts/local-sw-manifest.mjs`, install UI (owner: SW agent)
- Same `public/sw.js`, scope `/`, push + notificationclick unchanged. Spike-proven design in `D:\New folder\planner-p13-spike\public\sw.js` and `scripts\spike-sw-manifest.mjs` (reference only; do not copy wholesale, do not edit).
- Message protocol page→worker: `{type:"SKIP_WAITING"}`, `{type:"GET_VERSION"}`; reply `{type:"VERSION", version, contentHash, cacheId}` on `event.ports[0]`.
- Worker never calls `skipWaiting()` on install when a local precache manifest is present. First install activates on its own.
- Precache = only what the local shell needs (entry document(s), its JS/CSS/fonts, manifest, icons, lazy chunks the local route table can reach). NOT the whole `.next/static`.
- Generated file `public/local-precache.js` defines `self.__LOCAL = {version, contentHash, cacheId, deploymentId, shellUrls, assets}`; identity = content hash of the asset list + build, NOT `BUILD_ID`.
- Page-side API `src/local/sw/index.ts`: `registerLocalSw()`, `swStore` (`subscribe/getSnapshot`), `applyUpdate()`, `checkForUpdate()`, `askVersion()`; state shape `{supported, registered, controlled, installing, waiting, waitingVersion?, activeVersion?, error?, controllerChanges, controllerChangedSincePageLoad}`. Never reloads by itself.
- `src/local/install/**`: install guidance model (`getInstallGuidance()` returns platform-specific steps for Android Chrome / iOS Safari Home-Screen / desktop + `beforeinstallprompt` capture) and a presentational component; offline-readiness model (`useOfflineReadiness()` → `{state:"not-ready"|"preparing"|"ready"|"update-waiting", cachedAssets, expectedAssets}`).

## `src/local/update/**` (owner: UPD agent)
Consumes `@/local/sw` and `@/local/db`. Provides: `useUpdateFlow()` (Update/Later decision state, `canReloadNow()` gate that is false while any registered dirty source or active timer exists; Update then waits or saves drafts and tells the user), `registerDirtySource(id, {isDirty(), persist(): Promise<void>})`, `useAppVersion()` (display string `version · contentHash8`), multi-tab coordination (BroadcastChannel `planexa-local`: "new version active", "db upgraded", leader-free; plus handling `onDbClosed` → "reload required" state that blocks writes in the old tab), and the `<UpdateBanner/>`/`<VersionBadge/>`/`<ReloadRequiredNotice/>` components. Persian + English strings in `src/local/update/messages.ts` (own object, not the global catalogue).

## `src/app/(local)/**`, `src/local/boot/**`, `src/local/routes/**` (owner: BOOT agent)
Second root layout (no request APIs), static entry/entries, `rewrites()` in `next.config.ts` (BOOT owns `next.config.ts` edits), client route table, local providers composition (`LocalProviders`: LocaleRoot-like next-intl provider with explicit props, theme, QueryClient WITHOUT 401 handler, `DataProvider repositories={createLocalRepositories(db)}`, PlannerSettings from localStorage; NO `AuthGate`, no session fetch), pre-hydration script, client not-found/redirect/title replacements, state-preserving local navigation (click delegation + `window.history` integration + experiment with the service worker answering the entry's genuine RSC payload; fallback: drafts persisted before leaving), a `/local/**` URL prefix always served by the shell, real-URL takeover (`/personal/**`, `/projects/**`) behind build flag `NEXT_PUBLIC_LOCAL_TAKEOVER=1` (default OFF until P14–P16 repositories exist).

## Parallel phases (P14–P16)
Final lane contracts, migration numbers (v3–v10 reserved), shared-file list and the main-agent-only registration procedure: `D:\New folder\PLANEXA_CLIENT_AUDIT\P13\P13_PARALLEL_CONTRACTS.md`. Shared files: schema.ts, repos/create.ts, routes/table.ts, routes/screens.tsx, boot/*, update/*, sw/*, public/sw.js, next.config.ts, package files.

## Route wiring (P14/P15)
Real rows (`implemented: true`) mirror the online page 1:1 (same ModuleGate/Suspense/screen) in `routes/screens/*-route.tsx`: overview, my-day, inbox, brain-dump, shutdown, goals, habits, journal, notes (notes-route, scoped `personalGap`), finance, focus, insights, review (+ index redirect), settings. `[[...id]]`/`[[...date]]` pages are two rows (`/x` and `/x/:param/*`). Still refused: calendar and planning (waiting for lane B2 seams: event dialog/planning screen need `personalGap`), `/personal/*` rest (work, support), `/projects/*`.
Mounted once in `ProfileScope` (boot/local-providers.tsx): `LocalFocusProvider` (children wait for the profile's Focus state) and `HabitsReminderWatcher`. `PersonalSheets` (SheetHost, `?sheet=`) is mounted by finance, goals and habits only.
