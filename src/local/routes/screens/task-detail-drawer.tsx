"use client";

// Drawer form of @drawer/(.)tasks/[id]/page.tsx: shown over the list, which stays mounted underneath.
import { Suspense } from "react";
import { TaskDetailDrawer } from "@/features/personal/task-detail";

export default function TaskDetailDrawerRoute({ id }: { id: string }) {
  return (
    <Suspense fallback={null}>
      <TaskDetailDrawer id={id} />
    </Suspense>
  );
}
