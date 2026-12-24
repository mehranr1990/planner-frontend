"use client";

// Page form of personal/tasks/[id]/page.tsx (direct entry, refresh, or any entry that is not list -> detail).
import { Suspense } from "react";
import { TaskDetailBody } from "@/features/personal/task-detail";
import { TaskDetailLoading } from "@/features/tasks/detail/task-detail-view";

export default function TaskDetailRoute({ params }: { params: Record<string, string> }) {
  return (
    <section data-skeleton="taskDetail" data-scope="personal" className="mx-auto flex w-full max-w-[560px] flex-col">
      <Suspense fallback={<TaskDetailLoading />}>
        <TaskDetailBody id={params.id} />
      </Suspense>
    </section>
  );
}
