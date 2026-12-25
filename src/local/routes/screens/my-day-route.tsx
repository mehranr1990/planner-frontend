"use client";

// Mirrors personal/my-day/page.tsx: the real screen on local repositories.
import { Suspense } from "react";
import { MyDayScreen } from "@/features/my-day/my-day-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";

export default function MyDayRoute() {
  return (
    <ModuleGate module="myday">
      <Suspense fallback={null}>
        <MyDayScreen />
      </Suspense>
    </ModuleGate>
  );
}
