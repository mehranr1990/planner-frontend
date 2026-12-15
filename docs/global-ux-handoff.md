# Global UI/UX handoff (cross-workspace), 2026-12-15

> **Status 2026-12-15:** the Global batch is **published to `origin/main`**, and the Client UX phase is closed. Results are in [global-ux-final-audit.md](global-ux-final-audit.md):
> - **§1 DialogFooter:** 15 more call sites pinned, so 35 are pinned in total; the rest were reviewed and left unchanged.
> - **§2 Rail:** stable while access loads (placeholder slots).
> - **§4 Forms:** 10 more grids made 2-column.
> - **§6 Rows:** the detector fixes are applied.
> - **§3, §5, §8:** see the final audit for what remains.

This document collects what the per-workspace UX passes deferred. It covers Personal, Project, Team, Company, Social and Shared. **Nothing here is implemented yet.** It is the input for the Global UI/UX batch, which needs the owner's authorization.

The workspace audits are in `docs/{personal-mobile,project,team,company,social,shared}-ux-audit.md`.

## 1. `DialogFooter` (`src/components/ui/dialog.tsx`)

- **Problem.** The footer renders inside the dialog's scrolling body. On short phones (≤ 375 px) and in landscape, the primary action can sit below the fold.
- **What has been done so far.** The fix is applied per call site with `className="sheet-actions"`, and only where each site was checked to be the last item in its form inside `DialogContent`. 20 call sites are fixed this way: Company 5, Social 13, Messages 2.
- **Still unpinned: 41 call sites in 21 files.**

| Area | Files (call sites) |
|---|---|
| Company | `departments` (3), `file/employee-file` (2), `goals` (2), `knowledge` (1), `people` (3), `settings` (3), `work` (2) |
| Personal services (live-only) | `account-data` (4), `bills-panel` (2), `reminder-dialog` (1), `routines-card` (1) |
| Project | `analytics` (1), `files` (1), `members` (1), `risks/risk-detail-view` (4), `settings-fields` (2), `settings-lifecycle` (1), `settings-screen` (1) |
| Team | `team-settings-screen` (1), `team-settings-tabs` (3) |
| Styleguide | `overlays-section` (1) |

- **Options.**
  - **Option A (recommended).** Add an opt-in `sticky` prop to `DialogFooter`, then turn it on per site after checking that the footer is last in its form.
  - **Option B.** Make the footer sticky by default. This needs every consumer reviewed: the negative margins assume the `p-card` dialog body and a footer that comes last.

## 2. Rail layout shift while access loads

- **Problem.** On a hard load, the Project, Team and Company rails grow (Project rail: 273 → 712 px) and re-center. This adds about 0.05 CLS to every workspace page.
- **Cause.** `src/features/navigation/use-nav-state.ts` deliberately hides gated modules until capabilities load.
- **Option.** Reserve the rail height, or show neutral placeholder slots while access loads. Revealing modules the role may not have is not an option.

## 3. Overview and section load shifts

| Area | CLS |
|---|---|
| Project overview | 0.19 |
| Team pages | 0.07–0.14 |
| Company pages | 0.05–0.13 |

Sections stream in without size-matched skeletons. Inbox was already fixed in Personal (D2). The fix would be size-matched loading states for the overview cards.

## 4. Form and primary-action consistency

**Already done:** the `sheet-actions` utility is used by every audited sheet form. The `sm:grid-cols-2` grids that phone sheets never reach were switched to `grid-cols-2` in the Company expense form, the Social group, activity and expense forms, and the connection picker.

**Remaining:**

- Audit other `sm:grid-cols-2` form grids that live inside phone sheets, using the same rule.
- Standardize the action row order (secondary first, primary last). It is already the norm, but it hasn't been verified everywhere.

## 5. Loading, empty and error states

- **Team settings, no-access role.** For a role without access, the page shows a skeleton for about 7 s (React Query retries a `forbidden` response), then a generic error. Better: no retries on `forbidden`, plus an access-state message. This touches query behavior, so owner approval is needed.
- **Inconsistent loading patterns.** Some screens use `AccessLoading`, some a skeleton and some nothing. One shared pattern per surface type would fix this.
- **Mock fixture only.** The Team analytics mock repeats a week key (`2026-10-10`), which causes a duplicate React key. It does not affect live data.

## 6. List and row patterns

- **The pattern.** A `flex-wrap` row with a `flex-1` text column and a 0 basis shrinks the text instead of wrapping.
- **Already fixed:** Company reimbursements; Social expenses, settle, connections, requests and lending; Shared meeting invitations. Each fix adds a basis.
- **Remaining.** Run the squeezed-column detector (`flex-1` text narrower than 70 px) across all routes at 320 px.
- **Known at 320 only:**
  - Social balance and split names (truncation only);
  - the meeting list row;
  - conversation headers;
  - Project and Team inline text links (16–22 px tall), which pass WCAG 2.5.8 through the spacing exception.

## 7. Live-only visual coverage gaps

Every audit was browser-inspected in **mock** only. No local Backend was running, and the Docker daemon was off.

Live data has not been seen for:

- **Personal:** Notes, Planning, Work, Support, the Finance bookkeeping forms, reminders, routines and bills.
- **Project, Team and Company:** real role matrices, uploads and imports, sprint start and end, time-off decisions, department isolation, approval chains, payment runs and employee-file grants.
- **Social:** privacy and discoverability, blocking, RSVP capacity and waitlists, two-account settlement and Personal-Finance recording.
- **Shared:** real history and pagination, attachments and voice, threads, forwarding, the minutes approval flow and announcement acknowledgements.

**Recommendation.** An isolated local Backend with a synthetic database, using two or three role accounts, for one visual pass.

## 8. Real-device verification (required before final acceptance)

1. **iPhone, Safari and the installed PWA:**
   - The page does not zoom when focusing an input.
   - Pinned sheet and dialog actions stay visible with the keyboard open.
   - The Messages composer works with the keyboard open, and the conversation opens at the latest message.
   - Safe-area insets around the bottom nav.
2. **Android Chrome:** the keyboard resizes the page (`interactive-widget=resizes-content`), and sheets stay above the keyboard.
3. **WebKit rendering.** This was not possible on this machine because the Playwright WebKit download is blocked.

## 9. Deferred Category C visual items

| Area | Item |
|---|---|
| Personal | Task detail page is a narrow reading column; Settings is one long page on desktop; the rail list scrolls on 768 px laptops; brain dump autofocus scroll; native Gregorian date input in the meeting form |
| Project | Inline small links; Overview streaming |
| Team | Files list loses 7 px when its scrollbar appears after load; weekly planning columns are an intentional horizontal scroll |
| Company | The expenses table scrolls horizontally on phones, and the amount column starts off-screen |
| Social | Split list length; share popover partly cut in landscape |
| Shared | Meeting row at 320; desktop info panel length; 12 px extra on desktop `/messages` |

**Unchanged technical limitations:** SH-B1 capacity, pending SH-B2 production verification, PD-04 and BO-5.
