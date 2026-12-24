"use client";

// Mirrors personal/tasks/create/page.tsx.
import { Suspense } from "react";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { TaskCreateScreen } from "@/features/tasks/create/task-create-screen";
import { LocalTaskDraftProvider } from "./task-draft-persistence";

export default function TaskCreateRoute() {
  return (
    <ModuleGate module="tasks">
      <Suspense fallback={null}>
        <LocalTaskDraftProvider>
          <TaskCreateScreen />
        </LocalTaskDraftProvider>
      </Suspense>
    </ModuleGate>
  );
}
