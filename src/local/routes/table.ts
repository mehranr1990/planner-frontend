// The client route table: data only. Later phases add rows (and a screen in screens.tsx); nothing else changes.
// Pure (no React, no screen imports) so the matcher is unit-testable without loading any screen.

export type ScreenId =
  | "tasks"
  | "taskCreate"
  | "taskDetail"
  | "overview"
  | "myDay"
  | "inbox"
  | "brainDump"
  | "shutdown"
  | "goals"
  | "habits"
  | "journal"
  | "notes"
  | "finance"
  | "focus"
  | "insights"
  | "review"
  | "settings"
  | "notifications"
  | "notAvailable"
  | "redirect" | "calendar" | "planning" | "projects" | "recentlyDeleted";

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
  | "settings"
  | "notes"
  | "planning";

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
  { pattern: "/personal", screen: "overview", implemented: true, titleKey: "overview" },
  { pattern: "/personal/my-day", screen: "myDay", implemented: true, titleKey: "myday" },
  { pattern: "/personal/calendar", screen: "calendar", implemented: true, titleKey: "calendar", draftRisk: true },
  { pattern: "/personal/inbox", screen: "inbox", implemented: true, titleKey: "inbox", draftRisk: true },
  { pattern: "/personal/brain-dump", screen: "brainDump", implemented: true, titleKey: "braindump", draftRisk: true },
  { pattern: "/personal/focus", screen: "focus", implemented: true, titleKey: "focus" },
  { pattern: "/personal/shutdown", screen: "shutdown", implemented: true, titleKey: "shutdown", draftRisk: true },
  // [[...id]] / [[...date]]: the first segment is the param, further segments are ignored.
  { pattern: "/personal/goals", screen: "goals", implemented: true, titleKey: "goals", draftRisk: true },
  { pattern: "/personal/goals/:id/*", screen: "goals", implemented: true, titleKey: "goals", draftRisk: true },
  { pattern: "/personal/habits", screen: "habits", implemented: true, titleKey: "habits", draftRisk: true },
  { pattern: "/personal/habits/:id/*", screen: "habits", implemented: true, titleKey: "habits", draftRisk: true },
  { pattern: "/personal/finance", screen: "finance", implemented: true, titleKey: "finance", draftRisk: true },
  { pattern: "/personal/journal", screen: "journal", implemented: true, titleKey: "journal", draftRisk: true },
  { pattern: "/personal/journal/:date/*", screen: "journal", implemented: true, titleKey: "journal", draftRisk: true },
  { pattern: "/personal/notes", screen: "notes", implemented: true, titleKey: "notes", draftRisk: true },
  { pattern: "/personal/notes/:id", screen: "notes", implemented: true, titleKey: "notes", draftRisk: true },
  { pattern: "/personal/insights", screen: "insights", implemented: true, titleKey: "insights" },
  // /personal/review redirects to this week's review; the screen reads params.week.
  { pattern: "/personal/review", screen: "review", implemented: true, titleKey: "review" },
  { pattern: "/personal/review/:week", screen: "review", implemented: true, titleKey: "review", draftRisk: true },
  { pattern: "/personal/settings", screen: "settings", implemented: true, titleKey: "settings", draftRisk: true },
  // The notification center on this device: reminder deliveries only (the server-side sources do not exist offline).
  { pattern: "/personal/notifications", screen: "notifications", implemented: true, titleKey: null },
  { pattern: "/personal/planning", screen: "planning", implemented: true, titleKey: "planning", draftRisk: true },
  { pattern: "/personal/recently-deleted", screen: "recentlyDeleted", implemented: true, titleKey: null },
  todo("/personal/*", null), // work, support, anything else under Personal
  // P16: individual Projects run on local repositories (one screen renders the module by segment).
  { pattern: "/projects", screen: "projects", implemented: true, titleKey: null },
  { pattern: "/projects/:id", screen: "projects", implemented: true, titleKey: null },
  { pattern: "/projects/:id/:module", screen: "projects", implemented: true, titleKey: null, draftRisk: true },
  { pattern: "/projects/:id/:module/:sub", screen: "projects", implemented: true, titleKey: null, draftRisk: true },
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
