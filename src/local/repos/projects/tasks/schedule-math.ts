import type { ProjectTask, ScheduleChange, ScheduleGraph, ScheduleItem, ScheduleLink, ScheduleMode, ScheduleMove, SchedulePreview } from "@/data/project-domain";
import { RepositoryError } from "@/data/repositories";

/*
 * Pure schedule math, copied from data/mock/mock-project-schedule.ts (that file pulls fixtures into the bundle, so it is not imported):
 * link constraints (FS/SS/FF/SF + lag), an explicit preview (cascade moves dependents forward only; "only" reports the violated links)
 * and the critical path. Keep in step with the mock when the rules change.
 */

const DAY = 86_400_000;
export const dayNumber = (day: string) =>
  Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / DAY;
export const fromDayNumber = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/** Mock start of a dated task: its due minus a duration from the estimate (1 day per 2h on the project, min 1). */
export function defaultTaskStart(task: Pick<ProjectTask, "due" | "estimateHours">): string | null {
  if (!task.due) return null;
  const days = Math.max(1, Math.round((task.estimateHours ?? 2) / 2));
  return fromDayNumber(dayNumber(task.due) - days + 1);
}

interface Span {
  s: number;
  e: number;
}

/** The constrained field of the successor and the earliest day it allows. */
function required(link: ScheduleLink, pred: Span): { field: "s" | "e"; day: number } {
  switch (link.type) {
    case "SS":
      return { field: "s", day: pred.s + link.lagDays };
    case "FF":
      return { field: "e", day: pred.e + link.lagDays };
    case "SF":
      return { field: "e", day: pred.s + link.lagDays };
    default:
      return { field: "s", day: pred.e + link.lagDays };
  }
}

/**
 * What `change` does to the graph. Cascade: dependents move forward only by
 * what the predecessor pushes past their existing slack (never pulled
 * earlier). Only: nothing else moves; violated links come back as conflicts.
 */
export function computePreview(graph: ScheduleGraph, change: ScheduleChange, mode: ScheduleMode): SchedulePreview {
  const byId = new Map(graph.items.map((item) => [item.id, item]));
  const changed = byId.get(change.itemId);
  if (!changed) throw new RepositoryError("not-found", `No schedule item ${change.itemId}`);
  const original = new Map<string, Span>(
    graph.items.map((item) => [item.id, { s: dayNumber(item.start), e: dayNumber(item.end) }]),
  );
  const next = new Map(original);
  const isMilestone = changed.kind === "milestone";
  next.set(change.itemId, {
    s: dayNumber(isMilestone ? change.end : change.start),
    e: dayNumber(change.end),
  });

  if (mode === "cascade") {
    const queue = [change.itemId];
    while (queue.length) {
      const predId = queue.shift()!;
      for (const link of graph.links) {
        if (link.predecessorId !== predId || !next.has(link.successorId)) continue;
        const before = required(link, original.get(predId)!);
        const after = required(link, next.get(predId)!);
        const orig = original.get(link.successorId)!;
        const current = next.get(link.successorId)!;
        const slack = Math.max(0, orig[before.field] - before.day);
        const shift = after.day - before.day - slack - (current[before.field] - orig[before.field]);
        if (shift > 0) {
          next.set(link.successorId, { s: current.s + shift, e: current.e + shift });
          queue.push(link.successorId);
        }
      }
    }
  }

  // Links that end up violated although they held before.
  const conflicts = graph.links
    .filter((link) => next.has(link.predecessorId) && next.has(link.successorId))
    .filter((link) => {
      const before = required(link, original.get(link.predecessorId)!);
      const after = required(link, next.get(link.predecessorId)!);
      const heldBefore = original.get(link.successorId)![before.field] >= before.day;
      return heldBefore && next.get(link.successorId)![after.field] < after.day;
    })
    .map((link) => link.id);

  const toMove = (item: ScheduleItem): ScheduleMove => {
    const span = next.get(item.id)!;
    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
      from: { start: item.start, end: item.end },
      to: { start: fromDayNumber(span.s), end: fromDayNumber(span.e) },
      revision: item.revision,
    };
  };
  const others = graph.items.filter((item) => {
    if (item.id === change.itemId) return false;
    const a = original.get(item.id)!;
    const b = next.get(item.id)!;
    return a.s !== b.s || a.e !== b.e;
  });
  return {
    change,
    mode,
    deltaDays: dayNumber(change.end) - dayNumber(changed.end),
    moves: [toMove(changed), ...others.map(toMove)],
    conflicts,
    hasDependents: graph.links.some((link) => link.predecessorId === change.itemId),
  };
}

/**
 * Longest chain (by days, including lags) ending at the final milestone (the
 * latest one), or at the latest-ending item when there is no milestone.
 */
export function computeCriticalPath(graph: ScheduleGraph): string[] {
  const byId = new Map(graph.items.map((item) => [item.id, item]));
  const memo = new Map<string, { length: number; via: string | null }>();
  const duration = (item: ScheduleItem) => dayNumber(item.end) - dayNumber(item.start) + 1;
  const visit = (id: string, trail: Set<string>): number => {
    const known = memo.get(id);
    if (known) return known.length;
    const item = byId.get(id);
    if (!item || trail.has(id)) return 0;
    trail.add(id);
    let best = 0;
    let via: string | null = null;
    for (const link of graph.links) {
      if (link.successorId !== id || !byId.has(link.predecessorId)) continue;
      const length = visit(link.predecessorId, trail) + Math.max(0, link.lagDays);
      if (length > best) {
        best = length;
        via = link.predecessorId;
      }
    }
    trail.delete(id);
    const total = best + duration(item);
    memo.set(id, { length: total, via });
    return total;
  };
  const milestones = graph.items.filter((item) => item.kind === "milestone").sort((a, b) => a.end.localeCompare(b.end));
  const end =
    milestones.at(-1) ?? [...graph.items].sort((a, b) => a.end.localeCompare(b.end)).at(-1);
  if (!end) return [];
  visit(end.id, new Set());
  const path: string[] = [];
  for (let id: string | null = end.id; id; id = memo.get(id)?.via ?? null) path.unshift(id);
  return path;
}

