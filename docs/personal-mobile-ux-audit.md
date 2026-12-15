# Personal — Mobile & Desktop UX audit (2026-12-15)

Status: **approved and published.** Committed on `fix/personal-mobile-ux`, merged with Client `13f46ae` and pushed to `origin/main`. **Not deployed.** Screenshot evidence stays local (see §13).

## 13. Branch, worktree, environment

| Item | Value |
|---|---|
| Branch | `fix/personal-mobile-ux` (from `e30f3cc`) |
| Worktree | `D:\New folder\planner-mobile-ux` (the Shared session's `D:\New folder\planner` was not touched) |
| Dev server | `http://localhost:3210`, `NEXT_PUBLIC_API_MODE=mock` (passed on the command line; no env file changed) |
| Browser | Playwright + installed Chrome (`channel: chrome`), mobile emulation (`isMobile`, `hasTouch`) |
| Data | **Mock fixtures** for every screenshot. Live mode was not exercised. |
| Evidence | `docs/personal-mobile-ux-evidence/` (17 MB, not committed): `before/`, `after/`, `desktop-before/`, `desktop-after/`, `contact-*.png`, `audit-*.json` metrics, `CHECKPOINT.md` |

## 1. Personal route inventory

From `src/app/(app)/personal/**` and `src/app/(focus)/personal/**` (39 audited URLs incl. tab/query states):

- Overview `/personal` · My Day `/personal/my-day` (+ `?date=…&view=3days`)
- Tasks `/personal/tasks` (+ `?view=board&group=horizon`), create `/personal/tasks/create`, detail `/personal/tasks/[id]` (page) and `@drawer/(.)tasks/[id]` (drawer)
- Calendar `/personal/calendar` (+ `?view=week`, `?view=month&cal=shamsi`) · Planning `/personal/planning`
- Inbox `/personal/inbox` (+ `?tab=snoozed`) · Brain Dump `/personal/brain-dump` · Focus `/personal/focus?task=…`
- Shutdown `/personal/shutdown` (+ `?step=route`) · Weekly review `/personal/review`, `/personal/review/[week]`
- Goals `/personal/goals`, `/personal/goals/[id]?tab=journey` · Habits `/personal/habits`
- Finance `/personal/finance` + `?tab=trends|breakdown|transactions|bills|reports`
- Journal `/personal/journal`, `/personal/journal/[date]` · Notes `/personal/notes` (`/notes/[id]`) · Insights `/personal/insights` (+ `?tab=focus`)
- Work `/personal/work` · Support `/personal/support` · Settings `/personal/settings` (+ `?tab=planning|access|lifecycle`)
- Global sheets (`?sheet=`): quick-add, expense, habit, goal, mood, reschedule, note, voice

**Live-only surfaces** (render "unavailable" in mock, so only source-reviewed): Notes, Planning, Work, Support, the bookkeeping forms in Finance (transfer, capture→expense, accounts/categories/budgets management), calendar event dialog (`event-dialog.tsx`), reminders, routines, bills panel.

## 2. Inspected screens and interactions

- All 39 URLs at **390×844 fa/RTL/light** (DOM metrics + screenshot), **320×568** (metrics), **360×800 en/LTR/dark** (metrics), **125 % root text** (key pages), **844×390 landscape** (key pages + sheets).
- Every global sheet at 320×568, 360×800, 375×667, 390×844, 430×932 and landscape: position of the primary action, inner scroll.
- Opened by real clicks: account menu, context switcher, notifications, Quick Add, More sheet, calendar "new meeting", inbox snooze + source filter, brain-dump sort menu, focus settings, shutdown route menu, task-create date picker.
- Bottom-nav occlusion: every route scrolled to the end; last content vs. nav top.
- Input font size of every editable control (iOS focus-zoom), touch targets (incl. `::before/::after` hit-area extensions), horizontal overflow, controls outside the viewport, clipped dialogs.
- Desktop: all 39 URLs at **1366×768** and **1920×1080** (fa/light), 1366×768 en/dark (metrics), rail geometry at 1366/1440/1920, load CLS and hover-induced layout shifts on 10 key pages, sheets/dialogs at 1366×768 and 1440×900.

## 3–6. Defects, severity, root cause, correction

| ID | Sev | Surface | Defect (measured) | Root cause | Correction | Status |
|---|---|---|---|---|---|---|
| M1 | **A** | All text inputs, textareas, search, time fields (task detail, subtasks, inbox capture, focus, journal, review, shutdown, finance search, settings search, Quick Add…) | Computed font 14–15 px → iOS Safari zooms on focus and stays zoomed (owner's "two-finger restore") | Controls inherit body 15 px (`--text-body`) or carry `text-sm` | `globals.css`: on `(pointer: coarse)` text controls get `1rem` — in `@layer base` for inherited sizes, unlayered only for the small size classes, so large inputs (expense amount 2.5 rem) keep their size. Pinch-zoom untouched (no `maximum-scale`/`user-scalable`) | Fixed, re-measured: 0 controls < 16 px on touch; desktop unchanged |
| M2 | B | Keyboard on Android | Fixed/dvh sheets could sit under the keyboard | Default `interactive-widget=resizes-visual` | `layout.tsx` viewport: `interactiveWidget: "resizes-content"` | Fixed (meta verified); needs device check |
| M3 | **B** | Expense sheet | Save at y=744 on 375×667 and y=769 on 320×568 → below the fold; landscape the same | Action row is the last item of the scrolling sheet body; sheet capped at 85 dvh | New shared utility `sheet-actions` (sticky action row in the sheet body); bottom sheet `max-h` 94 dvh when viewport height ≤ 700 px; keypad keys `min-h-11` and amount box `py-3` on short screens | Fixed: whole expense flow (amount, category, date, note, save) fits 375×667 (14 px scroll); save visible at every size incl. 320×568 and landscape |
| M3b | **B** | Expense sheet → "+ note" | Opening the note added a 64 px row: 390×844 went from 0 to 20 px scroll, 375×667 from 14 to 78 px | Note input rendered as a new row under the date | Note input opens inside the date row, replacing its button (keeps the sheet height) | Fixed: 390×844 0 px, 375×667 22 px, 320×568 +8 px only; `after/personal-finance-expense-note-*.png` |
| M4 | **B** | Habit sheet (all sizes), goal sheet (≤ 667 px) | Create/Save below the fold (habit: 334–589 px scroll) | Same as M3 | `sheet-actions` on habit + goal action rows | Fixed, all sizes |
| M5 | **A** | Calendar → "New meeting" sheet (mobile and desktop drawer) | Date/start/end row wider than the sheet: **End time clipped off-screen**; create button below the fold | `grid-cols-[1fr_auto_auto]` with three native date/time inputs | Date full width, start/end side by side (2 columns); submit in `sheet-actions` | Fixed at 390, 320 and 1366 |
| M6 | B | Task create page (< lg) | "Create task" ~1 000 px below the title | Footer at the end of a long form | Footer sticky above the bottom nav below `lg` (single row); desktop unchanged | Fixed (visible and hit-testable at 390; at 320 it docks once the details card is reached) |
| D1 | **B** | Desktop rail (every page) | At 1366×768 the rail ran to y=828: Settings item at 820 (below the fold) and every page had ~60 px of forced scroll (also 1440×900, 1920×1080) | Sticky rail box `100dvh-2rem` tall but starting under the 76 px top bar | `app-shell.tsx`: rail sticks where it starts (`top-[5.75rem]`) with `h-[calc(100dvh-6.75rem)]` | Fixed: Settings at 744 (1366×768); short pages now exactly 100 dvh at 1440/1920 |
| D2 | B | Inbox (desktop + mobile) | Load CLS **0.19**; two full-width "advanced conversion / expense from capture" buttons appeared above the page title | Buttons rendered before `PageHeader`, only once the current capture loaded | Moved into the process-card column, under the card (same conditions, same actions) | Fixed: CLS 0.000 desktop / 0.007 mobile |
| D3 | B | Inbox rows (desktop hover) | Hover hid the suggestion chip → text width 214→268 px, row reflow | `lg:group-hover:hidden` | `invisible` instead of `hidden` (same visibility rules, no reflow) | Fixed |

Deferred (**C**, no change):

- Inline text links/buttons 16–23 px tall (journal day links, "all transactions", insights chart tabs, board card titles, "reschedule all"): pass WCAG 2.5.8 via the spacing exception; rows are tall.
- Calendar "new meeting" uses native Gregorian date/time inputs in Persian (Jalali shown as hint) — existing design.
- Desktop task detail as a full page is a ~560 px reading column (P06 drawer content) — intentional.
- Settings on desktop is one long page (5 930 px) with a section index — existing design.
- Rail list scrolls internally on 768 px laptops (by design; Settings now pinned and visible).
- Brain Dump opens scrolled to its input (autofocus) — existing behavior.
- Dev-only hydration-mismatch warning on `/personal/finance` (pre-existing, not a UI defect).

Verified OK without change: no horizontal overflow anywhere (320–430 px, 1366/1920, fa+en, light+dark, 125 % text, landscape); no content under the bottom nav (39 routes); nav popovers/sheets/menus inside the viewport; `TaskCheck` already has a 44 px hit area; expense amount uses `inputMode="none"` + on-screen keypad (no zoom, digits/Toman↔Rial logic untouched); live finance forms use `inputMode="decimal"`, responsive grid and `disabled={isPending}` against double submit; Radix dialogs lock body scroll and restore focus.

### Interaction / scroll counts (before → after)

| Flow | Before | After |
|---|---|---|
| Expense on 375×667 (amount → category → save) | scroll 101 px to reach Save | Save always visible; 14 px of optional scroll |
| Expense on 320×568 | save at 769 (hidden) | visible at 528 |
| New habit at 390×844 | scroll 334 px to Create | Create visible immediately |
| New meeting at 390×844 | End time unreachable (clipped), scroll to Create | all fields visible, Create pinned |
| Task create (mobile) | scroll ~1 000 px to Create | Create pinned above nav once in the form |
| Desktop Settings item at 1366×768 | scroll required | visible |

## 7. Before/after evidence (`docs/personal-mobile-ux-evidence/`)

| Surface | Before | After |
|---|---|---|
| Expense sheet | `before/personal-finance-sheet-expense-sheet.png` | `after/personal-finance-sheet-expense-sheet.png`, `…-375x667.png` |
| Habit / goal sheet | `before/personal-habits-sheet-habit-sheet.png`, `before/personal-goals-sheet-goal-sheet.png` | `after/…-sheet.png`, `after/…-sheet-375x667.png` |
| New meeting | `before/personal-calendar-new-event-before.png` | `after/personal-calendar-new-event-after.png`, `desktop-after/personal-calendar-new-event-d1366.png`, `crop-meeting-desktop.png` |
| Task create | `before/personal-tasks-create-before.png` | `after/personal-tasks-create-after-390x844.png`, `…-320x568.png` |
| Inbox | `before/personal-inbox-before.png`, `desktop-before/personal-inbox-d1366.png` | `after/personal-inbox-after.png`, `desktop-after/personal-inbox-d1366.png`, `contact-inbox.png` |
| Rail | `desktop-before/*-d1366.png` (rail cut at bottom) | metrics in `CHECKPOINT.md` |
| Triage sheets | `contact-pages-1/2.png`, `contact-nav.png`, `contact-page.png`, `contact-desktop-1/2.png`, `contact-en-dark-sheets.png` | `contact-desktop-after.png` |

All screenshots: 390×844 unless named, fa/RTL, light, mock data, Chrome emulation.

## 8–9. Remaining limitations and real-device verification

- **No WebKit**: the Playwright WebKit build cannot be downloaded on this machine (CDN blocked). The iOS focus-zoom fix follows the documented Safari rule (≥ 16 px) but **must be confirmed on a real iPhone (Safari and installed PWA)**: focus/blur of task title, inbox capture, journal, finance search, settings search, Quick Add.
- On-screen keyboard behavior (M2, sticky action rows with keyboard open, focused field visibility) cannot be emulated in desktop Chrome: confirm on an Android phone and an iPhone.
- Safe-area insets were checked only through the existing `--safe-*` variables, not on a notched device.
- Live-only surfaces were reviewed from source only; inputs there use the shared `Input` and inherit M1.
- Hover/tooltip flicker was checked by DOM-shift measurement, not visually frame by frame.

## 10. Desktop compatibility

- M1 is limited to `pointer: coarse`: desktop controls keep 14–15 px (re-measured at 1366).
- `sheet-actions` on desktop dialogs/drawers: verified at 1366×768 and 1440×900 (expense, habit, goal, meeting) — action row pinned, no overlap.
- M6 is `max-lg:` only. Short-height sheet rules use `max-height: 700px` media queries (also apply to a short desktop window, harmlessly).
- No overflow at 1366×768 / 1920×1080 (fa light, en dark).

## 11. Changed files (12, +78 / −20)

`src/styles/globals.css` (M1) · `src/styles/utilities.css` (`sheet-actions`) · `src/app/layout.tsx` (M2) · `src/components/ui/sheet.tsx` (short-screen max-height) · `src/components/shell/app-shell.tsx` (D1) · `src/features/finance/expense-sheet.tsx` (M3) · `src/features/habits/habit-sheet.tsx`, `src/features/goals/goal-sheet.tsx` (M4) · `src/features/messages/meetings/meeting-new-sheet.tsx` (M5) · `src/features/tasks/create/task-create-screen.tsx` (M6) · `src/features/inbox/inbox-screen.tsx` (D2) · `src/features/inbox/inbox-row.tsx` (D3)

**Shared components that also benefit other workspaces:** the touch font rule, `interactive-widget`, `sheet-actions`, the bottom-sheet height on short screens and the rail fix apply app-wide (Projects/Teams/Companies/Social shells and sheets). The meeting sheet is also used by Messages.

## 12. Final checks (run once, after mobile + desktop)

- Vitest (inbox, finance, habits, goals, tasks/create, sheets, ui/sheet, shell, messages/meetings): **22 files, 170 tests passed**.
- `npm run typecheck`: pass. ESLint on the 10 touched TS/TSX files: pass.
- `npm run build` (mock): pass.
- No E2E suite was added or run.

## 14. Merge with Shared stabilization

**Integration result:** the merge with `origin/main` `13f46ae` was clean.

- In `meeting-new-sheet.tsx` every Shared change is kept: the SH-C1 loading, failure and partial-source alerts with retry, and the `sources.data.sources` shape. The only difference from `13f46ae` is the two-column time row and the pinned submit. The submit's `disabled` condition is unchanged.
- No other file was changed on both sides.

**Before the merge:**

- `src/features/messages/meetings/meeting-new-sheet.tsx` is **also modified (uncommitted) in the Shared working tree** (hunks at old lines 3, 13, 31, 35, 86, 92). This branch changes old lines 94, 96 and 128–130. The hunks do not overlap but are close (line 92 vs 94): expect a clean or trivial merge; review that file when merging.
- `app-shell.tsx`, `sheet.tsx`, `globals.css`, `utilities.css` are app-wide; no pending Shared edits to them were present at the start of this session.
