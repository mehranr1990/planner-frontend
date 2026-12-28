import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_BOOT_SCRIPT } from "./boot-script";
import { LOCAL_NAMESPACES } from "./local-messages";
import { cookieValue, PREFS_KEY, readPlannerSettings, readPreferences, readTheme, THEME_KEY } from "./prefs";

const root = path.resolve(__dirname, "../..");
const ENTRIES = [
  "features/tasks/tasks-screen.tsx",
  "features/tasks/labels-panel.tsx",
  "features/tasks/recurrence-panel.tsx",
  "features/tasks/create/task-create-screen.tsx",
  "features/personal/task-detail.tsx",
  "features/planner-settings/module-hidden-state.tsx",
  "features/overview/overview-screen.tsx",
  "features/my-day/my-day-screen.tsx",
  "features/inbox/inbox-screen.tsx",
  "features/brain-dump/brain-dump-screen.tsx",
  "features/shutdown/shutdown-screen.tsx",
  "features/goals/goals-screen.tsx",
  "features/habits/habits-screen.tsx",
  "features/journal/journal-screen.tsx",
  "features/notes/notes-screen.tsx",
  "features/finance/finance-screen.tsx",
  "features/focus/focus-screen.tsx",
  "features/sheets/sheet-host.tsx",
  "features/insights/insights-screen.tsx",
  "features/review/review-screen.tsx",
  "features/settings/settings-screen.tsx",
  "features/projects/all/all-projects-screen.tsx",
  "features/projects/overview/overview-screen.tsx",
  "features/projects/project-gate.tsx",
  "features/projects/tasks/project-tasks-screen.tsx",
  "features/projects/board/project-board-screen.tsx",
  "features/projects/flow/project-flow-screen.tsx",
  "features/projects/gantt/gantt-screen.tsx",
  "features/projects/timeline/timeline-screen.tsx",
  "features/projects/calendar/project-calendar-screen.tsx",
  "features/projects/milestones/milestones-screen.tsx",
  "features/projects/risks/risks-screen.tsx",
  "features/projects/risks/risk-detail-view.tsx",
  "features/projects/workload/workload-screen.tsx",
  "features/projects/members/members-screen.tsx",
  "features/projects/files/files-screen.tsx",
  "features/projects/analytics/analytics-screen.tsx",
  "features/projects/settings/settings-screen.tsx",
  "features/projects/task-detail/project-task-detail-view.tsx",
  "features/projects/sheets/project-sheet-host.tsx",
  "local/device/index.ts",
  "local/sync-ui/sync-section.tsx",
];

function resolveImport(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(from), spec);
  for (const candidate of [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx"), path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function namespacesReachableFrom(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const found = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, "utf8");
    for (const m of source.matchAll(/(?:useTranslations|getTranslations)\(\s*"([A-Za-z0-9]+)/g)) found.add(m[1]);
    for (const m of source.matchAll(/from\s+"([^"]+)"/g)) {
      const spec = m[1];
      if (!(spec.startsWith("@/") || spec.startsWith(".")) || spec.includes(".json") || spec.startsWith("@/messages")) continue;
      const next = resolveImport(spec, file);
      if (next && !next.includes(".test.")) walk(next);
    }
  };
  entries.forEach((e) => walk(path.join(root, e)));
  return found;
}

describe("local message namespaces", () => {
  it("cover every namespace the mounted real screens read", () => {
    const needed = namespacesReachableFrom(ENTRIES);
    expect(needed.size).toBeGreaterThan(3);
    const missing = [...needed].filter((ns) => !LOCAL_NAMESPACES.includes(ns));
    expect(missing).toEqual([]);
  });
});

describe("device preferences", () => {
  const store = (init: Record<string, string> = {}) => ({ getItem: (k: string) => init[k] ?? null, setItem: () => undefined });
  it("prefers localStorage, falls back to the read-only cookie, then to defaults", () => {
    expect(readPreferences(store({ [PREFS_KEY]: JSON.stringify({ locale: "en", direction: "ltr" }) })).locale).toBe("en");
    const cookie = `a=1; mp-preferences=${encodeURIComponent(JSON.stringify({ locale: "en" }))}`;
    expect(readPreferences(store(), cookie).locale).toBe("en");
    expect(readPreferences(store(), "").locale).toBe("fa");
    expect(readPreferences(store({ [PREFS_KEY]: "{broken" }), "").locale).toBe("fa");
    expect(readPlannerSettings(store(), "").version).toBe(1);
    expect(cookieValue("x=1; y=2", "y")).toBe("2");
  });
  it("theme choice defaults to system", () => {
    expect(readTheme(store())).toBe("system");
    expect(readTheme(store({ [THEME_KEY]: "dark" }))).toBe("dark");
    expect(readTheme(store({ [THEME_KEY]: "nonsense" }))).toBe("system");
  });
  it("boot script uses the same storage keys and sets lang, dir, theme and a boot id", () => {
    expect(LOCAL_BOOT_SCRIPT).toContain(PREFS_KEY);
    expect(LOCAL_BOOT_SCRIPT).toContain(THEME_KEY);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ locale: "en", direction: "ltr" }));
    localStorage.setItem(THEME_KEY, "dark");
    new Function(LOCAL_BOOT_SCRIPT)();
    const d = document.documentElement;
    expect([d.lang, d.dir, d.getAttribute("data-theme")]).toEqual(["en", "ltr", "dark"]);
    expect((window as { __planexaBootId?: string }).__planexaBootId).toBeTruthy();
    localStorage.clear();
  });
});
