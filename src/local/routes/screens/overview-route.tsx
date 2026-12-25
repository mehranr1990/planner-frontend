"use client";

// Mirrors personal/page.tsx: the real Overview on local repositories.
import { OverviewScreen } from "@/features/overview/overview-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";

export default function OverviewRoute() {
  return (
    <ModuleGate module="overview">
      <OverviewScreen />
    </ModuleGate>
  );
}
