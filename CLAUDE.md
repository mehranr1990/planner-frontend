# Mehran Planner (Planexa Client) — design and integration guide for Claude Code

Read first: `AGENTS.md` (repository rules), `README.md` (setup and commands) and `../planner-backend/PLANEXA_MASTER_STATE.md` (single authoritative project state). This file holds the durable design, locale and integration rules only.

A personal + work planner with workspaces **Personal, Projects, Teams, Companies, Social** and Shared messaging/meetings.
Soft, premium, "floating islands" UI: sculpted (notched) cards, merged folder tabs, capsule controls, a floating side rail.
Must support **Persian (RTL, default language)**, **Jalali calendar**, **Toman/Rial**, and **light + dark themes**.

All workspaces are built and integrated; the Client is in technical feature freeze (see the master state).

The `design/` folder is the visual source of truth. Rebuild it as clean, componentised code —
do **not** copy the inline styles from the boards.

---

## 1. How to use the design files

```
design/
  CLAUDE.md            ← this file (copy it to the repo root)
  PERSONAL.md          ← FINAL Personal spec: every screen's states, rules, motion, routes, handoff index
  tokens.css           ← colours / radii / shadows, light + dark
  screenshots/         ← one image per board (+ <Board>__<Tab>.jpg for important tabs) — look at these first
  boards/*.dc.html     ← interactive boards (serve the folder; support.js renders them)
```

- Open a board: `npx serve design/boards` → `http://localhost:3000/<Name>.dc.html`. Folder tabs on the boards are clickable.
- **PERSONAL.md is the written spec**; screenshots show the look; the `.dc.html` gives exact copy, data and states.
- After building any screen, take a Playwright screenshot and compare with the matching image.

### Board index (Personal — FINAL)

| Board | Defines |
|---|---|
| `P00CardsTabs` | **Card geometry** (Signature / Product / Utility) + **tab families** (segmented, pills, filled pills, folder tabs, ring-card bottom tabs) |
| `P00PersonalIA` | Flow loop, information architecture, navigation, hidden modules, **routes** |
| `P99Handoff` | Handoff index, superseded boards, reusable components, UX audit, open decisions |
| `P01` Overview · `P02` My Day · `P03TasksList` / `P03TasksBoard` · `P04` Calendar · `P05` Task create · `P06` Task detail | Core screens |
| `P07` Inbox · `P08` Brain Dump · `P09Focus` / `P09FocusBreak` · `P10` Daily shutdown | Capture, execute, reflect |
| `P11` Goals · `P12` Habits · `P13` Finance · `P14` Journal · `P15` Insights · `P16` Weekly review · `P17` Settings · `P18` Supporting flows | Modules, settings, sheets |
| `*Dark` | Dark version of every board above |
| `PM01` core · `PM02` flows · `PM03` modules · `PM04` **Persian RTL** (+ `Dark`) | Mobile 390px |
| `DataVizPersonal` · `DataVizRefine` · `DataVizAdd` · `HabitStreakRibbon` (+Dark/Mobile) | Approved data-visualization language (frozen) |

Foundations still valid: `Main` (older palette — tokens.css wins), `Cards`, `Utility`, `CommandBar` (direction A), `Shell`, `FaRules`, `DarkTokens`, `CaseFlow`.
**Superseded for Personal:** `S1`–`S3`, `S7`–`S14`, `Mobile*`, `MobileFa*` (kept only for history). `S4`–`S6` belong to later phases.

---

## 2. Non-negotiable design rules

1. **No black surfaces.** Black/ink only for text and line icons. Primary = scope `deep` colour (Personal `#0E6B57`).
2. **Scope colours**: Personal green, Projects blue, Teams indigo, Companies purple (`soft` / `deep` / `dot`).
3. **Volt = live / now only** (Now card, running timer, now-dot, Start focus). Never "success". One volt area per viewport.
4. **Card geometry** (P00CardsTabs):
   - **Signature card** — sculpted top-right corner; holds **one** real primary circular action, or two in a double notch; **a notch is never empty** (owner decision overruling the older board text; never invent an action to fill it). Max 3 per desktop viewport (1–2 mobile).
   - **Product card** — 24–28px radius, no notch, optional scope tint.
   - **Utility card** — filters, form groups, settings groups, KPI tiles, empty-state boxes; simple, quiet.
   - **Related families** (KPI tiles, rows, board cards, people) share one clean geometry — **never notch each item**.
   - Never notch: task rows, list/table rows, board cards, inputs, filter panels, settings, sheets, toasts.
5. **Tab families** — pick by meaning, never by taste:
   - view mode → **Segmented** (Day/Week/Month, List/Board, Shamsi/Gregorian)
   - small local filter → **compact pills** · mode needing emphasis → **filled pills** (Focus/Break)
   - sections of ONE object → **FolderTabsCard** (merged tab) · 2–3 views of a compact object → **bottom tabs** (RingCard)
   - global destinations → navigation, never tabs · wizards → stepper
6. **Progress**: number + linear bar by default. Rings only for Today progress (Overview) and the Habit RingCard. No gauges.
7. **Dark**: canvas graphite `#121412`, surfaces step lighter, deep cards `#173A31`, dark volt `#B4F58C`, text on volt/accents = `--on-accent`.
8. **Accessibility**: real buttons/links, ARIA states, visible focus ring, never colour alone, reduced motion respected.
9. **No AI features in this phase** (the old floating Assistant is removed from all Personal screens).

## 3. Locale rules (Persian / Iran)

- Persian is the **default** language; English in Settings. `dir="rtl"` for Persian. Logical CSS only.
- **Mirror**: layout, rail (right side), notch (top-**left**), folder-tab fillets, progress fill, timelines, board column order, swipe directions, arrows. **Don't mirror**: play, clock, check, search, plus, ⌘K, the Focus Clock (clockwise hours), clock digits (LTR island).
- Charts follow the DataViz RTL rules (A = mirror time/flow direction, B = keep geometry). **Never CSS-flip a chart.**
- **Calendar**: Jalali default; week starts **Saturday**; work week Sat–Wed (+Thu half); **Friday** weekend in red; "next working day" after Thursday = Saturday.
- **Digits**: setting ۱۲۳ / 123 (independent of language). `Intl.NumberFormat('fa-IR')`.
- **Money**: Toman default, Rial (×10) switch.
- **Fonts**: Urbanist (Latin), **Vazirmatn** (Persian; placeholder for IRANSans). Persian headings 700, line-height +0.15.
- Mixed text: `dir="auto"` per user line, `<bdi>` for Latin names.
- Mood = 5 levels, energy = 3 levels, **no emoji**.

## 4. Geometry implementation

### Sculpted card — clip-path, not overlays
The boards fake the cut-out with canvas-coloured overlays. In code build `<SignatureCard action? side="end">` with a `clip-path: path()` from a ResizeObserver:

```ts
function notchPath(W: number, H: number, C = 32, nw = 64, nh = 64, f = 28) {
  return `M ${C} 0 L ${W - nw - f} 0 A ${f} ${f} 0 0 1 ${W - nw} ${f}
    L ${W - nw} ${nh - f} A ${f} ${f} 0 0 0 ${W - nw + f} ${nh}
    L ${W - f} ${nh} A ${f} ${f} 0 0 1 ${W} ${nh + f}
    L ${W} ${H - C} A ${C} ${C} 0 0 1 ${W - C} ${H}
    L ${C} ${H} A ${C} ${C} 0 0 1 0 ${H - C} L 0 ${C} A ${C} ${C} 0 0 1 ${C} 0 Z`;
}
// RTL: mirror every x as (W - x) and flip each arc's sweep flag.
```
Sizes: desktop `64×64 / f28` with a 54px button · mobile `56×56 / f24` with a 46px button · Focus `72×72 / f30` with 56px.

### FolderTabsCard (merged tabs)
Active tab: 56px tall, 24px top radius, same surface as the panel, two **20px concave fillets** (left one hidden on the first tab, where the panel's top-left corner becomes square). Inactive tabs: 44px outlined capsules. No gap between active tab and panel. Variants: `top` · `bottom-even` (RingCard). Optional muted count after label. Keyboard ←/→ Home/End, `role=tablist/tab/tabpanel`. On mobile, folder tabs become compact pills above the panel.

## 5. Shell & navigation (Personal)

- **Top bar** islands: logo · context switcher · **schedule island** (volt now-dot) · Search ⌘K · Quick add · bell · avatar.
- **Rail** (floating, icon-only, sticky): Overview, My Day, Tasks, Calendar, Goals, Habits │ Finance, Journal, Insights │ Inbox (badge), Brain Dump · Settings at the bottom.
- Contextual flows (no nav item): Focus (full-screen, shell retreats), Daily shutdown, Weekly review, Task create (page), Task detail (drawer).
- Sheets/drawers/popovers for: quick add, add expense, habit, goal, mood check-in, reschedule, quick note, voice capture (P18 container rule).
- **Mobile**: Today (Overview ⇄ Plan) · Tasks · centre + (long-press = voice) · Calendar · More (sheet with the rest).
- Hidden modules (Settings): Goals, Habits, Finance, Journal, Insights, Brain Dump can be hidden → removed from rail, More, Overview cards, Quick-add types, search. Core (Overview, My Day, Tasks, Calendar, Inbox, Settings) can't.
- Routes: see `P00PersonalIA` → Routes tab (also in PERSONAL.md).

## 6. Stack & architecture decisions

- **Frontend**: Next.js (App Router) + TypeScript + Tailwind, `tokens.css` as CSS variables. (Adapt if the repo already uses something else.)
- **PWA, offline-first ready**: installable PWA; design the data layer (repository + local store, e.g. IndexedDB) so offline sync can be added — **do not implement sync now**.
- **Backend**: NestJS, built by another developer. Put all data access behind a typed API client with **mock fixtures** (from the boards) so the real API can be swapped in.
- **Auth**: Google + email/password + magic link (UI only until the API exists).
- **i18n**: Persian default, English switchable; Jalali utilities (`date-fns-jalali` or dayjs + jalali).

### Definition of done for every screen
- Matches its screenshot(s) incl. the tab screenshots; all states from its spec tabs in PERSONAL.md exist (empty, loading, error, selected…).
- Light + dark, LTR + RTL, Persian + English digits, 390 / 1024 / 1440 widths, no overflow.
- Interactions and motion as specified (reduced-motion fallback); keyboard accessible; no console errors.

# Frontend/backend integration

Scope: the Client is integrated with the implemented Backend for all workspaces (Personal, Project, Team, Company, Social, Shared) and is in technical feature freeze. Current status, contract baseline, open issues and next authorized work: `../planner-backend/PLANEXA_MASTER_STATE.md` (the single authoritative project state). Preserve approved UI/UX, locale/RTL/Jalali behavior, and existing frontend architecture. Do not invent endpoints or change backend code/contracts.

## Authoritative sources (local files, not pasted into chat)
- `../planner-backend/PLANEXA_MASTER_STATE.md`: read first. Then `docs/integration/API_COVERAGE_MATRIX.md` and `DECISIONS_AND_BLOCKERS.md` only for the rows/decisions of the next task.
- `frontend-handoff/openapi.json` (tracked): the vendored C01–C12 contract (1,589 operations), the source of `src/api/generated/openapi.d.ts` (`npm run api:types`, drift check `npm run api:types:check`).
- Backend API handoff documents (`API_MODULE_REFERENCE`, `FRONTEND_INTEGRATION_GUIDE`, `FRONTEND_WORKFLOWS`, `FRONTEND_TYPES_AND_STATE`, `FRONTEND_SECURITY_AND_FILES`, `FRONTEND_INTEGRATION_CHECKLIST`, per-workspace gap closures): `../planner-backend/docs/frontend-handoff/`.
- `docs/Backend-Handoff/Mehran-Backend-Fable-P6-01.zip` (local, git-ignored, never commit): historical P6-01 package only.
If files live elsewhere, locate them once; do not duplicate or print their full contents. If missing, report precisely which files are missing.

## Low-token working rules
1. Inspect the relevant existing frontend feature and only the relevant document sections/OpenAPI operations before editing. Never read/dump an entire OpenAPI JSON (4.86 MB / 11.4 MB) into model context. Use local code tools for schema/type generation and targeted programmatic lookup.
2. Work ONE small module at a time. Avoid broad repository scans, dependency upgrades, UI redesigns, and verbose command output.
3. After every batch, update the relevant section of `../planner-backend/PLANEXA_MASTER_STATE.md` (status, open issues, verification) and the affected `docs/integration/*` rows. Do not create new standalone handoff or progress files.
4. Generate API types from the unchanged local handoff OpenAPI using an approved/pinned OpenAPI 3.1-capable tool in the FRONTEND only. Keep generated code in files; do not print it to chat. Do not handwrite guessed DTOs/routes.
5. Use browser cookie sessions with `credentials: 'include'`, correctly configured API origin/CORS. Do not store auth tokens or expose secrets. Respect exact response status/media types, ETag/If-Match, Idempotency-Key, 401/403/409, and isolated private caches.
6. Preserve server semantics: Gregorian transport/Jalali display, IANA timezones, exact decimal-string money, feature-specific weekday rules, streamed files, restricted offline sync subset. No new backend endpoint assumptions.
7. For each module, implement + add/update relevant tests; run focused tests, typecheck/lint on touched scope (or project-wide if that's the only existing command), and build at integration checkpoints. Fix failures before marking complete.
8. Final response for each module <= 12 concise lines: changed files, verified behavior, test summary, blockers, next module. No repeated documentation summaries.

Design source: design/<context>/ (README → SCREENS → DECISIONS → only the needed SPEC section).
   Never open boards/*.dc.html; use screenshots of the current screen only. No commit or push without owner approval.