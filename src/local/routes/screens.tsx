"use client";

// ScreenId -> lazily loaded REAL screen. Loaders are separate chunks (next/dynamic registers them in the
// loadable manifest, which the SW precache list is built from). Only this file imports screen modules.
import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import type { ScreenId } from "./table";

export interface ScreenProps {
  params: Record<string, string>;
  to?: string;
}

const lazy = (loader: () => Promise<{ default: ComponentType<never> }>) => dynamic(loader, { ssr: false, loading: () => null }) as ComponentType<ScreenProps>;

export const SCREENS: Record<ScreenId, ComponentType<ScreenProps>> = {
  tasks: lazy(() => import("./screens/tasks-route")),
  taskCreate: lazy(() => import("./screens/task-create-panels-route")),
  taskDetail: lazy(() => import("./screens/task-detail-panels-route")),
  overview: lazy(() => import("./screens/overview-route")),
  myDay: lazy(() => import("./screens/my-day-route")),
  inbox: lazy(() => import("./screens/inbox-route")),
  brainDump: lazy(() => import("./screens/brain-dump-route")),
  shutdown: lazy(() => import("./screens/shutdown-route")),
  goals: lazy(() => import("./screens/goals-route")),
  habits: lazy(() => import("./screens/habits-route")),
  journal: lazy(() => import("./screens/journal-route")),
  notes: lazy(() => import("./screens/notes-route")),
  finance: lazy(() => import("./screens/finance-route")),
  focus: lazy(() => import("./screens/focus-route")),
  insights: lazy(() => import("./screens/insights-route")),
  review: lazy(() => import("./screens/review-route")),
  settings: lazy(() => import("./screens/settings-route")),
  notifications: lazy(() => import("./screens/notifications-route")),
  calendar: lazy(() => import("./screens/calendar-route")),
  planning: lazy(() => import("./screens/planning-route")),
  projects: lazy(() => import("./screens/projects-route")),
  recentlyDeleted: lazy(() => import("./screens/recently-deleted-route")),
  notAvailable: lazy(() => import("./screens/not-available")),
  redirect: lazy(() => import("./screens/redirect")),
};

/** Fetches every screen's code while online so a screen first opened offline is not a blank page (the SW keeps what it sees). */
export function warmScreens(): void {
  const loaders = [
    () => import("./screens/tasks-route"),
    () => import("./screens/task-create-panels-route"),
    () => import("./screens/task-detail-panels-route"),
    () => import("./screens/overview-route"),
    () => import("./screens/my-day-route"),
    () => import("./screens/inbox-route"),
    () => import("./screens/brain-dump-route"),
    () => import("./screens/shutdown-route"),
    () => import("./screens/goals-route"),
    () => import("./screens/habits-route"),
    () => import("./screens/journal-route"),
    () => import("./screens/notes-route"),
    () => import("./screens/finance-route"),
    () => import("./screens/focus-route"),
    () => import("./screens/insights-route"),
    () => import("./screens/review-route"),
    () => import("./screens/settings-route"),
    () => import("./screens/notifications-route"),
    () => import("./screens/calendar-route"),
    () => import("./screens/planning-route"),
    () => import("./screens/projects-route"),
    () => import("./screens/recently-deleted-route"),
    () => import("./screens/not-available"),
    () => import("./screens/redirect"),
  ];
  for (const load of loaders) void load().catch(() => undefined);
}


export const TaskDetailDrawerScreen = dynamic(() => import("./screens/task-detail-panels-drawer"), { ssr: false, loading: () => null });
export const NotFoundScreen = dynamic(() => import("./screens/not-found"), { ssr: false, loading: () => null });
