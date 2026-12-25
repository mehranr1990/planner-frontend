import type { Task, TaskActivity } from "@/data/domain";

/*
 * The Activity tab's lines, written by the Tasks repository inside the same transaction as the change
 * (newest first, like the live API's history). Pure helpers: callers pass the planner instant and a fresh id.
 */

export type ActivityEntry = TaskActivity extends infer A ? (A extends unknown ? Omit<A, "id" | "at"> : never) : never;

export function pushActivity(task: Task, entry: ActivityEntry, at: string, id: string): void {
  task.activity = [{ id, at, ...entry } as TaskActivity, ...(task.activity ?? [])];
}

/** Titles of subtasks that are done now but were not before (matched by id; new items do not count). */
export function newlyDoneSubtasks(before: Task["checklist"], after: NonNullable<Task["checklist"]>): string[] {
  const was = new Map((before ?? []).map((item) => [item.id, item.done]));
  return after.filter((item) => item.done && was.get(item.id) === false).map((item) => item.title);
}
