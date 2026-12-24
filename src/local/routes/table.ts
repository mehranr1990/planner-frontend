// The client route table: data only. Later phases add rows (and a screen in screens.tsx); nothing else changes.
// Pure (no React, no screen imports) so the matcher is unit-testable without loading any screen.

export type ScreenId = "tasks" | "taskCreate" | "taskDetail" | "notAvailable" | "redirect";

/** `Personal.pages.<key>.title` in the message catalogue. */
export type TitleKey =
  | "overview"
  | "myday"
  | "tasks"
  | "taskNew"
  | "taskDetail"
  | "calendar"
  | "inbox"
  | "braindump"
  | "focus"
  | "shutdown"
  | "goals"
  | "habits"
  | "finance"
  | "journal"
  | "insights"
  | "review"
  | "settings";

export interface RouteRow {
  /** Logical pattern: `:name` is one segment, a trailing `/*` is zero or more. */
  pattern: string;
  screen: ScreenId;
  /** Real screen mounted on local repositories. false = the explicit "not available offline yet" screen. */
  implemented: boolean;
  titleKey: TitleKey | null;
  /** Unsaved-input guard (generic dirty source) applies while this screen is mounted. */
  draftRisk?: boolean;
  /** Task detail may render as a drawer over the list (see drawer.ts). */
  drawerCapable?: boolean;
  /** Redirect target (screen "redirect"). */
  to?: string;
}

const todo = (pattern: string, titleKey: TitleKey | null): RouteRow => ({ pattern, screen: "notAvailable", implemented: false, titleKey });

// Specific rows first: the first match wins.
export const ROUTE_TABLE: readonly RouteRow[] = [
  { pattern: "/", screen: "redirect", implemented: true, titleKey: null, to: "/personal/tasks" },
  { pattern: "/personal/tasks", screen: "tasks", implemented: true, titleKey: "tasks" },
  { pattern: "/personal/tasks/create", screen: "taskCreate", implemented: true, titleKey: "taskNew" },
  { pattern: "/personal/tasks/:id", screen: "taskDetail", implemented: true, titleKey: "taskDetail", drawerCapable: true },
  todo("/personal", "overview"),
  todo("/personal/my-day/*", "myday"),
  todo("/personal/calendar/*", "calendar"),
  todo("/personal/inbox/*", "inbox"),
  todo("/personal/brain-dump/*", "braindump"),
  todo("/personal/focus/*", "focus"),
  todo("/personal/shutdown/*", "shutdown"),
  todo("/personal/goals/*", "goals"),
  todo("/personal/habits/*", "habits"),
  todo("/personal/finance/*", "finance"),
  todo("/personal/journal/*", "journal"),
  todo("/personal/insights/*", "insights"),
  todo("/personal/review/*", "review"),
  todo("/personal/settings/*", "settings"),
  todo("/personal/*", null), // notes, planning, work, support, anything else under Personal
  // S7 adaptation: the risk drawer cannot be real without project repositories, so Projects is refused as a whole.
  todo("/projects", null),
  todo("/projects/*", null),
];

export interface RouteMatch {
  row: RouteRow;
  params: Record<string, string>;
}

const segments = (path: string) => path.split("/").filter(Boolean);

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const want = segments(pattern);
  const have = segments(path);
  const rest = want[want.length - 1] === "*";
  const fixed = rest ? want.slice(0, -1) : want;
  if (rest ? have.length < fixed.length : have.length !== fixed.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < fixed.length; i++) {
    if (fixed[i].startsWith(":")) params[fixed[i].slice(1)] = safeDecode(have[i]);
    else if (fixed[i] !== have[i]) return null;
  }
  return params;
}

/** First row matching the logical path (no query/hash), or null = not found. */
export function matchRoute(path: string, table: readonly RouteRow[] = ROUTE_TABLE): RouteMatch | null {
  for (const row of table) {
    const params = matchPattern(row.pattern, path);
    if (params) return { row, params };
  }
  return null;
}
