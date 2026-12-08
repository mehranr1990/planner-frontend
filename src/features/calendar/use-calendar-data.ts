"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useUnifiedCalendar } from "@/features/personal-work/aggregate-queries";
import { aggregateDayBlocks } from "@/features/personal-work/aggregate-model";
import type { Task } from "@/data/domain";
import { useRepositories } from "@/data/provider";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import { useBlocksForDays, useTasks } from "@/data/queries";
import type { CalendarProjection } from "@/data/social-domain";
import { useSocialAvailable } from "@/data/social-provider";
import { useSocialProjections } from "@/data/social-queries";
import { toDayBlocks, type DayBlock } from "@/features/my-day/domain/day-blocks";
import { useCalendar } from "./calendar-context";
import { layerCounts, visibleBlocks } from "./domain/layers";
import { socialBlocksForDay } from "./domain/social-blocks";

/*
 * The blocks of every day a view loads, as My Day's DayBlocks (with each
 * task's energy and priority), filtered by the visible scope layers. Timed
 * Social activities (Going / Maybe) join as read-only blocks in the Social
 * layer. Layer counts are taken before filtering so a hidden layer still
 * shows its count. Social failing never blocks the calendar.
 */

export type CalendarDataStatus = "pending" | "error" | "ready";

export interface CalendarData {
  status: CalendarDataStatus;
  /** Visible blocks per day. */
  byDay: ReadonlyMap<string, readonly DayBlock[]>;
  tasks: ReadonlyMap<string, Task>;
  counts: ReturnType<typeof layerCounts>;
  refetch(): void;
  externalError?: unknown;
  externalPending?: boolean;
  externalHasMore?: boolean;
  externalLoadMore?(): void;
  externalRefetch?(): void;
}

const NO_TASKS: readonly Task[] = [];
const NO_PROJECTIONS: readonly CalendarProjection[] = [];

export function useCalendarData(days: readonly string[]): CalendarData {
  const { personalGap: api } = useRepositories();
  const { hidden } = useCalendar();
  const blocks = useBlocksForDays(days, true);
  const tasksQuery = useTasks();
  const tasks = tasksQuery.data ?? NO_TASKS;
  const socialAvailable = useSocialAvailable();
  const from = days[0] ?? "";
  const to = addDaysToDay(days.at(-1) ?? from, 1);
  const t=useTranslations("Personal.integration");
  const external = useUnifiedCalendar({from,to,timezone:getPlannerTimeZone(),limit:100},days.length>0);
  const overlays=useMemo(()=>!external.error?external.data?.pages.flatMap(p=>p.items)??[]:[],[external.data,external.error]);
  const social = useSocialProjections(from, days.at(-1) ?? from,!api);
  const projections = (!api && socialAvailable ? social.data : undefined) ?? NO_PROJECTIONS;

  const all = useMemo(
    () =>
      days.map((day, index) => {
        const native=toDayBlocks(blocks.data[index]??[],day,tasks);
        const projected=api?aggregateDayBlocks(overlays.filter(row=>!(row.source.kind==="PERSONAL"&&(row.kind==="EVENT"||row.kind==="TIME_BLOCK"))),day,t("untitled")):socialBlocksForDay(projections,day);
        const items=api&&external.error?[]:[...native,...projected];
        items.sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);
        return [day, items] as const;
      }),
    [days, blocks.data, tasks, projections, api, overlays, external.error,t],
  );
  const byDay = useMemo(() => new Map(all.map(([day, items]) => [day, visibleBlocks(items, hidden)])), [all, hidden]);
  const counts = useMemo(() => layerCounts(all.flatMap(([, items]) => items)), [all]);
  const taskMap = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  const status: CalendarDataStatus = blocks.isError || (!!api&&external.isError) ? "error" : blocks.isPending || (!!api&&external.isPending) ? "pending" : "ready";
  return { status, byDay, tasks: taskMap, counts, refetch: ()=>{blocks.refetch();if(api)void external.refetch();}, externalError: external.error, externalPending: !!api && external.isPending, externalHasMore: external.hasNextPage, externalLoadMore: () => void external.fetchNextPage(), externalRefetch: () => void external.refetch() };
}
