# Global UI/UX — final audit (2026-12-15)

**Status:** owner-accepted and published to `origin/main` (no deployment). **The Client UX phase is closed** within the verification boundaries in §9 (live-only, including the 9 Personal-services dialogs) and §10 (real devices, all pending). Screenshot evidence stays local.

**Inputs:** the Global UI/UX handoff (removed in the 2026-12-15 cleanup; retrieve with `git show 94d97c8:docs/global-ux-handoff.md`) and the six workspace audits (`docs/*-ux-audit.md`).

## 1–2. Baseline and branch

| Item | Value |
|---|---|
| Shared UX published | `db279ff` on `origin/main` (local and remote SHAs verified) |
| Baseline | Client `db279ff`; Backend `3c7bdbf` (untouched) |
| Branch | `fix/global-ux-polish` (local only), in the reused worktree `D:\New folder\planner-mobile-ux` |
| Dev server | port 3210, mock mode |
| Evidence | `docs/global-ux-evidence/` (local, not staged) |

## 3. `DialogFooter` consumer review

**Method**

1. Static check of all 41 remaining call sites: is the footer the last item in its form or `DialogContent`, and how many fields does the dialog have?
2. Runtime sweep (`explore.mjs`) at 844×390, the worst case. It opened every `aria-haspopup=dialog` trigger on all Company, Project, Team, Personal, Social and Shared routes and checked whether the primary action was visible.
3. Targeted checks at 320×568 and 844×390.

**Results**

| Group | Count | Decision |
|---|---|---|
| Already pinned in earlier passes | 20 | Kept |
| Last in `DialogContent`, with ≥ 4 fields. Height grows past 366 px in landscape, e.g. Transfer at 391 and Role at 385 vs a dialog bottom of 366. | 15 | **Pinned** (`className="sheet-actions"`). 35 pinned in total. |
| Last in `DialogContent`, with 1–2 fields | 6 | Unchanged. They fit at 320 and in landscape (Edit department at 349/366, Room booking at 350/366). |
| Plain confirmations (text + buttons) | 10 | Unchanged. They never scroll; pinning would only add a border line. |
| Personal services (`account-data`, `bills-panel`, `reminder-dialog`, `routines-card`) | 9 | Unchanged. Live-only and structurally mixed: some footers sit in a `div` or are followed by a `ConfirmDialog`. Recorded for live inspection. |
| Styleguide demo | 1 | Unchanged |

**Opt-in decision.** The opt-in is the existing `sheet-actions` class, applied per site. `DialogFooter` itself was not changed, so there is no blanket sticky behavior. No fixed positioning was added, and validation messages stay above the pinned row in the normal flow.

**Other hidden actions found by the sweep**

- **Fixed:** in the *New channel* sheet (Project and Team channels) the submit was hidden in landscape (597 vs 390). It now sits in a `sheet-actions` row, and so does *New conversation*.
- **Category C, reachable:**
  - Anchored **popovers** in landscape: the date picker in Project settings and task create, Inbox snooze, the Project health status, and the Social share popover.
  - The shared `Popover` already limits itself to the available height and scrolls (`max-h-(--radix-popover-content-available-height) overflow-y-auto`). Each action was verified reachable by scrolling, e.g. the date-picker confirm moves from 665 to 319 after scrolling.
- **False positives:** the department scope list and the filter popovers have no primary action.

## 4. Confirmed cross-workspace defects and corrections

| ID | Cat | Defect (measured) | Correction | Result |
|---|---|---|---|---|
| G1 | **A** | Personal Finance › Transactions at **390**: the title column was **8 px** wide (only "S" of "Snapp ride" visible). | The row wraps and the text column gets `basis-40`. | Title and category on line 1; amount, time and actions wrap below. Desktop stays single-line (checked). |
| G2 | **B** | Squeezed text columns found by the global detector (`flex-1` text under 70 px):<br>• Company People at 390 (department 23 px)<br>• Team backlog at 390 (34 px)<br>• Company roles at 320 (1 px)<br>• Finance bills at 320 (14 px)<br>• Company overview approvals at 320 (≈20 px)<br>• Shutdown at 320 (29 px)<br>• Project custom fields at 320 (26 px)<br>• Settings row in Team planning at 320 (20 px) | Established pattern: `basis-40` on the text column, plus `flex-wrap` where the row did not wrap. | None of these remain at 390 or 320. Desktop rows are unchanged, because they only wrap when there isn't enough width. |
| G3 | **B** | 15 multi-field dialogs (Company / Project) hid their action in landscape. The New channel sheet hid it too. | `sheet-actions` at the call site (see §3). | Action visible at 320, in landscape and at 1366. |
| G4 | **B** | 10 grids of short-field pairs inside sheets and dialogs were `sm:grid-cols-2`. Phone sheets never reach `sm`. Affected:<br>• Company new / invite / department sheets<br>• company goal, resource request and add, grant<br>• Social add-to-plan, new challenge, lending request | `grid grid-cols-2 gap-x-3` (the same rule used in Company and Social). | At 320 the New company scroll went from 137 to 47 px and Invite from 225 to 78 px. No overflow; actions visible. |
| G5 | **B** (stability) | Workspace rail growth during the access load. It grew from 273 to 712 px and re-centred. | `useNavItemPending` plus neutral, `aria-hidden` placeholder slots for gated items **while the access query is pending**. There is no label, link, icon or capability guess. On error, nothing is shown, same as before. | Project risks CLS went from 0.066 to 0.025 and Company People from 0.130 to 0.080, and the rail no longer jumps. In Team, the rail shrinks by 3 px when the role lacks some modules, which is correct. |
| G6 | B (stability) | The Project status-card KPI skeleton was an 80 px bar, while the real KPI tiles are 99 px each in a responsive grid. | The skeleton uses the same `MetricGroup` grid with 4 tiles of real height, wrapped in `aria-hidden`. | The card keeps its size when KPIs arrive (helps with live latency). |

## 5. Layout stability

| Measurement | Before | After |
|---|---|---|
| Project risks, hard load at 1366 | 0.066 | 0.025 |
| Company people, hard load | 0.130 | 0.080 |
| **In-app navigation** to the Project, Team, Company, Personal and Social group overviews | — | **0.000** for all |
| Project overview, hard load | 0.187 | 0.104 |

The Project overview hard-load figure still remains. It comes from sections re-mounting during the dev streaming render, not from user navigation. Deferred (C); redoing it would need data-fetching or architecture changes, which are out of scope.

## 6. Shared component changes and consumers

- **`features/navigation/use-nav-state.ts`:** new read-only hook `useNavItemPending`. Filtering and authorization are unchanged.
- **`components/navigation/floating-rail.tsx`:** `GroupedRail` renders placeholder slots while pending. It is used by every workspace rail (Project, Team, Company, Personal). Personal has no gating, so it is unaffected (CLS 0.000).
- **`projects/settings/settings-shared.tsx`:** row text basis. Used by Project and Team settings.
- **Unchanged:** `DialogFooter`, `Dialog`, `Sheet`, `Popover` and `DatePicker`.

## 7. Mobile and desktop verification

- **Global detector:** clean of severe cases (< 35 px) on all 103 routes at 390. At 320, only the C cases listed below remain.
- **Landscape dialog sweep:** every remaining hidden action is either fixed or an anchored popover that scrolls.
- **Desktop at 1366:** the affected rows stay single-line (`contact-rows-desktop.png`), and dialogs keep their sizes.
- **Pinch-zoom and viewport:** untouched.

## 8. Remaining Category C

| Area | Items |
|---|---|
| Truncation at 320 only (47–68 px, readable) | Social balance and split names, meeting and calendar rows, conversation headers, Team planning chips, Project members and files filters |
| My Day | Timeline block at 320 (fixed-height block) |
| Personal Finance › Breakdown | Legend labels truncate at 390. **Budget Flow is a frozen, approved DataViz component**; changing its layout would be a redesign. |
| Popovers in landscape | Date picker, snooze, share, project health: scroll to reach the action |
| Load streaming | Hard-load remount on Overview pages (client navigation is 0.000) |
| Team settings for a no-access role | ~7 s skeleton, then a generic error. Caused by query retry on `forbidden`; needs a data-fetching change, so owner decision. |
| Loading patterns | The mix of `AccessLoading`, skeletons and nothing is inconsistent; no single shared pattern exists yet |
| From earlier audits | Personal desktop task-detail column, long Settings page, Company expenses table scroll, Social split-list length, Shared desktop info panel |

**Technical limitations (unchanged):** SH-B1, SH-B2 (pending production verification), PD-04, BO-5.

## 9. Live-only visual coverage register (all **BL**)

No local Backend is running and the Docker daemon is off. Not re-attempted, per the owner. Every item below is mock- or source-only:

- **Personal:**
  - Notes, Planning, Personal Work and Support pages;
  - Finance bookkeeping: transfer, capture → expense, accounts, categories and budgets management;
  - reminders, routines, bills panel and account data;
  - the 9 unpinned live-only `DialogFooter`s.
- **Project / Team / Company:**
  - real role matrices and restricted states;
  - uploads and imports (PD-04);
  - sprint start/end; time-off decisions;
  - department isolation; approval chains; payment runs; employee-file grants.
- **Social:**
  - privacy and discoverability; blocked users;
  - RSVP capacity and waitlists;
  - two-account settlement; Personal-Finance recording;
  - album uploads.
- **Shared:**
  - real history and pagination;
  - thread panel, forwarding, voice recording, attachments and media gallery (source-reviewed only);
  - minutes approval and finalization across roles;
  - announcement acknowledgement counts;
  - invitation landing pages with real tokens.

## 10. Owner real-device checklist (all **PENDING**)

Devices: iPhone Safari, iPhone installed PWA, Android Chrome, Android installed PWA. Use the production build when it is deployed.

1. **Focus zoom:** tap into the task title, Inbox capture, journal, finance search and message composer. The page must **not** zoom, and on blur the page stays at 100 %.
2. **Pinch-zoom:** two-finger zoom still works everywhere.
3. **Numeric keyboard:** the company / social expense amount and the budget field show a numeric/decimal keypad. The Personal expense uses the in-app keypad (no system keyboard).
4. **Personal expense:** amount → category → (note) → Save with no scrolling on your phone. The note opens in the date row.
5. **Transfer:** live only. Fields reachable; Save visible with the keyboard open.
6. **Task and activity creation:** Quick Add, *New task* page (Create pinned above the bottom nav), *New activity* and *New group* (Create always visible, short fields in pairs).
7. **Sticky actions with the keyboard open:** in any sheet, focus the last field. The action row must stay visible and must not cover the focused field.
8. **Dialogs in landscape:** rotate with Transfer person / Change role (Company) open. The Save button stays visible.
9. **Messaging:**
   - open a long chat: it starts at the newest message;
   - type multi-line text: the composer stays above the keyboard;
   - dismiss the keyboard: no leftover zoom or gap.
10. **Long-press** a message: the action menu opens inside the screen.
11. **Bottom nav and safe areas:** nothing is hidden under the nav or the home indicator; notch spacing on the PWA.
12. **Orientation change** while a sheet is open: no clipping, and the action stays reachable.

## 11. Final checks (run once)

**Vitest**, scope: `components/navigation`, `features/navigation`, finance, companies, `teams/sprint`, `teams/settings`, shutdown, `projects/settings`, `projects/overview`, social and messages.

- **39 files, 265 tests passed.**

**Typecheck**

- First run: **failed**. `status-card.tsx`: `MetricGroup` requires `aria-label`.
- Fixed by wrapping the skeleton in `aria-hidden` with the same label.
- Re-run: typecheck **pass**, `projects/overview` tests 10/10, ESLint on changed files **pass**, `npm run build` (mock) **exit 0**.

No E2E suite was run, and no assertion was changed.

## 12. Changed files (24)

| Area | Files |
|---|---|
| Navigation | `components/navigation/floating-rail.tsx`, `features/navigation/use-nav-state.ts` |
| Company | `departments`, `file/employee-file`, `goals`, `knowledge`, `overview`, `people`, `resources`, `settings`, `sheets`, `work` |
| Personal | `finance/finance-rows.tsx`, `shutdown/route-list.tsx` |
| Messages | `sheets/messaging-sheets.tsx` |
| Projects | `overview/status-card.tsx`, `risks/risk-detail-view.tsx`, `settings/settings-fields.tsx`, `settings/settings-lifecycle.tsx`, `settings/settings-shared.tsx` |
| Social | `activity`, `challenges`, `lending/lending-parts.tsx` |
| Teams | `sprint/sprint-screen.tsx` |

Docs: this file, `global-ux-handoff.md` (status) and `SESSION_HANDOFF.md`.

## 13. Before/after evidence (`docs/global-ux-evidence/`)

- `contact-rows.png`: G1 and G2, before and after, at 390 and 320.
- `contact-rows-desktop.png`: the same rows at 1366, unchanged.
- `before/sq-*.png`: detector crops.
- `dialogs-before-844x390.json` and `dialogs-psx-844x390.json`: landscape sweep results.
- `CHECKPOINT.md`: measurements.

## 14. Git status

Committed on `fix/global-ux-polish` and pushed to `origin/main` (the branch itself is not pushed). Evidence folders stay local only.

**Rail placeholder review (G5).** A pending slot renders only `<li aria-hidden><span/></li>`. It has no text, link, icon, title, or capability value. The slot count comes from the static nav config of the context, the same for every user.

## 15. Readiness

Ready for the **final owner visual acceptance** of the corrections above, followed by owner approval to publish this branch.

After that, only these remain:

- the real-device checklist (§10);
- a live-data visual pass (§9), once an isolated Backend or authorized test environment is available.
