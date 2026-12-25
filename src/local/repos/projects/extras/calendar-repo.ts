import type { ProjectCalendarItem } from "@/data/project-domain";
import type { ProjectCalendarRepository } from "@/data/project-repositories";
import type { LocalDb } from "../../../db";
import { LocalUnavailableError } from "../../errors";
import { isTaskOpen } from "./compute";
import { milestonesTable } from "./rows";
import { readWork, requireReadableProject } from "./task-source";

/*
 * PJ-07 project calendar from real local records: due days of open tasks and milestone target days. The project has no
 * meetings or events locally, and a phase's start / end has no item kind in the shared calendar type, so neither appears.
 */
export function createLocalProjectCalendarRepository(db: LocalDb): ProjectCalendarRepository {
  return {
    async range(projectId, from, to) {
      const project = await requireReadableProject(db, projectId);
      const writable = project.status !== "archived" && !project.held;
      const { tasks, workflow } = await readWork(db, projectId);
      const within = (day: string) => day >= from && day <= to;
      const milestones: ProjectCalendarItem[] = (await milestonesTable(db).where("projectId").equals(projectId).toArray())
        .flatMap((milestone) => (milestone.due !== null && within(milestone.due) ? [{ ...milestone, due: milestone.due }] : []))
        .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id))
        .map((milestone) => ({ id: `milestone:${milestone.id}`, kind: "milestone", day: milestone.due, title: milestone.title, milestoneId: milestone.id }));
      const dated: ProjectCalendarItem[] = tasks
        .filter(({ task }) => task.due !== null && within(task.due) && isTaskOpen(task, workflow))
        .sort((a, b) => a.task.due!.localeCompare(b.task.due!) || a.task.id.localeCompare(b.task.id))
        .map(({ task }) => ({
          id: `task:${task.id}`,
          kind: "task",
          day: task.due!,
          title: task.title,
          task: { ...task, can: { edit: writable, status: writable, assign: writable, delete: writable } },
        }));
      return [...milestones, ...dated];
    },
    // The busy overlay needs the plan lane's recurrence expansion; a partial answer would hide events, so it is refused.
    myBusy: () => Promise.reject(new LocalUnavailableError("project calendar busy overlay")),
  };
}
