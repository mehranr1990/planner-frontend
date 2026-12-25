"use client";

// Mirrors personal/tasks/page.tsx: the real screen plus its two panels, on local repositories.
import { Suspense } from "react";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { LabelsPanel } from "@/features/tasks/labels-panel";
import { RecurrencePanel } from "@/features/tasks/recurrence-panel";
import { TasksScreen } from "@/features/tasks/tasks-screen";
import { LocalErrorBoundary } from "../error-boundary";
import { NotAvailableNotice } from "./not-available";
import { LocalTaskPanelsProvider } from "./tasks-panels-seam";

const panelFallback = (_e: Error, refused: boolean) => (refused ? <NotAvailableNotice compact feature={_e.message} /> : null);

export default function TasksRoute() {
  return (
    <ModuleGate module="tasks">
      <Suspense fallback={null}>
        <TasksScreen />
        {/* The panels need the local labels/recurrence repositories instead of the API (tasks-panels-seam.tsx). */}
        <LocalTaskPanelsProvider>
          <LocalErrorBoundary fallback={panelFallback}>
            <LabelsPanel />
          </LocalErrorBoundary>
          <LocalErrorBoundary fallback={panelFallback}>
            <RecurrencePanel />
          </LocalErrorBoundary>
        </LocalTaskPanelsProvider>
      </Suspense>
    </ModuleGate>
  );
}
