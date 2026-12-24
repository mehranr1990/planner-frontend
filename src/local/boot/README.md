# Local boot: the local shell inside the Next app (P13)

## Route-tree change

- Moved (earlier, mechanical): the whole online app now lives under `src/app/(online)/**` and keeps its own root layout. `src/app/manifest.ts` and `src/app/favicon.ico` stay at `src/app`.
- New: `src/app/(local)/layout.tsx` (second root layout: no request APIs, no `instant = false`, static) and `src/app/(local)/local-entry/page.tsx` (the one static entry; its body is `next/dynamic({ ssr: false })` inside a client wrapper, spike variant A).
- `next.config.ts`: `rewrites()` only (plus a no-store header for `/local-precache.js`). Nothing else changed.

| URL | Served by | Flag |
|---|---|---|
| `/local/:path*` | `/local-entry` (afterFiles) | always on |
| `/personal/:path*`, `/projects/:path*` | `/local-entry` (beforeFiles, so it beats the online pages) | only when `NEXT_PUBLIC_LOCAL_TAKEOVER=1` at build time (default off) |

`NEXT_PUBLIC_LOCAL_TAKEOVER` is read at build time (rewrites and the client `defaultUrlMode()`); build the local-takeover variant separately.

## Build and serve

`next build` then `next start` (never `next dev` for the SW tests). Entry URLs: `/local` (redirects to tasks), `/local/personal/tasks`, `/local/personal/tasks/create`, `/local/personal/tasks/<id>`, `/local/personal/my-day` (not-available screen), `/local/projects` (not-available screen). Offline cold start of any of them is the SW serving `/local-entry` for every navigation inside `/local/**`.

## How it fits together

- `src/local/routes/`
  - `path.ts`: pure URL mapping (`localPathFor`, `logicalPathFor`, `resolveLocalHref`); `/personal/tasks/x` <-> `/local/personal/tasks/x`; identity under takeover.
  - `table.ts`: the route table as data (`pattern -> screen, implemented, titleKey`). Later phases add rows here and a loader in `screens.tsx`.
  - `screens.tsx` + `screens/*`: lazy loaders of the REAL screens (`TasksScreen` + panels, `TaskCreateScreen`, `TaskDetailBody`, `TaskDetailDrawer`).
  - `navigation.ts`: history-backed store, `localNavigate(href, {replace})`, capture-phase click delegation on `document` (reaches portalled content). No document load.
  - `router-context.tsx`: overrides `AppRouterContext`, `PathnameContext`, `SearchParamsContext`, `PathParamsContext`, `NavigationPromisesContext`, so unmodified screens calling `useRouter().push`, `usePathname()` (logical path), `useSearchParams()`, `useParams()` and `<Link>` stay in the local tree.
  - `drawer.ts`: drawer vs page form, keyed to a per-document boot id in `history.state` (spike R4).
  - `route-view.tsx`: constant-shape tree (screen swaps only when the matched SCREEN changes; a different id or query string never remounts); the drawer is a sibling above the list.
  - `drafts.tsx`: leave flush, input guard, `useRouteDraft(key)`.
- `src/local/boot/`: `LocalProviders`, minimal `LocalFrame`, pre-hydration script, preferences, theme, message subset, `adapters.ts` (the only import point of db/repos/update/install/sw).

## Providers (`LocalProviders`)

Same order as `(online)/providers.tsx`, minus: AuthGate, session fetch, AccountProvider (`useAccount()` returns null outside it), the 401 `QueryCache/MutationCache` handlers and every `isLiveApi()` branch of the provider itself, cookie writes for refresh, `router.refresh()`. Plus: `LocalProfileProvider` -> gate (renders only once a profile DB is open; after a "closed" event the old tree stays mounted so unsaved input is not destroyed) -> `QueryClient` (`networkMode: "always"`: `navigator.onLine` is not a usable signal) -> `DataProvider repositories={createLocalRepositories(db)}`.

Preferences/planner settings: localStorage keys `planexa.local.prefs`, `planexa.local.planner`, `planexa.local.theme`; the online cookies `mp-preferences` / `mp-planner` are a read-only fallback. The real `PreferencesProvider`/`PlannerSettingsProvider` still write those cookies on change (write-only, harmless).

## Adaptations (nothing silently easier)

1. Real ShellFrame is not reused (sample workspaces/profile fixtures, sign-out menu, live-API schedule island). A minimal local frame: nav to implemented routes, version badge, update banner, reload-required notice, install guidance, offline readiness, storage status, language and theme.
2. `/local/projects/**` and every personal module other than tasks render the explicit "not available offline yet" screen (never fabricated). S7 adaptation: the risk drawer cannot be real without project repositories.
3. Task detail is a drawer only for in-app navigation from the task list; direct entry and refresh render the page form.
4. Title replaces `generateMetadata`; `redirect` row replaces `redirect()`; `LocalNotFound` replaces `notFound()`.
5. Not mounted: `PersonalLayout` extras (PlatformNotice, NavigationTelemetry: API calls in live builds), SheetHost (`?sheet=`), PushOpen, MessagingSheetHost.

## Navigation and unsaved input (binding condition 2)

- In-app links and `router.push/replace/back` never unload the document, so screen state survives (same-URL-tree soft navigation).
- Before anything that can unload it (pagehide, tab hidden, a link or `router.push` to an online page): registered dirty sources are asked to persist; a still-unsaved form makes `beforeunload` warn.
- Covered: tasks list (filters live in the URL), task detail (saves on blur in the screen). Task create: generic input guard (cannot persist; the update flow refuses to reload under it and says so). Real draft persistence for task create needs `useDirtyForm`/`saveDraft` inside `TaskCreateScreen` (outside this agent's ownership).
