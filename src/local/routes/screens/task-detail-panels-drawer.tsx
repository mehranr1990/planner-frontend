"use client";

// Drawer form of task detail with the Labels/Recurrence panel services. Replaces `./task-detail-drawer` in routes/screens.tsx.
import TaskDetailDrawerRoute from "./task-detail-drawer";
import { LocalPanelServicesProvider } from "./tasks-panels-seam";

export default function TaskDetailPanelsDrawer({ id }: { id: string }) {
  return (
    <LocalPanelServicesProvider>
      <TaskDetailDrawerRoute id={id} />
    </LocalPanelServicesProvider>
  );
}
