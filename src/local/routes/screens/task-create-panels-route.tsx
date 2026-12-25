"use client";

// Task create with the label suggestions (ActiveLabelChoices) served locally. Replaces `./task-create-route` in routes/screens.tsx.
import TaskCreateRoute from "./task-create-route";
import { LocalPanelServicesProvider } from "./tasks-panels-seam";

export default function TaskCreatePanelsRoute() {
  return (
    <LocalPanelServicesProvider>
      <TaskCreateRoute />
    </LocalPanelServicesProvider>
  );
}
