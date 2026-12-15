# Social — Mobile & Desktop UX audit (2026-12-15)

Status: **owner-accepted and published to `origin/main`** (no deployment). Screenshot evidence stays local.

## 1. Baseline and branch

| Item | Value |
|---|---|
| Company UX published | `92c1e52` on `origin/main`; local and remote SHAs verified |
| Baseline | Client `92c1e52`, Backend `3c7bdbf` (untouched) |
| Branch | `fix/social-ux` (local only), created from `92c1e52` in the reused worktree `D:\New folder\planner-mobile-ux`. Earlier branches and evidence are kept. |
| Dev server | Port 3210, mock mode |
| Evidence | `docs/social-ux-evidence/` (local, not staged) |

## 2. Social route inventory

Routes come from `src/app/(app)/social/**`. Mock data:

| Mock item | Used as |
|---|---|
| Group `mountain` | Member role, full data |
| Group `runners` | Join request |
| Activity `alborz` | Trip with expenses |
| Expenses `x-cabin` / `x-fuel` | Expense detail pages |
| Album `al-tochal` | Album detail page |
| Invitation `inv-1` | Invitation page |

Top-level pages:

- `/social` (home: upcoming, needs-you).
- `/social/connections` (requests, find, circles, block).
- `/social/groups` (mine, plus `?tab=discover`).
- `/social/balances`.
- `/social/lending`.
- `/social/invitations/[id]`.
- `/social/recover/[id]`.

Group pages, under `/social/groups/[id]`:

- overview;
- `members`, `activities`, `calendar`, `challenges`, `chat`;
- `expenses`, `expenses/[eid]`, `expenses/settle`;
- `lending`;
- `album`, `album/[albumId]`;
- `settings`.

Activity pages, under `/social/activities` and `/social/activities/[id]`:

- the activity list and the overview;
- `expenses`, `expenses/[eid]`, `expenses/settle`;
- `goals`;
- `poll`.

Sheets (`?sheet=`): `group-new`, `activity-new`, `connect`, `expense-propose` (needs `&scope=`), `thing-new`, `item-lend`.

## 3–4. Coverage and environments

Codes: **BM** = browser inspected in mock mode. **SR** = source reviewed. **BL** = blocked.

| Surface | Status |
|---|---|
| 30 routes at 390×844 (fa, light), with DOM metrics and screenshots | BM |
| Sweeps at 320×568 fa, 360×800 en/dark, 430×932 dark, 844×390 landscape, and 125 % text | BM |
| Bottom-nav occlusion and a squeezed-column detector (`flex-1` text under 70 px) at 390 and 320 | BM |
| 6 sheets at 320, 375, 390, 430, landscape and 1366 | BM |
| 13 overlays opened by click, with the primary action checked at 320, 390, landscape and 1366 | BM |
| Desktop: 30 routes at 1366×768 and 1920×1080, rail, CLS and hover on 10 pages | BM |
| **Live** | **BL.** No local Backend (re-investigation skipped per owner). Every Social surface renders in mock. |
| Real devices, WebKit | BL |

The 13 overlays: block (inline), group invite, member status, challenge progress, new challenge, propose expense edit, record settlement (inline), lending issue, new album, add to plan, cancel activity, lending share, and balance "not received".

## 5–9. Findings and corrections

| ID | Cat | Surface | Defect (measured) | Root cause | Correction | Result |
|---|---|---|---|---|---|---|
| SX1 | **B** | Group and activity expense lists, settle (suggested and recorded transfers), connection requests, group join requests, loan rows, thing rows | Titles truncated to "Ca.." and names broken one word per line at 390. Thing rows collapsed to a **0 px** text column at 320, and loan rows to 38 px | `flex-wrap` rows whose text column is `flex-1` with a 0 basis (shrinks instead of wrapping). Loan rows did not wrap at all | `basis-40` on 7 text columns; `flex-wrap` on the two loan-row containers | Detector clean at 390. At 320 only name truncation remains (C). Desktop unchanged |
| SX2 | **B** | New group, New activity, Add thing, Lend, Connect sheets | **New group** create at y = 1 420 and **New activity** at y = 1 708 at 390. Hidden at every size, including 1366×768 desktop. The other sheets were hidden at 320 and in landscape | Action row inside the scrolling body. Two-column grids were `sm:` only, so the phone sheet never reached them | Reused `sheet-actions` in the shared `Actions` component and the Connect row. Short-field grids and the connection picker use 2 columns at every width | Action always visible. Scroll at 390: group 600 → 249 px, activity 888 → 554 px (content 1 598 → 1 271 px) |
| SX3 | **B** | 13 Social `DialogFooter` dialogs, plus the expense form in 3 sheets (propose, revise, edit-and-approve) | Actions hidden at 320 and in landscape (member status, new challenge, add to plan, lending issue). **Propose expense** submit at y = 1 640 at 390 | `DialogFooter` and the form action row sit inside the scrolling body | `className="sheet-actions"` on all 13 call sites (each verified as the last child of its form in `DialogContent`). The expense form action row is pinned, and its amount/payer and date/activity fields use 2 columns | All actions visible at 320, 390, landscape and 1366. Propose scroll at 390: 826 → 647 px |

Reused and verified: touch input font, rail fit (726 / 617 at 1366), case-flow badges and stable hover. Hover "shifts" were tooltips only. Load CLS is at most 0.09 (lower than other workspaces).

Deferred (**C**) and notes:

- **Name truncation at 320.** Balance lines ("Nazanin A. ← you"), expense split names and the chat header truncate, but stay readable.
- **Split list length.** The propose and edit expense list shows one row per member (13 in mock). It is core financial content, so it was kept.
- **Share popover** (lending) in landscape: the small popover is partially cut at 844×390.
- **Expenses page title.** The group and activity expense pages keep their scope pills above the list (existing design).
- **False positive.** The 20 × 20 inputs in group settings are Radix hidden bubble inputs, not touch targets.
- **`DialogFooter`.** The component was not changed. All 13 Social call sites were pinned individually after review. The global candidate remains for the Global UI/UX review.

Verified OK: no page overflow anywhere, nothing hidden under the nav, every overlay inside the viewport, large amounts fit (`۱۲,۰۰۰,۰۰۰ تومان`), RSVP/poll/settle actions are inline and reachable.

## 10. Before/after evidence (`docs/social-ux-evidence/`)

| Surface | Before | After |
|---|---|---|
| Expenses list (390) | `before/social-groups-mountain-expenses-before.png` | `after/social-groups-mountain-expenses-after.png` |
| Settle (390) | `before/social-groups-mountain-expenses-settle-before.png` | `after/…settle-after.png` |
| Connections (390) | `before/social-connections-before.png` | `after/social-connections-after.png` |
| Lending (320) | `before/social-lending-320-before.png` | `after/social-lending-320-after.png` |
| New group / activity / thing / connect / lend sheets (390) | `before/*sheet*-sheet-before.png`, `activity-new-full.png` | `after/*sheet*-sheet-after.png`, `activity-new-full-after.png` |
| Propose expense (390) | `before/*expense-propose*-propose-before.png` | `after/*expense-propose*-propose-after.png`, `propose-full.png` |
| Dialogs | `before/so-*-ov.png` | measurements in `CHECKPOINT.md` |
| Triage | `contact-m1/m2.png`, `contact-rows.png`, `contact-d1/d2.png` | `contact-fix.png` |

All evidence is fa/RTL, light theme, mock data.

## 11. Shared component changes

None. `DialogFooter`, `Dialog` and `Sheet` are untouched. The existing `sheet-actions` utility was reused at Social call sites only.

## 12–13. Compatibility

**Mobile:** clean at 320–430 px, in landscape, with 125 % text, and in en/dark.

**Desktop:** no overflow at 1366 or 1920. Dialogs keep their size with the action row pinned. Rows are unchanged at desktop widths, because the basis only takes effect when space is short.

## 14–15. Gaps

- **No live browser inspection.** These were not seen with real data: real privacy and discoverability states, blocked users, live RSVP capacity and waitlists, receipt uploads, settlement confirmation between two accounts, album uploads, Personal-Finance recording.
- **No real-device or WebKit verification.**
- **Unchanged from earlier work:** the gaps in other workspaces, SO-01 to SO-05 behavior, and SH-B1, SH-B2, PD-04 and BO-5.

## 16. Changed files (14, all in `src/features/social/`)

- `activity/activity-screen.tsx`
- `album/album-screen.tsx`
- `challenges/challenges-screen.tsx`
- `connections/connections-screen.tsx`
- `expenses/expense-detail-screen.tsx`
- `expenses/expense-form.tsx`
- `expenses/expenses-screen.tsx`
- `expenses/settle-screen.tsx`
- `groups/groups-screen.tsx`
- `lending/lending-parts.tsx`
- `lending/lending-screen.tsx`
- `members/invite-dialog.tsx`
- `members/members-screen.tsx`
- `sheets/social-sheets.tsx`

Docs: this file and `SESSION_HANDOFF.md`.

## 17. Final checks (run once)

- Vitest `src/features/social`: **1 file, 13 tests passed**. This is the only Social test file.
- `npm run typecheck`: pass.
- ESLint on the 14 changed files: pass.
- `npm run build` (mock): exit 0.

## 18. Git status

Committed on `fix/social-ux` and pushed to `origin/main` (the branch itself is not pushed). `docs/social-ux-evidence/` is local only.

## 19. Impact on other workspaces

None. All changed files are Social only.
