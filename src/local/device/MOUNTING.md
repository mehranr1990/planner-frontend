# Device and account UX: mounting (coordinator)

All components are presentational + hooks, take their dependencies by props, work with zero network, and read strings
from the next-intl namespace `LocalDevice` (`src/messages/{en,fa}/localDevice.json`, AI-written Persian, needs a human review).

## 1. Messages (two registrations)
- DONE by lane F: `src/messages/client.ts` (imports + `LocalDevice` in both locale objects). `messages/index.ts` needs no edit (it spreads `clientMessages`), and `messages.test.ts` passes the namespace check.
- YOURS: `src/local/boot/local-messages.ts`: import `enLocalDevice` / `faLocalDevice` and add `LocalDevice: ...` to both `localMessages.en` and `.fa`, otherwise the local shell throws on a missing namespace (the boot `local-messages.test.ts` fails once a mounted screen imports these components).

## 2. Where each piece goes
Everything comes from `@/local/device`. `db` and `mode` come from `useLocalProfile()` (`profile.db`, `profile.mode`, `profile.profile` is the profile id).

| Piece | Where | Props |
|---|---|---|
| `FirstUseNotice` | top of the local shell content (overview or `local-frame`, above the routed screen), non-blocking | `db` |
| `AccountSuggestion` | below the notice, or in Settings > Account; hide it when signed in | `db`, `onOpenAccount`, `hidden` |
| `ConnectedSyncStatusStrip` | Settings > Device (and optionally a compact header) | `db`, `mode`, optional `localSave` |
| `StoragePanel` | Settings > Device > Storage | optional `saveError`, `saveErrorWhat` |
| `BackupRestorePanel` | Settings > Device > Backup and restore | `api` (see 3) |
| `RemoveDeviceData` | Settings > Device, LAST, separate card | `db`, `profileId`, `backupApi`, `onRemoved` |

Settings cannot be edited by lane F, so add one `DeviceSettingsSection` in `settings-extras.tsx` that stacks, in this order:
`ConnectedSyncStatusStrip`, `StoragePanel`, `BackupRestorePanel`, `AccountSuggestion`, `RemoveDeviceData`.
Each card is `flex flex-col gap-3`; give the stack `flex flex-col gap-4` (single column, fine at 390px; no fixed widths).

```tsx
const p = useLocalProfile();            // { profile, mode, db, status }
const backupApi = useMemo(() => (p.db ? createBackupApi(p.db, p.profile) : null), [p.db, p.profile]);
<ConnectedSyncStatusStrip db={p.db} mode={p.mode} />
<StoragePanel />
{backupApi ? <BackupRestorePanel api={backupApi} /> : null}
<AccountSuggestion db={p.db} onOpenAccount={() => hardNavigate(AUTH_ROUTES.signIn)} hidden={p.mode !== "no-account"} />
<RemoveDeviceData db={p.db} profileId={p.profile} backupApi={backupApi ?? undefined} onRemoved={() => window.location.assign("/local")} />
```
- `onOpenAccount`: the existing entry points are `AUTH_ROUTES.signIn` / `AUTH_ROUTES.signUp` in `src/features/auth/navigation.ts` (`/sign-in`, `/sign-up`, online tree, full document navigation via `hardNavigate`). Lane F builds no auth. Signing in does not migrate or upload anything (see account copy).
- `onRemoved`: after the data is gone the open DB handle is closed; reload to a fresh profile. Never pass logout/401 handlers here and never call `removeProfileData` from them.
- `FirstUseNotice` can also sit in `local-frame` for the first screen; it renders nothing until its stored flag is read, so it never flashes after dismissal.

## 3. Binding the real backup library (`createBackupApi`)
Lane E exposes `createBackup/inspectBackup/planRestore/executeRestore/getRestoreState/recoverInterruptedRestore`. Write a ~60 line adapter in the coordinator's file (not in `device/`) that returns a `BackupApi` (`src/local/device/backup-api.ts`):
- `supportedModes`: `["empty","merge","import-new"]`, plus `"replace"` only if lane E really exposes a destructive mode.
- `createBackup()` -> `{ blob, filename, summary }`: map manifest entity counts to `{label, count}` rows (labels already localised or plain table names), `fileCount/fileBytes`, `unsyncedCount` (outbox count), and `missing: string[]` from the lane-E `report` (plain sentences, shown as is, `dir="auto"`).
- `inspect(file)` -> `{ok:true, handle, createdAt, itemCount, fileCount, bytes}` or `{ok:false, kind, detail?}` where `kind` is one of `corrupt | newer | incomplete | unsupported | too-large | unknown` (map lane-E error classes; anything else `unknown`).
- `plan(inspection, mode)` -> dry-run counts (`willAdd/willMerge/willSkip/collisions/conflicts`, `snapshot`, `blockedReason?`). The adapter keeps `inspection.handle` and returns it as `plan.handle`.
- `execute(plan, {onProgress})` -> `{ok, added, merged, skipped, conflicts, rolledBack?, error?}`. Throwing is also handled (shown as failed). Pass a `LocalStorageError` as `error` to get the quota/blocked explanation.
- `getRestoreState()` -> `{interrupted}`; `recoverInterrupted()` -> same result shape.
The adapter closes over `db` and the profile id.

## 4. Persistence of dismissals (decision)
Flags are rows in the PROFILE database `meta` table: `device.firstUseNoticeDismissedAt`, `device.accountSuggestionDismissedAt`, `device.persistAskedAt` (reserved). Reason: they describe this profile's data, removing the profile resets them, accounts get their own, and no registry write or network is needed. They are plain `meta.put` (not user data, no outbox). They are not business data: lane E may want to exclude `device.*` meta keys from backups.

## 5. Facts about `removeProfileData` (read, not edited)
`registry.removeProfileData(id)` closes this tab's cached connection (`closeLocalDb`, marked intentional so it does not fire `onDbClosed`), `Dexie.delete(dbName)`, then deletes the registry row and clears `activeProfile` if it matched. Other tabs: Dexie's delete fires `versionchange` in their connections; `local-db.ts` closes them and fires `onDbClosed("versionchange")`, which the update module turns into the "reload required" notice. Gaps to know about:
1. No explicit BroadcastChannel "profile removed" message: other tabs learn only through `versionchange`. A tab with an open transaction can delay the delete (Dexie reports it as blocked after a wait). The UI shows the error if the delete rejects.
2. It deletes the Dexie database only. localStorage device prefs (theme, planner settings) and Cache Storage (app shell) are left alone, which is intended for an app shell, but the person should know prefs survive.
3. Blob/files (lane D) live in the same profile DB per the stores; if lane D uses a separate DB or OPFS, `removeProfileData` does not delete it.

## 6. Status strip sources
- Saved on this device: `localSave` prop (default `saved` when `db` is open); pass `{state:"error", reason}` after a failed write (e.g. from a `LocalStorageError`).
- Cloud sync: derived from `mode` only; never reports syncing (engine is future work).
- Offline readiness: `useOfflineReadiness()` from `@/local/install` AND the DB being open.
- Unsynced count: `countPending(db)`, refreshed by `subscribeLocalChanges`.
