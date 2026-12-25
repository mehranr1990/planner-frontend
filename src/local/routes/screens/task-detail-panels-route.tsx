"use client";

// Page form of task detail with the Labels/Recurrence panel services (tasks-panels-seam.tsx). Replaces
// `./task-detail-route` in routes/screens.tsx (same component, one more inert provider around it).
import TaskDetailRoute from "./task-detail-route";
import { LocalPanelServicesProvider } from "./tasks-panels-seam";

export default function TaskDetailPanelsRoute({ params }: { params: Record<string, string> }) {
  return (
    <LocalPanelServicesProvider>
      <TaskDetailRoute params={params} />
    </LocalPanelServicesProvider>
  );
}
