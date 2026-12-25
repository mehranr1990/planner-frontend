"use client";

// Mirrors personal/goals/[[...id]]/page.tsx. Params: `id` (first segment, already decoded by the matcher).
// `personalGap` is served locally for the Goals screen only (the management + Life areas panels); the sheet host
// stays outside it (a present `personalGap` makes other sheets behave as if the live API were there).
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { GoalsScreen } from "@/features/goals/goals-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { useLocalProfile } from "../../repos";
import { makeRepoContext } from "../../repos/shared/context";
import { createLocalGoalsPersonalGap } from "./goals-personal-gap";
import { PersonalSheets } from "./personal-sheets";

export default function GoalsRoute({ params }: { params: Record<string, string> }) {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalGoalsPersonalGap(db, makeRepoContext()) } : repositories), [db, repositories]);
  return (
    <ModuleGate module="goals">
      <Suspense fallback={null}>
        <DataProvider repositories={scoped}>
          <GoalsScreen goalId={params.id ?? null} />
        </DataProvider>
      </Suspense>
      <PersonalSheets />
    </ModuleGate>
  );
}
