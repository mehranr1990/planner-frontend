# Team — Mobile & Desktop UX audit (2026-12-15)

Status: **owner-accepted and published to `origin/main`** (no deployment). Screenshot evidence stays local.

## 1. Baseline and branch

| Item | Value |
|---|---|
| Project UX published | `b20cba7` on `origin/main` (local and remote SHA verified) |
| Baseline | Client `b20cba7`, Backend `3c7bdbf` (untouched) |
| Branch | `fix/team-ux`, local only, created from `b20cba7` |
| Worktree | `D:\New folder\planner-mobile-ux` (reused). The `fix/personal-mobile-ux` and `fix/project-ux` branches and their evidence folders are kept. |
| Dev server | `:3210` with `NEXT_PUBLIC_API_MODE=mock` set on the command line. |
| Evidence | `docs/team-ux-evidence/` (local only, not staged). |

## 2. Team route inventory

Routes come from `src/app/(app)/teams/**`. Mock teams: `design` (role: member), `mobile` (role: lead, sprints on), `research` (invited), `secret` / `old-studio` (unavailable or archived).

- **Directory and overview:** `/teams`, `/teams/[id]`.
- **Work:** `/teams/[id]/work` with `?view=board` and `?view=flow`; `/work/[taskId]` as a page, plus the `@drawer/(.)work/[taskId]` drawer.
- **Planning:**
  - `/planning`, `?tab=review` (weekly planning);
  - `?tab=backlog|sprint|reviews` (sprints, team `mobile`).
- **Calendar:** `/calendar`, `?view=week|month` (agenda by default on phones). Events, meetings and time off live here.
- **Other modules:** `/goals`, `/people`, `/projects`, `/analytics`, `/recognition`, `/check-ins`, `/files`, `/announcements`.
- **Channels:** `/channels/[[...rest]]`.
- **Settings:** `/settings` with `?tab=planning|access|lifecycle`.
- **Placeholder:** `/[module]`.
- **Sheets** (`?sheet=`): `team-new`, `team-invite`, `team-status`.

## 3–4. Inspected surfaces and environments

Status key: **BM** = browser inspected, mock. **SR** = source reviewed. **BL** = blocked.

| Surface | Status |
|---|---|
| 32 routes plus 4 `mobile` settings tabs at 390×844 (fa, light): DOM metrics and screenshots | BM |
| Metric sweeps: 320×568 fa · 360×800 en/dark · 430×932 dark · 844×390 landscape · 125 % text | BM |
| Bottom-nav occlusion on every route | BM |
| Sheets at 320/375/390/430, landscape and 1366 | BM |
| 14 overlays opened by clicking, listed below | BM |
| Desktop: 32 routes at 1366×768 and 1920×1080; rail fit; CLS and hover on 9 pages | BM |
| Live roles and data, uploads, live sprint and time-off decisions | SR, BL live |
| Real devices, WebKit | BL |

Overlays opened:
- status sheet;
- work status and group menus;
- task open;
- planning "plan for…" menu;
- team event dialog (with the time-off tab);
- new meeting;
- cancel time-off confirmation;
- sprint end;
- people tasks menu;
- recognition teammate and link menus.

## 5–9. Findings and corrections

| ID | Cat | Surface | Defect (measured) | Root cause | Correction | Result |
|---|---|---|---|---|---|---|
| TX1 | **B** | New team, Team status ("your status"), Invite sheets | Primary action below the fold. Status: 732 on a 667 screen, 758 on 568. New team: 685 on 568. Invite: 453 in 390-high landscape. Landscape affected for all three. | Action row was the last item of the scrolling sheet body | Reused `sheet-actions` (no new code) | Action visible at 320, 375, 390, 430, landscape and 1366 |

Reused fixes, verified on Team (no new changes):

- **Touch input font:** no editable control under 16 px.
- **Rail fit:** the last rail item is at 741 on 1366×768.
- **Channel composer offset:** composer at 726 on 390 and 730 on 1366.
- **Meeting sheet:** two-column time row with a pinned submit.
- **Case Flow badges:** 36 px hit area in Work → Flow.

Deferred (**C**) and notes:

- **Settings for a role without access** (`design`, member): about 7 s of skeleton, then a generic error. React Query retries a forbidden response. The item is not in the role's nav, so the state is reachable only by direct URL. Changing it would touch query and permission handling, not layout.
- **Load CLS of 0.07–0.14 on Team pages.** Causes:
  - the rail grows once Team capabilities load (the same deliberate gating as Project);
  - sections stream in.
- **Files:** a text block narrows by 7 px after load, when an inner list gains its scrollbar.
- **Mock only:** analytics logs a duplicate React key (`2026-10-10`) because the mock report history overlaps the current week (`mock-team-reports.ts`). Live data is not affected.
- **Inline text links** (breadcrumbs, task titles, 16–22 px) pass WCAG 2.5.8 through the spacing exception.
- **Intentional horizontal scroll:** the weekly planning member columns, the board, the file filter chips and the week calendar on phones.

Verified OK without change: no page overflow, no clipped controls, nothing under the bottom nav, every overlay inside the viewport, the team event dialog fits at 375, hover shifts are tooltips only.

## 10. Before/after evidence (`docs/team-ux-evidence/`)

| Surface | Before (375×667) | After (375×667) |
|---|---|---|
| New team | `before/teams-sheet-team-new-before.png` | `after/teams-sheet-team-new-after.png` |
| Team status | `before/teams-design-sheet-team-status-before.png` | `after/teams-design-sheet-team-status-after.png` |
| Invite | `before/teams-design-sheet-team-invite-before.png` | `after/teams-design-sheet-team-invite-after.png` |

Triage material: `contact-m1/m2.png`, `contact-ov.png`, `contact-d1/d2.png`, `audit-*.json`. All screenshots are fa, RTL, light, using mock data.

## 11. Shared component changes

None. TX1 reuses the existing `sheet-actions` utility.

## 12–13. Compatibility

**Mobile:** all routes and sheets are clean at the widths, locales, themes and text size listed above.

**Desktop:** no overflow at 1366 or 1920. The sheets keep their drawer layout with the action row pinned. The rail fits.

## 14–15. Gaps

- Mock data only. Not seen live: real role matrices, uploads, live sprint start/end, time-off approval decisions, check-in and recognition writes.
- No real-device verification (iPhone Safari or PWA, Android). WebKit is unavailable on this machine.
- The Personal and Project gaps, and the technical limitations (SH-B1, SH-B2, PD-04, BO-5), are unchanged.

## 16. Changed files (3, +3 / −3)

- `src/features/teams/sheets/new-team-sheet.tsx`
- `src/features/teams/sheets/team-status-sheet.tsx`
- `src/features/teams/sheets/team-invite-sheet.tsx`

Docs: this file and a new entry in `docs/integration/SESSION_HANDOFF.md`.

## 17. Final checks (run once)

- Vitest on `teams/sheets` and `teams/overview`: **2 files, 11 tests passed**.
- `npm run typecheck`: pass.
- ESLint on the changed files: pass.
- `npm run build` (mock): exit 0.

## 18. Git status

Committed on `fix/team-ux` and pushed to `origin/main` (the branch itself is not pushed). `docs/team-ux-evidence/` is local only.

## 19. Impact on other workspaces

None. The changed files are Team-only.
