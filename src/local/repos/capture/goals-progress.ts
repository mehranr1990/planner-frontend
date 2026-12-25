import { addDaysToDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../db";
import { tasksTable } from "../shared/task-rows";
import { habitsTable } from "../habits/rows";
import type { GoalRow } from "./rows";

/*
 * Progress of a goal the management panel has touched ("managed"): the weighted share of its contributing sources,
 * like the API's WEIGHTED mode. A goal nobody managed keeps the card's own rule (measure, else milestones, in
 * goals-repo.ts), so unmanaged goals behave exactly as before.
 *   milestone: reached = 1 | metric: (current - baseline) / (target - baseline), clamped | linked task: done = 1 |
 *   linked habit: done days / counted days in [from, min(to, today)] (rest, skipped and not-yet-started days do not count).
 */
export type SourceKind = "METRIC" | "MILESTONE" | "TASK" | "HABIT";

export interface ProgressSource {
  id: string;
  sourceId: string;
  kind: SourceKind;
  weight: number;
  /** 0-1. */
  raw: number;
  numerator: number;
  denominator: number;
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));
export const weightOf = (value: string | undefined): number => {
  const weight = Number(value ?? "1");
  return Number.isFinite(weight) && weight > 0 ? weight : 1;
};

export async function progressSources(db: LocalDb, goal: GoalRow, today: string): Promise<ProgressSource[]> {
  const out: ProgressSource[] = [];
  for (const item of goal.milestones ?? []) {
    if (item.contributes === false) continue;
    const raw = item.doneDay ? 1 : 0;
    out.push({ id: item.id, sourceId: item.id, kind: "MILESTONE", weight: weightOf(item.weight), raw, numerator: raw, denominator: 1 });
  }
  for (const metric of goal.metrics ?? []) {
    if (!metric.contributes) continue;
    const baseline = Number(metric.baseline);
    const target = Number(metric.target);
    const current = Number(metric.current);
    const raw = target === baseline ? (current >= target ? 1 : 0) : clamp((current - baseline) / (target - baseline));
    out.push({ id: metric.id, sourceId: metric.id, kind: "METRIC", weight: weightOf(metric.weight), raw, numerator: current - baseline, denominator: target - baseline });
  }
  const meta = goal.taskLinks ?? {};
  for (const [taskId, link] of Object.entries(meta)) {
    if (!link.contributes) continue;
    const row = await tasksTable(db).get(taskId);
    // A task that left the goal (or was deleted) no longer counts.
    if (!row || row.goalId !== goal.id) continue;
    const raw = row.status === "done" ? 1 : 0;
    out.push({ id: taskId, sourceId: taskId, kind: "TASK", weight: weightOf(link.weight), raw, numerator: raw, denominator: 1 });
  }
  for (const link of goal.habitLinks ?? []) {
    if (!link.contributes) continue;
    const habit = await habitsTable(db).get(link.habitId);
    if (!habit) continue;
    const from = habit.startDay && habit.startDay > link.from ? habit.startDay : link.from;
    const to = link.to < today ? link.to : today;
    let counted = 0;
    let done = 0;
    for (let day = from; day <= to; day = addDaysToDay(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (habit.restWeekdays.includes(weekday) || habit.restDays?.includes(day) || habit.skippedDays?.includes(day)) continue;
      counted += 1;
      if (habit.doneDays.includes(day)) done += 1;
    }
    if (counted === 0) continue;
    out.push({ id: link.id, sourceId: link.habitId, kind: "HABIT", weight: weightOf(link.weight), raw: done / counted, numerator: done, denominator: counted });
  }
  return out;
}

/** 0-1: the weighted mean of the sources' shares (0 without sources). */
export function weightedShare(sources: readonly ProgressSource[]): number {
  const total = sources.reduce((sum, source) => sum + source.weight, 0);
  return total > 0 ? clamp(sources.reduce((sum, source) => sum + source.weight * source.raw, 0) / total) : 0;
}

/** "42.50" — the API's two-decimal percentage. */
export const percentText = (share: number): string => (Math.round(share * 10000) / 100).toFixed(2);
