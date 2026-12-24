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
  taskCreate: lazy(() => import("./screens/task-create-route")),
  taskDetail: lazy(() => import("./screens/task-detail-route")),
  notAvailable: lazy(() => import("./screens/not-available")),
  redirect: lazy(() => import("./screens/redirect")),
};

export const TaskDetailDrawerScreen = dynamic(() => import("./screens/task-detail-drawer"), { ssr: false, loading: () => null });
export const NotFoundScreen = dynamic(() => import("./screens/not-found"), { ssr: false, loading: () => null });
