"use client";

// Mirrors personal/calendar/page.tsx: the real Calendar screen with `personalGap` served locally for this subtree
// only (events, time blocks, conflicts and the empty shared aggregate real; everything else refusing).
import { Suspense, useMemo } from "react";
import { DataProvider, useRepositories } from "@/data/provider";
import { SharedTaskLinkNoticeProvider } from "@/features/personal-runtime/panel-services";
import { CalendarScreen } from "@/features/calendar/calendar-screen";
import { ModuleGate } from "@/features/planner-settings/module-hidden-state";
import { makeRepoContext } from "../../repos/shared/context";
import { useLocalProfile } from "../../repos";
import { createLocalCalendarPersonalGap } from "./calendar-personal-gap";
import { NotAvailableNotice } from "./not-available";
import { LocalRecurrenceServicesProvider } from "./tasks-panels-seam";

export default function CalendarRoute() {
  const repositories = useRepositories();
  const { db } = useLocalProfile();
  const scoped = useMemo(() => (db ? { ...repositories, personalGap: createLocalCalendarPersonalGap(db, makeRepoContext()) } : null), [db, repositories]);
  if (!scoped) return <NotAvailableNotice compact feature="calendar" />;
  return (
    <ModuleGate module="calendar">
      <DataProvider repositories={scoped}>
        {/* The selected-event panel embeds the task RecurrencePanel: its series/occurrence services are local (no global personalGap). */}
        <LocalRecurrenceServicesProvider>
          {/* Shared-space tasks (work.getTasks) are Project data (P16): say so instead of an empty picker. */}
          <SharedTaskLinkNoticeProvider value={<NotAvailableNotice compact feature="shared-tasks (projects)" />}>
            <Suspense fallback={null}>
              <CalendarScreen />
            </Suspense>
          </SharedTaskLinkNoticeProvider>
        </LocalRecurrenceServicesProvider>
      </DataProvider>
    </ModuleGate>
  );
}
