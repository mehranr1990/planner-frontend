"use client";

// Mirrors personal/shutdown/page.tsx (a contextual flow: no module gate online either). `personalGap` is served
// locally for this subtree only: the rollover preview/commit, the day plans it prepares and the task records its
// exact-revision confirmation reads. Without a profile the screen keeps the plain (no rollover dialog) flow.
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { ShutdownScreen } from "@/features/shutdown/shutdown-screen";
import { makeRepoContext } from "../../repos/shared/context";
import { useLocalProfile } from "../../repos";
import { createLocalCalendarPersonalGap } from "./calendar-personal-gap";

export default function ShutdownRoute() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalCalendarPersonalGap(db, makeRepoContext()) } : repositories), [db, repositories]);
  return (
    <DataProvider repositories={scoped}>
      <Suspense fallback={null}>
        <ShutdownScreen />
      </Suspense>
    </DataProvider>
  );
}
