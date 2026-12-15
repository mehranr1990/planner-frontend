# Project — Mobile & Desktop UX audit (2026-12-15)

Status: **owner-accepted and published to `origin/main`** (no deployment). Screenshot evidence stays local.

## 1. Baseline and branch

| Item | Value |
|---|---|
| Baseline | Client `d8a83b2` (origin/main), Backend `3c7bdbf` (untouched) |
| Branch | `fix/project-ux` (local only, created from `d8a83b2`) |
| Worktree | `D:\New folder\planner-mobile-ux` (reused). `fix/personal-mobile-ux` and `docs/personal-mobile-ux-evidence/` are kept. The original `D:\New folder\planner` was not touched. |
| Dev server | `http://localhost:3210`, `NEXT_PUBLIC_API_MODE=mock` (set on the command line, no env file changed) |
| Evidence | `docs/project-ux-evidence/` (local, not staged): `before/`, `after/`, `desktop-before/`, `desktop-after/`, `contact-*.png`, `audit-*.json`, `CHECKPOINT.md` |

## 2. Project route inventory

From `src/app/(app)/projects/**`, with mock project `website-redesign`:

- `/projects` (directory, status filter, invitations), `/projects/[id]` (Overview).
- `/projects/[id]/tasks` and `/projects/[id]/tasks/[taskId]` (page), plus the drawer `@drawer/(.)tasks/[taskId]`.
- `/projects/[id]/board`, `/flow`, `/timeline`, `/gantt`, `/calendar`, `/milestones`, `/workload`, `/members`, `/files`, `/analytics`, `/announcements`.
- `/projects/[id]/risks` and `/risks/[riskId]` (page), plus the drawer `(.)risks/[riskId]`.
- `/projects/[id]/channels/[[...rest]]`, including `channels/c-build`.
- `/projects/[id]/settings`, with `?tab=` set to `workflow`, `fields`, `access`, `import` or `lifecycle`.
- `/projects/[id]/[module]` (module placeholder).
- `/teams/[id]/projects`: Team scope, not audited.
- Access states: `/projects/data-migration` (invitation), `/projects/unavailable`.
- Sheets (`?sheet=`): `project-new`, `project-invite`, `assignment-reassign&task=`.

## 3–4. Inspected surfaces and environments

Status key: **BM** = browser inspected, mock. **SR** = source reviewed only. **BL** = blocked. No surface was browser-inspected in live mode or verified on a real device.

| Surface | Status |
|---|---|
| All 26 routes at 390×844 (fa, RTL, light): DOM metrics plus screenshot | BM |
| 320×568 fa · 360×800 en/dark · 412×915 dark · 844×390 landscape · 125 % root text | BM, metrics only |
| Bottom-nav occlusion: every route, scrolled to the end | BM |
| Sheets (new project, invite, reassign) at 320, 375, 390 and 430 px, landscape, 1366 and 1920 | BM |
| Opened by clicking (see list below) | BM |
| Channel conversation in Project, Team, Company and `/messages` at 375/390/1366/1920 | BM |
| Desktop: 26 routes at 1366×768 and 1920×1080 (metrics plus screenshots) | BM |
| Rail fit; load CLS and hover shift on 14 desktop pages | BM |
| Live-only states: real roles, uploads, import execution | SR (mock has no live data); BL for live |
| Real iPhone, Android and installed PWA · WebKit (CDN blocked on this machine) | BL |

Opened by clicking: directory status filter, project status menu, health dialog, New task (inline add), task status menu, more-actions menu, board filters, board → task dialog, member role dialog, task-detail status, calendar "new meeting".

## 5–9. Findings, root causes and corrections

| ID | Cat | Surface | Defect (measured) | Root cause | Correction | Result |
|---|---|---|---|---|---|---|
| PX4 | **A** (mobile) / B (desktop) | Project channel conversation; same geometry in Team and Company channels | Mobile 390×844: composer bottom 828, under the bottom nav, so the message field was invisible. 1366×768: composer at 786, below the fold, on every channel load | `conversation-view.tsx` min-height `100dvh-8rem / lg 7.5rem` fits `/messages` but not a workspace page header plus bottom nav | Offset made a CSS variable with unchanged defaults (`--conv-offset`, `--conv-offset-lg`). The workspace `channels-screen.tsx` wrapper sets 18rem / lg 13.5rem | Composer visible at 726 (390), 586 (375), 730 (1366), 1042 (1920). `/messages` geometry unchanged (verified) |
| PX1 | B | New project sheet (mobile bottom sheet / desktop drawer) | Create below the fold at **every** phone size (430×932: 960 > 932), in landscape and at 1366×768 | Action row was the last item of the scrolling sheet body | Reused the Personal `sheet-actions` utility | Create visible at all sizes |
| PX2 | B | Reassign assignment | Confirm below the fold at ≤ 375 px and in landscape | Same | `sheet-actions` | Visible at all sizes |
| PX2b | B (consistency) | Invite | Send row (fit already) | Same | `sheet-actions` (same behavior for all three Project sheets) | — |
| PX3 | B | Flow (Case Flow) person "+" badges; also Team Work and Company Approvals | 20×20 icon buttons, no focus ring | `size-5` button | 36 px hit area via `::before` (same pattern as `TaskCheck`) and `focus-visible:focus-ring`. The visual is unchanged | Passes 24 px minimum; visual unchanged (`crop-flow-after.png`) |

Deferred (**C**):

- **Rail growth on hard load.** The project rail grows 273 → 712 px and re-centers once capabilities load (CLS ≈ 0.05; Team and Company work the same way).
  - Root cause: `use-nav-state.ts` deliberately hides gated modules until access is known.
  - Changing that would briefly show modules the role may not have, so it was not changed.
- **Overview load shifts.** Sections shift while their queries resolve (CLS 0.19 on Overview, 0.06–0.14 elsewhere, mock). Fixing it needs per-section skeleton sizing; that is broader than a minimal fix.
- **Small inline text links** (16–22 px): breadcrumbs, board and milestone card titles, Members "capacity", Analytics "show table". They pass WCAG 2.5.8 through the spacing exception.
- **Dev-only controls.** The "demo state" switcher and the Next.js dev badge appear in the screenshots only in dev.

Verified OK without change:

- No page-level horizontal overflow and no off-screen controls anywhere (320–430 px, landscape, 125 % text, fa/en, light/dark, 1366/1920).
- No editable control under 16 px on touch (the Personal rule covers Project).
- Nothing hidden under the bottom nav.
- All menus, popovers and dialogs stay inside the viewport.
- The rail fits at 1366/1920 (Personal D1 fix).
- Hover shifts are tooltips only.
- Kanban and Gantt scroll horizontally on purpose; the Gantt shows a dependency list on phones.
- The invite sheet correctly shows "your role cannot invite" for the mock role.

## 10. Before/after evidence (`docs/project-ux-evidence/`)

| Surface | Before | After |
|---|---|---|
| Channel conversation, 390 | `before/projects-website-redesign-channels-c-build-before.png` | `after/…-after.png`, `contact-channels.png` |
| Channel conversation, 1366 | `desktop-before/…channels-c-build-d1366.png` | `desktop-after/…channels-c-build-d1366.png` |
| New project / invite / reassign, 390 | `before/projects-sheet-project-new-before.png`, `before/…-sheet-project-invite-before.png`, `before/…-assignment-reassign-…-before.png` | `after/…-after.png`, `contact-sheets.png` |
| Sheets, 1366 | metrics in `CHECKPOINT.md` | `desktop-after/*sheet*-d1366.png` |
| Flow badges | `before/projects-website-redesign-flow-before.png` | `after/projects-website-redesign-flow-after.png`, `crop-flow-after.png` |
| Triage | `contact-m1/m2.png`, `contact-ov.png`, `contact-d1/d2.png` | — |

All captures are fa, RTL and light, using mock data.

## 11. Shared component changes

- `components/context/case-flow.tsx`: badge hit area, used by Project Flow, Team Work and Company Approvals.
- `features/messages/conversation-view.tsx`: offset variable. The defaults are unchanged, so `/messages` is not affected.
- `features/messages/channels/channels-screen.tsx`: offset for Project, Team and Company channels.
- No new utilities: `sheet-actions`, the touch font rule, `interactive-widget` and the rail fit are reused from Personal.

## 12–13. Mobile and desktop compatibility

- **Mobile:** all re-measured surfaces pass at 320, 375, 390, 430 and in landscape.
- **Desktop:** Project sheets keep their drawer and center layout, with the action row pinned. The channel composer fits at 1366 and 1920. No overflow on any route.
- **Personal surfaces:** not affected. None of the touched files is used by Personal screens. The calendar meeting sheet is unchanged.

## 14–15. Live-only gaps and real-device limits

- All inspection used mock fixtures. Live roles, real member lists, uploads, imports and the access/lifecycle states seen with real permissions were not browser-inspected (SR).
- No real iPhone, Android or installed-PWA verification. WebKit is unavailable on this machine.
- Keyboard-open behavior of the channel composer and the sheets needs real-device confirmation.
- The Personal gaps listed in `personal-mobile-ux-audit.md` remain open.
- Technical limitations are unchanged: SH-B1 capacity, pending SH-B2 production verification, PD-04, BO-5, and the earlier Category C items.

## 16. Changed files (6, +8 / −6)

- `src/features/projects/sheets/new-project-sheet.tsx`
- `src/features/projects/sheets/assignment-reassign-sheet.tsx`
- `src/features/projects/sheets/project-invite-sheet.tsx`
- `src/components/context/case-flow.tsx`
- `src/features/messages/conversation-view.tsx`
- `src/features/messages/channels/channels-screen.tsx`

Docs: this file, and a checkpoint added to `docs/integration/SESSION_HANDOFF.md`.

## 17. Final checks (run once)

- Vitest: `components/context`, `features/messages`, `projects/sheets`, `projects/flow`, `teams/work` → **8 files, 53 tests passed**. `companies/approvals` → **1 file, 3 tests passed**.
- `npm run typecheck`: pass. ESLint on the 6 changed files: pass. `npm run build` (mock): pass.
- No E2E suite was added or run. No test was modified.

## 18. Git status

Committed on `fix/project-ux` and pushed to `origin/main` (the branch itself is not pushed). `docs/project-ux-evidence/` is local only.

## 19. Impact on other workspaces

- Team and Company channels: the composer is now visible on phones and fits on desktop. This is a positive change with the same geometry, and was verified.
- Team Work and Company Approvals: the larger badge hit area, with no visual change.
- `/messages`: unchanged (verified at 375, 390, 1366 and 1920).
- These are not merge conflicts: the Shared session has published, and this branch starts from the latest `main`.
