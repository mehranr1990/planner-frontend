"use client";

// Mirrors personal/habits/[[...id]]/page.tsx. Reminders come due through HabitsReminderWatcher (mounted once in LocalProviders).
// The habit records panel reads `personalGap.habits/statistics`; a scoped local gap serves it around HabitsScreen
// ONLY (PersonalSheets and the rest of the tree must not see a `personalGap`: other screens read it as "live API").
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { HabitsScreen } from "@/features/habits/habits-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { useLocalProfile } from "../../repos";
import { makeRepoContext } from "../../repos/shared/context";
import { createLocalHabitsRepository } from "../../repos/habits/habits-repo";
import { createLocalHabitsPersonalGap } from "./habits-personal-gap";
import { PersonalSheets } from "./personal-sheets";

export default function HabitsRoute({ params }: { params: Record<string, string> }) {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => {
    if (!db) return null;
    const ctx = makeRepoContext();
    return { ...repositories, personalGap: createLocalHabitsPersonalGap(db, ctx, createLocalHabitsRepository(db, ctx)) };
  }, [db, repositories]);
  const screen = <HabitsScreen habitId={params.id ?? null} />;
  return (
    <ModuleGate module="habits">
      <Suspense fallback={null}>{scoped ? <DataProvider repositories={scoped}>{screen}</DataProvider> : screen}</Suspense>
      <PersonalSheets />
    </ModuleGate>
  );
}
