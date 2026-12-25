"use client";

// Mirrors personal/journal/[[...date]]/page.tsx. The "Journal records" panel reads `personalGap.journal / .moods`
// (HTTP-shaped), so that member is served locally for THIS subtree only (journal-personal-gap in
// notes-personal-gap.ts). Everything else in the screen reads `journal` (the local repository) and needs no gap;
// the command palette / quick note live in the shell, outside this subtree, and keep their own seams.
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { JournalScreen } from "@/features/journal/journal-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { makeRepoContext } from "../../repos/shared/context";
import { useLocalProfile } from "../../repos";
import { createLocalJournalPersonalGap } from "./notes-personal-gap";

export default function JournalRoute({ params }: { params: Record<string, string> }) {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalJournalPersonalGap(db, makeRepoContext()) } : repositories), [db, repositories]);
  return (
    <ModuleGate module="journal">
      <DataProvider repositories={scoped}>
        <Suspense fallback={null}>
          <JournalScreen date={params.date ?? null} />
        </Suspense>
      </DataProvider>
    </ModuleGate>
  );
}
