# Company — Mobile & Desktop UX audit (2026-12-15)

Status: **owner-accepted and published to `origin/main`** (no deployment). Screenshot evidence stays local. The sticky `DialogFooter` opportunity is carried to the Global UI/UX review.

## 1. Baseline and branch

| Item | Value |
|---|---|
| Team UX published | `14af2c1` on `origin/main`; local and remote SHAs verified |
| Baseline | Client `14af2c1`, Backend `3c7bdbf` (untouched) |
| Branch | `fix/company-ux` (local only) from `14af2c1`, in the reused worktree `D:\New folder\planner-mobile-ux`. Earlier branches and evidence are kept. |
| Dev server | `:3210` in mock mode (set on the command line) |
| Evidence | `docs/company-ux-evidence/` (local, not staged) |

## 2. Company route inventory

Source: `src/app/(app)/companies/**`. Mock companies:

| Company | State |
|---|---|
| `euroly` | Full data; the mock role can manage it |
| `nova-labs` | Invitation |
| `araxitis` | Second company |
| `nope` | Not found |

Routes:

- `/companies` and `/companies/[id]` (overview, with the department scope picker).
- `/departments` (tree and chart).
- `/people`, plus `/people/[personId]/file` (restricted employee file).
- `/work`: projects and teams, attach and association requests.
- `/goals`.
- `/resources`, with `?tab=rooms|capacity`.
- `/knowledge` and `/knowledge/[pageId]` (editor, version restore).
- `/expenses` and `/expenses/reimbursements`.
- `/approvals` and `/approvals/[approvalId]` (approve, reject, request changes).
- `/budgets`.
- `/reports`, with `?tab=exports|audit`.
- `/channels/[[...rest]]` and `/announcements`.
- `/settings`, with `?tab=policies|chains|roles|lifecycle`.
- `/[module]`.
- Sheets via `?sheet=`: `company-new`, `company-invite`, `department-new`, `expense-new`.

## 3–4. Coverage and environments

Codes: **BM** = browser-inspected, mock. **SR** = source review only. **BL** = blocked.

| Surface | Status |
|---|---|
| 32 routes at 390×844, fa, light (DOM metrics and screenshots) | BM |
| Sweeps at 320×568 fa, 360×800 en/dark, 430×932 dark, 844×390 landscape, 125 % text | BM |
| Bottom-nav occlusion on all routes | BM |
| 4 sheets at 320, 375, 390 and 430 px, landscape and 1366 | BM |
| 14 overlays opened by click (list below) | BM |
| Desktop: 32 routes at 1366×768 and 1920×1080, rail, CLS and hover on 10 pages | BM |
| **Live** | **BL.** No local Backend was running. `:3000` is the other session's Next.js, not the API. The Docker daemon is off. |
| Real devices, WebKit | BL |

Overlays opened by click: department scope, department edit, transfer, change role, add to department, add resource, request resource, room booking, budget change request, approval actions (inline), knowledge editor (inline), employee-file access request (inline).

**Live attempt.** A local Postgres 18 is available. Running the Backend would still need four things:

- a Backend build;
- a new isolated database with migrations;
- synthetic Company fixtures (departments, approvals, budgets);
- a port other than 3000.

**Every Company surface renders fully in mock**, with no "unavailable / live-only" state. The visual layer was therefore fully covered in mock. Live remains a data-realism gap only.

## 5–9. Findings and corrections

| ID | Cat | Surface | Defect (measured) | Root cause | Correction | Result |
|---|---|---|---|---|---|---|
| CX1 | **B** | Reimbursements list (mobile) | The title column shrank to ~45 px: title truncated to "R..", the recipient name wrapped one word per line | Row is `flex-wrap`, but the text column was `flex-1` with basis 0, so it shrank instead of wrapping the amount and status | `basis-48` on the text column | Full title and name on line 1, amount and status on line 2; page 144 px shorter. Desktop unchanged |
| CX2 | **B** | New expense (company), New company, Invite | Primary action below the fold. New expense was at y ≈ 1 056 on **every** phone (even 430×932); Invite at ≤ 390; New company at ≤ 375; all three in landscape | Action row inside the scrolling sheet body | Reused `sheet-actions` in the shared company sheet `Actions` and in `expense-sheet.tsx`. Expense amount / date / category / department pair up in 2 columns at every width (was `sm:` only, which the phone sheet never reaches) | Action visible at every size. New-expense scroll at 390 went from 242 to 63 px |
| CX3 | **B** | Request resource, Add resource, Book room, Budget change request (dialogs) | Action hidden inside the dialog's scroll at 320/375 and in landscape (request resource: 729 vs a 651 dialog bottom) | `DialogFooter` sits inside the scrolling dialog body | `className="sheet-actions"` on the 5 Company `DialogFooter` call sites. The dialog body padding equals the sheet body, so the utility applies unchanged | Action visible at 320, 375, 390, landscape and 1366 |
| CX4 | **B** | Department tree (desktop) | Hovering a row narrowed the department name by 34 px (135 → 101). The Move control is hover-only | `hidden` → `group-hover:inline-flex` | Space reserved (`invisible inline-flex` → `visible` on hover or focus). Always visible on coarse pointers where the tree offers Move | 0 hover shifts (was 11). Phones don't render Move in the tree (unchanged) |

Reused and verified with no change:

- touch input font (iOS zoom);
- rail fit (last item at 744 on 1366×768);
- channel composer (726 / 730);
- case-flow badges on Approvals.

Deferred (**C**):

- **Expenses table on phones.** It scrolls horizontally on purpose (608 px inside 334), and the amount column starts off-screen. A card layout for phones would be a redesign.
- **`DialogFooter` component.** Making it sticky would fix all 35 consumers at once. Not done: not every call site puts it last in a Dialog body, so a global change is unsafe without a per-site review.
- **Load CLS of 0.05–0.13.** The rail grows once capabilities load (same deliberate gating as Project and Team), and sections stream in.
- **Small inline text links** (breadcrumbs, "view" links): they pass under the spacing exception.

Verified OK: no page overflow, no clipped controls, nothing under the nav, every overlay inside the viewport, large amounts (`10,000,000,000`) fit, approval and knowledge actions are inline and reachable.

## 10. Before / after evidence (`docs/company-ux-evidence/`)

| Surface | Before | After |
|---|---|---|
| Reimbursements (390) | `before/companies-euroly-expenses-reimbursements-before.png` | `after/companies-euroly-expenses-reimbursements-after.png` |
| New expense (390) | `before/companies-euroly-expenses-sheet-expense-new-sheet-before.png`, `expense-sheet-full.png` | `after/companies-euroly-expenses-sheet-expense-new-sheet-after.png` |
| New company / invite / department (390) | `before/*sheet*-sheet-before.png` | `after/*sheet*-sheet-after.png` |
| Resource request / add, room booking, budget change (375) | `before/co-*-375-before.png` | `after/co-*-375-after.png`, `contact-dialogs.png` |
| Department tree | `desktop-before/companies-euroly-departments-d1366.png` | `desktop-after/companies-euroly-departments-d1366.png`, `crop-dept-after.png` |
| Triage | `contact-m1/m2.png`, `contact-tables.png`, `contact-d1/d2.png` | — |

All captures are fa/RTL, light theme, mock data.

## 11. Shared component changes

None. `DialogFooter`, `Dialog` and `Sheet` are untouched. The existing `sheet-actions` utility is reused at Company call sites only.

## 12–13. Compatibility

**Mobile:** all routes, sheets and dialogs are clean at 320–430 px, in landscape, with 125 % text, and in en/dark.

**Desktop:** no overflow at 1366 or 1920. Dialogs keep their size with the action row pinned. The department tree shows no hover movement.

## 14–15. Gaps

- **No live browser inspection.** These were not seen with real data: department isolation with real roles, real approval chains, receipt uploads, payment runs, employee-file grants.
- **No real-device or WebKit verification.**
- Earlier workspace gaps and technical limitations are unchanged (SH-B1, SH-B2, PD-04, BO-5).

## 16. Changed files (6)

- `features/companies/reimbursements/reimbursements-screen.tsx`
- `features/companies/sheets/company-sheets.tsx`
- `features/companies/expenses/expense-sheet.tsx`
- `features/companies/resources/resources-screen.tsx`
- `features/companies/budgets/budgets-screen.tsx`
- `features/companies/departments/departments-screen.tsx`

Docs: this file and `SESSION_HANDOFF.md`.

## 17. Final checks (run once)

- Vitest (companies: reimbursements, sheets, expenses, resources, budgets, departments): **6 files, 28 tests passed**.
- `npm run typecheck`: pass.
- ESLint on the changed files: pass.
- `npm run build` (mock): exit 0.

## 18. Git status

Committed on `fix/company-ux` and pushed to `origin/main` (the branch itself is not pushed). `docs/company-ux-evidence/` is local only.

## 19. Impact on other workspaces

None: all changed files are Company-only.
