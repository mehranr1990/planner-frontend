"use client";

// Mirrors personal/finance/page.tsx: the real Finance screen on local repositories. Bills and Reports are tabs of
// the screen itself; the "Finance management" card (accounts, categories, budgets, savings goals) and the Ledger /
// History panel (transfers, expense from a capture) read `personalGap`, served locally for this subtree only
// (repos/finance/gap.ts; every other member refuses, never fabricated). Add expense (?sheet=expense) uses the plain
// finance repository, so it stays outside that scope.
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { FinanceScreen } from "@/features/finance/finance-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { makeRepoContext } from "../../repos/shared/context";
import { createLocalFinancePersonalGap } from "../../repos/finance/gap";
import { useLocalProfile } from "../../repos";
import { NotAvailableNotice } from "./not-available";
import { PersonalSheets } from "./personal-sheets";

export default function FinanceRoute() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalFinancePersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return <NotAvailableNotice compact feature="finance" />;
  return (
    <ModuleGate module="finance">
      <DataProvider repositories={scoped}>
        <Suspense fallback={null}>
          <FinanceScreen />
        </Suspense>
      </DataProvider>
      {/* ?sheet=expense (Add expense) is served by the Personal layout online. */}
      <PersonalSheets />
    </ModuleGate>
  );
}
