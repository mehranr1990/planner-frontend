"use client";

// Mirrors personal/brain-dump/page.tsx: the real screen on local repositories.
// "Convert to task" is ONE transaction here (task create op + the line's tag), through the screen's optional atomic seam.
import { Suspense, useMemo } from "react";
import { BrainDumpScreen } from "@/features/brain-dump/brain-dump-screen";
import { BrainDumpAtomicConvertContext, type BrainDumpAtomicConvert } from "@/features/brain-dump/use-brain-dump-actions";
import { BrainDumpAlwaysOnlineContext } from "@/features/brain-dump/use-brain-dump-draft";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { useLocalProfile } from "../../repos";
import { convertBrainDumpLineToTask } from "../../repos/capture";
import { makeRepoContext } from "../../repos/shared/context";

export default function BrainDumpRoute() {
  const { db } = useLocalProfile();
  const atomicConvert = useMemo<BrainDumpAtomicConvert | null>(() => {
    if (!db) return null;
    const ctx = makeRepoContext();
    return (day, lineId, task) => convertBrainDumpLineToTask(db, ctx, { day, lineId, task });
  }, [db]);
  return (
    <ModuleGate module="braindump">
      <Suspense fallback={null}>
        <BrainDumpAlwaysOnlineContext value>
          <BrainDumpAtomicConvertContext value={atomicConvert}>
            <BrainDumpScreen />
          </BrainDumpAtomicConvertContext>
        </BrainDumpAlwaysOnlineContext>
      </Suspense>
    </ModuleGate>
  );
}
