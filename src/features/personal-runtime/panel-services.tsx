"use client";

import { createContext, useContext, useMemo, type Provider, type ReactNode } from "react";
import type { PersonalGapServices } from "@/data/api/api-personal-gap-services";
import { useRepositories } from "@/data/provider";

/*
 * Inert, optional override for the services the Labels / Recurrence panels (and the task form's label suggestions)
 * call. Online nothing provides it, so `usePanelServices()` is exactly `useRepositories().personalGap`. The offline
 * app provides it around the screens that embed those panels (task detail, task create, calendar) so they work on
 * local data WITHOUT exposing a `personalGap` there: other code reads a present `personalGap` as "live API".
 * A namespace the override lacks falls back to `personalGap`'s.
 */
export type PanelServices = Pick<PersonalGapServices, "labels" | "recurrence" | "occurrences" | "taskRecords">;

const PanelServicesContext = createContext<Partial<PanelServices> | null>(null);
export const PanelServicesProvider: Provider<Partial<PanelServices> | null> = PanelServicesContext.Provider;

export function usePanelServices(): PanelServices | undefined {
  const { personalGap } = useRepositories();
  const override = useContext(PanelServicesContext);
  return useMemo(() => {
    if (!override) return personalGap;
    const pick = <K extends keyof PanelServices>(key: K) => override[key] ?? personalGap?.[key];
    return { labels: pick("labels"), recurrence: pick("recurrence"), occurrences: pick("occurrences"), taskRecords: pick("taskRecords") } as PanelServices;
  }, [override, personalGap]);
}

/*
 * The calendar's "linked shared task" section lists tasks from shared spaces (`/me/work/tasks`: projectId, spaceId,
 * assignment) and links them to a block: nothing it can offer exists offline. Online nothing provides this; the
 * offline calendar provides the notice that replaces the section (never an empty picker).
 */
const SharedTaskLinkNoticeContext = createContext<ReactNode>(null);
export const SharedTaskLinkNoticeProvider: Provider<ReactNode> = SharedTaskLinkNoticeContext.Provider;
export const useSharedTaskLinkNotice = (): ReactNode => useContext(SharedTaskLinkNoticeContext);
