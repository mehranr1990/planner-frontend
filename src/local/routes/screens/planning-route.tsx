"use client";

// Mirrors personal/planning/page.tsx: the real Planning screen with `personalGap` served locally for this subtree
// only. Working hours are real; week plans, the capacity schedule and review history refuse (no local store yet).
import { useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { PlanningScreen } from "@/features/planning/planning-screen";
import { makeRepoContext } from "../../repos/shared/context";
import { useLocalProfile } from "../../repos";
import { createLocalCalendarPersonalGap } from "./calendar-personal-gap";
import { NotAvailableNotice } from "./not-available";

export default function PlanningRoute() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalCalendarPersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return <NotAvailableNotice compact feature="planning" />;
  return (
    <DataProvider repositories={scoped}>
      <PlanningScreen />
    </DataProvider>
  );
}
