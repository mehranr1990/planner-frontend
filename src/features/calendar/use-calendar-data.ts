"use client";

import { useMemo } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { Task, TimeBlock } from "@/data/domain";
import { useRepositories } from "@/data/provider";
import { projectKeys } from "@/data/query-keys";
import { addDaysToDay, instantAt } from "@/lib/dates/clock-time";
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
  const { personalGap: api, projects } = useRepositories();
  const { hidden } = useCalendar();
  const blocks = useBlocksForDays(days, true);
  const tasksQuery = useTasks();
  const tasks = tasksQuery.data ?? NO_TASKS;
  const socialAvailable = useSocialAvailable();
  const from = days[0] ?? "";
  const to = addDaysToDay(days.at(-1) ?? from, 1);
  const external = useInfiniteQuery({ queryKey: ["calendar-shared-overlays", from, to, getPlannerTimeZone()], enabled: !!api && days.length > 0, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api!.sharedCalendar.getOverlays({ query: { from, to, timezone: getPlannerTimeZone(), limit: 100, after: pageParam }, signal }), getNextPageParam: p => p.nextCursor ?? undefined, retry: false, staleTime: 0, refetchOnWindowFocus: true });
  const overlays = useMemo(() => external.data?.pages.flatMap(p => p.items) ?? [], [external.data]);
  const directory = useQuery({ queryKey: projectKeys.directory(), queryFn: () => projects.listAccessible(), enabled: !!api && overlays.length > 0, retry: false });
  const externalBlocks = useMemo<TimeBlock[]>(() => overlays.flatMap(row => {
    if (row.kind === "TIMED" && (!row.startAt || !row.endAt)) return [];
    const source = directory.data?.projects.find(p => p.id === row.projectId);
    return [{ id: `shared:${row.id}`, title: row.title, scope: "project", kind: "event", allDay: row.kind === "ALL_DAY", start: row.kind === "ALL_DAY" ? instantAt(row.date, 0) : row.startAt!, end: row.kind === "ALL_DAY" ? instantAt(addDaysToDay(row.date, 1), 0) : row.endAt!, sourceName: source?.name, sourceHref: `/projects/${encodeURIComponent(row.projectId)}/calendar` }];
  }), [overlays, directory.data]);
  const social = useSocialProjections(from, days.at(-1) ?? from);
  const projections = (socialAvailable ? social.data : undefined) ?? NO_PROJECTIONS;

  const all = useMemo(
    () =>
      days.map((day, index) => {
        const items = [...toDayBlocks([...(blocks.data[index] ?? []), ...externalBlocks], day, tasks), ...socialBlocksForDay(projections, day)];
        items.sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);
        return [day, items] as const;
      }),
    [days, blocks.data, tasks, projections, externalBlocks],
  );
  const byDay = useMemo(() => new Map(all.map(([day, items]) => [day, visibleBlocks(items, hidden)])), [all, hidden]);
  const counts = useMemo(() => layerCounts(all.flatMap(([, items]) => items)), [all]);
  const taskMap = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  const status: CalendarDataStatus = blocks.isError ? "error" : blocks.isPending ? "pending" : "ready";
  return { status, byDay, tasks: taskMap, counts, refetch: blocks.refetch, externalError: external.error, externalPending: !!api && external.isPending, externalHasMore: external.hasNextPage, externalLoadMore: () => void external.fetchNextPage(), externalRefetch: () => void external.refetch() };
}
