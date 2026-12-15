# Shared — Mobile & Desktop UX audit (2026-12-15)

**Status:** owner-accepted and published to `origin/main` (no deployment). Screenshot evidence stays local.

The Global UI/UX outcome is in [global-ux-final-audit.md](global-ux-final-audit.md).

## 1. Baseline and branch

| Item | Value |
|---|---|
| Social UX publication | `2579073` on `origin/main`. Local and remote SHAs verified. |
| Baseline | Client `2579073`; Backend `3c7bdbf` (untouched). |
| Branch | `fix/shared-ux`, local only, created from `2579073`. |
| Worktree | `D:\New folder\planner-mobile-ux` (reused). |
| Dev server | Port 3210, mock mode. |
| Evidence | `docs/shared-ux-evidence/` (local, not staged). |

## 2. Shared route inventory

**Messages routes:**

- `/messages` (conversation list)
- `/messages/[cid]/[[...panel]]`, which covers the conversation, `info` and `thread/[mid]`
- `/messages/search`
- `/messages/settings`

**Meetings routes:**

- `/messages/meetings`
- `/messages/meetings/[id]`
- `/messages/meetings/[id]/minutes`

**Announcements** (inside workspaces):

- `/projects/[id]/announcements`
- `/teams/[id]/announcements`
- `/companies/[id]/announcements`

**Workspace channels:** `/(projects|teams|companies)/[id]/channels/…`.

**Invitations:** `/invitations/accept` and `/invite`. The Social invitation pages were covered in the Social audit.

**Sheets** (`?sheet=`): `conversation-new`, `channel-new` (opens from a workspace context) and `meeting-new`.

**Global entry points:** the Messages button, the notification bell and Quick Add. These were verified in the Personal audit and were not changed.

**Mock data used:**

| Type | Examples |
|---|---|
| Channels | `c-design-review`, `c-build`, `c-euroly-ann` |
| Direct messages | `c-nazanin` (long, with media and voice), `c-sara`, `c-reza` |
| Groups | `c-family`, `c-hikers` |
| Meetings | `mt-critique`, `mt-sprint` (with minutes), `mt-allhands` |

## 3–4. Coverage and environments

Codes: **BM** = browser-inspected in mock mode. **SR** = source review only. **BL** = blocked.

| Surface | Status |
|---|---|
| 22 routes at 390×844 (fa, light), with DOM metrics and screenshots | BM |
| Sweeps at 320×568 fa, 360×800 en/dark, 430×932 dark, 844×390 landscape and 125 % text | BM |
| Bottom-nav occlusion check and squeezed-column detector at 390 and 320 | BM |
| Conversation geometry: `/messages` and workspace channels, short and long conversations, 320/375/390/1366/1920 | BM |
| Message action menu opened with a real CDP long-press and with Shift+F10, at 390 and 320 (first and last message) | BM |
| Dialogs (add people, report, edit meeting, emoji picker) and messaging sheets at 320/375/390/430, landscape and 1366 | BM |
| Desktop: 22 routes at 1366×768 and 1920×1080, plus CLS and hover on 7 pages | BM |
| Live data | **BL** (no local Backend, not re-investigated per the owner's instruction) |
| Real devices and WebKit | **BL** |

Not browser-opened: thread panel, forward/edit/delete-for-me dialogs, voice recording and attachment upload. These were source reviewed only; they use the same conversation column and Dialog components.

## 5–9. Findings and corrections

| ID | Cat | Surface | Defect (measured) | Root cause | Correction | Result |
|---|---|---|---|---|---|---|
| SH-MS1 | **A** (phones) | `/messages/[cid]` | A long conversation opened at the **oldest** message: page scroll at 0, latest message at y=1367 with the viewport ending at 844. The existing "scroll log to end" code had no effect because the log was not a scroll container on phones. | The conversation `section` had only `min-h`. On phones the log (`flex-1 overflow-y-auto`) grew with its content. | The section gets a definite `h-[calc(100dvh-var(--conv-offset,8rem))]` on phones. Desktop is unchanged (`lg:h-auto lg:min-h-…`). | The conversation opens at the latest message with the "new messages" divider visible, and the composer stays on screen at 320/375/390. |
| SH-MS2 | **B** (desktop) | All `/messages` pages | About 249 px of empty page scroll at 1366×768. | `sr-only` unread-count labels (absolutely positioned) inside the conversation-list scroller were not contained by it, so they extended the document. | `relative` on the scrolling list `ul`. | Page height went from 1017 to 780. No visual or screen-reader change. |
| SH-MS3 | **B** (A at 320) | Project, Team and Company channels (long conversations) | Composer off-screen on desktop (786 at 1366, 1098 at 1920). At 320 the composer sat under the bottom nav (552) because of the log's `min-h-64`. | The desktop log cap `max-h-[calc(100dvh-20rem)]` ignored the workspace page header. The 256 px log minimum does not fit a 568 px screen. | The desktop log offset is now a variable (`--conv-log-offset-lg`, default 20rem, so `/messages` is unchanged). Workspace channels set it to 26rem. The log minimum is `min-h-24` on phones and `min-h-64` on desktop. | Composer at 450 (320, workspace), 690 (1366) and 1002 (1920). `/messages` desktop geometry is unchanged. |
| SH-MT1 | **B** | Meeting invitation rows; Edit meeting dialog | At 320 the invitation title squeezed next to three RSVP buttons. Edit meeting "Save" was hidden in landscape (469 vs 366). | Row text column had `flex-1` with a 0 basis. The dialog footer sat in the scroll body. | `basis-40` on the row text column. `className="sheet-actions"` on the 2 messaging `DialogFooter`s (Edit meeting and Add people; both are the last item in `DialogContent`). | Title readable; action visible at 320, landscape and 1366. |

### Verified OK without change

- No overflow or clipped controls anywhere.
- Message action menus stay within the viewport, including the last message at 320.
- Long-press opens the action menu on touch.
- Report and Add people dialogs fit.
- Create conversation sheet fits.
- New meeting sheet keeps the Personal fix and all SH-C1 source loading, partial warnings and retry.
- Announcement composer is inline and reachable.
- Hover "shifts" were scroll-into-view artefacts in horizontal chip rows.
- CLS ≤ 0.08.
- On phones, the info panel is a full-screen overlay with its own scroll, so "Leave conversation" is reachable. The occlusion probe flagged it, but that was a false positive.

### Deferred (Category C)

- At 320 only: the meeting list row title is squeezed to about 35 px (fixed `w-28` time column plus RSVP chip). It is fine from 360 px up. The conversation header title also truncates at 320.
- The desktop conversation info panel is long (about 1 490 px) and scrolls with the page.
- Desktop `/messages` pages are 12 px taller than 768 (from the main bottom padding).
- The meeting creation form still scrolls about 233 px at 390. The invitee list is a bounded inner list (existing pattern).

**SH-C1 / SH-C2 preserved.** `meeting-new-sheet.tsx`, the source-loading code and the message-edit error handling were not touched.

## 10. Before/after evidence (`docs/shared-ux-evidence/`)

| Surface | Before | After |
|---|---|---|
| Long DM, 390 (opens at oldest vs latest) | `before/messages-c-nazanin-before.png` | `after/messages-c-nazanin-after.png` |
| Workspace channel, long, 320 | `before/projects-website-redesign-channels-c-nazanin-b320.png` | `after/…-a320.png` |
| `/messages` desktop, 1366 | `desktop-end.png` (empty tail), `desktop-before/messages-*-d1366.png` | `desktop-after/messages-*-d1366.png` |
| Meetings list, 320 | (metrics) | `after/messages-meetings-a320.png` |
| Message menu | `before/msg-menu-*.png` | (unchanged, verified) |
| Triage | `contact-d.png` | — |

Combined comparison: `contact-conv.png`. All evidence is fa, RTL, light theme, with mock data.

## 11. Shared component changes

These are shared by Messages and the workspace channels:

- `conversation-view.tsx`:
  - phone height;
  - the variable desktop log offset (defaults unchanged);
  - the phone log minimum.
- `conversation-list.tsx`: `relative` on the scroller.
- `channels/channels-screen.tsx`: sets `--conv-log-offset-lg` for Project, Team and Company channels.

`/messages` desktop geometry is identical to before; it was measured. The Personal, Project, Team, Company and Social audits are not reopened.

## 12–13. Compatibility

**Mobile:** clean at 320–430 px, in landscape, with 125 % text and in en/dark. Composers are visible in both `/messages` and the workspace channels.

**Desktop:** no overflow at 1366 or 1920. The `/messages` conversation is unchanged, and the workspace channel composer now fits for long conversations.

## 14–15. Gaps

- No live inspection of:
  - real message history and pagination;
  - attachment and voice uploads;
  - thread panels and forwarding;
  - the minutes approval and finalization flow across roles;
  - announcement acknowledgement counts;
  - invitation landing pages with real tokens.
- No real-device or WebKit verification. iOS keyboard behaviour with the composer is the most important item to check on a device.
- SH-B1 capacity, pending SH-B2 production verification, PD-04 and BO-5 are unchanged.

## 16. Changed files (6)

- `src/features/messages/conversation-view.tsx`
- `src/features/messages/conversation-list.tsx`
- `src/features/messages/channels/channels-screen.tsx`
- `src/features/messages/meetings/meetings-screen.tsx`
- `src/features/messages/meetings/meeting-page.tsx`
- `src/features/messages/info/info-panel.tsx`

Docs: this file, `global-ux-handoff.md` and `SESSION_HANDOFF.md`.

## 17. Final checks (run once)

- Vitest on `src/features/messages`: **2 files, 25 tests passed**.
- `npm run typecheck`: pass.
- ESLint on the changed files: pass.
- `npm run build` (mock): exit 0.

## 18. Git status

Committed on `fix/shared-ux` and pushed to `origin/main` (the branch itself is not pushed). `docs/shared-ux-evidence/` is local only.

## 19. Impact on other workspaces

- **Project, Team and Company channels:** the long-conversation composer now fits on desktop and at 320. The geometry for short conversations is unchanged (measured).
- **Personal:** none.
