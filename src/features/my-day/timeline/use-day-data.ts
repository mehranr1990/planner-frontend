"use client";

import { useMemo } from "react";
import type { Task } from "@/data/domain";
import { useBlocks, useTasks } from "@/data/queries";
import { useScheduleCapacity, useWorkingHours } from "@/data/personal-services-queries";
import { usePlannerSettings } from "@/features/planner-settings/use-planner-settings";
import { serverCapacity, workWindow } from "../domain/capacity";
import { parseClockTime, weekdayOfDay } from "@/lib/dates/clock-time";
import { toDayBlocks, type DayBlock } from "../domain/day-blocks";
import { usePlannerNow } from "../my-day-context";
import { buildDayModel, type DayModel } from "./timeline-model";

/*
 * One day for the timeline: its blocks (with each task's energy and priority)
 * and everything derived from them. "pending" covers both queries so a block
 * never first shows without its energy bars.
 */

export type DayDataStatus = "pending" | "error" | "ready";

export interface DayData {
  status: DayDataStatus;
  blocks: DayBlock[];
  /** Tasks by id: the current block's effort left comes from them. */
  tasks: ReadonlyMap<string, Task>;
  model: DayModel;
  /** Undefined only for the explicit mock/local model; live unknown availability has no windows. */
  availabilityWindows?: { startMinutes: number; endMinutes: number }[];
  refetch(): void;
}

const NO_TASKS: readonly Task[] = [];

export function useDayData(day: string): DayData {
  const blocksQuery = useBlocks(day);
  const tasksQuery = useTasks();
  const capacityQuery = useScheduleCapacity({ date: day });
  const serverDay = capacityQuery.data?.days.find(item => item.date === day);
  const needsHours = serverDay?.state === "CONFIGURED";
  const hoursQuery = useWorkingHours(needsHours);
  const { workHours } = usePlannerSettings();
  const now = usePlannerNow();

  const tasks = tasksQuery.data ?? NO_TASKS;
  const blocks = useMemo(
    () => (blocksQuery.data ? toDayBlocks(blocksQuery.data, day, tasks) : []),
    [blocksQuery.data, day, tasks],
  );
  const taskMap = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const totalMinutes = workWindow(workHours).totalMinutes;
  const nowMinutes = now.day === day ? now.minutes : null;
  const model = useMemo(() => {
    const local = buildDayModel(blocks, { totalMinutes, nowMinutes });
    if (capacityQuery.data === null) return local;
    return { ...local, capacity: serverCapacity(blocks, serverDay ?? { state: "UNKNOWN", availableMinutes: null, reservedMinutes: null, remainingMinutes: null, overbookedMinutes: null }) };
  }, [blocks, totalMinutes, nowMinutes, capacityQuery.data, serverDay]);
  const hours = hoursQuery.data?.workingHours;
  const availabilityWindows = capacityQuery.data === null ? undefined : !hours || !model.capacity.known ? [] : (
    hours.exceptions.find(item => item.date === day)?.intervals ?? hours.intervalsByWeekday[weekdayOfDay(day)] ?? []
  ).flatMap(interval => {
    const startMinutes = parseClockTime(interval.start);
    const endMinutes = parseClockTime(interval.end);
    return startMinutes !== null && endMinutes !== null && endMinutes > startMinutes ? [{ startMinutes, endMinutes }] : [];
  });

  // A failed task list only costs the energy bars; a failed block list is the screen's error.
  const status: DayDataStatus = blocksQuery.isError ? "error" : blocksQuery.isPending || tasksQuery.isPending || capacityQuery.isPending || (needsHours && hoursQuery.isPending) ? "pending" : "ready";

  return {
    status,
    blocks,
    tasks: taskMap,
    model,
    availabilityWindows,
    refetch: () => void blocksQuery.refetch(),
  };
}
