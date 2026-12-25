import type { ProjectCapacityDay, ProjectMemberCapacity } from "@/data/project-domain";
import type { ProjectCapacityRepository, WorkloadRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import { addDaysToDay, diffDays, weekdayOfDay } from "@/lib/dates/clock-time";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { SELF_ID } from "./common";
import { createRow, localPerson, notFound, projectWrite, staleRow, updateRow } from "./common";
import { computeWorkloadGrid, openEstimateHours, weekPeriods, workloadPeriods } from "./compute";
import { allocationsTable, capacityTable, type CapacityRow } from "./rows";
import { readProjectTasks, readWork, requireReadableProject } from "./task-source";

/*
 * Capacity (weekday pattern) and workload of the ONE local person. Inherited weekdays use the documented default
 * (Sat-Wed 480 min, Thu / Fri 0); allocations are the explicit dated plans saved through projectWork.saveAllocation.
 * Advisory only: an overbooked day never blocks anything.
 */
const DEFAULT_MINUTES = [480, 480, 480, 480, 0, 0, 480] as const;

const rowId = (projectId: string, personId: string) => `${projectId}:${personId}`;

function requireSelf(personId: string) {
  // One-person Projects: there is no other member to read or edit.
  if (personId !== SELF_ID) throw notFound("member", personId);
}

const toCapacity = (row: CapacityRow | undefined, personId: string): ProjectMemberCapacity =>
  row ? { personId, template: structuredClone(row.template), revision: row.rev } : { personId, template: null, revision: 1 };

/** One resolved day per date in [from, to) for the local person (capacity vs real allocations and the allocated tasks' estimates). */
export async function effectiveDays(db: LocalDb, projectId: string, range: { from: string; to: string }): Promise<ProjectCapacityDay[]> {
  const row = await capacityTable(db).get(rowId(projectId, SELF_ID));
  const template = row?.template ?? null;
  const allocations = (await allocationsTable(db).where("projectId").equals(projectId).toArray()).filter(
    (item) => item.personId === SELF_ID && item.date >= range.from && item.date < range.to,
  );
  const tasks = new Map((await readProjectTasks(db, projectId)).map(({ task }) => [task.id, task]));
  const days: ProjectCapacityDay[] = [];
  for (let at = 0; at < diffDays(range.from, range.to); at += 1) {
    const date = addDaysToDay(range.from, at);
    const weekday = weekdayOfDay(date);
    const own = template && date >= template.effectiveFrom ? template.weekdays[weekday] : null;
    const capacityMinutes = own ?? DEFAULT_MINUTES[weekday];
    const today = allocations.filter((item) => item.date === date);
    const allocatedMinutes = today.reduce((sum, item) => sum + item.plannedMinutes, 0);
    const taskIds = [...new Set(today.map((item) => item.taskId))];
    const estimates = taskIds.map((id) => tasks.get(id)?.estimateHours ?? null);
    days.push({
      date,
      capacityMinutes,
      allocatedMinutes,
      overbookedMinutes: Math.max(0, allocatedMinutes - capacityMinutes),
      taskCount: taskIds.length,
      estimatedMinutes: Math.round(estimates.reduce<number>((sum, hours) => sum + (hours ?? 0) * 60, 0)),
      unknownEstimates: estimates.filter((hours) => hours === null).length,
    });
  }
  return days;
}

export function createLocalCapacityRepository(db: LocalDb, ctx: LocalRepoContext): ProjectCapacityRepository {
  return {
    async template(projectId, personId) {
      await requireReadableProject(db, projectId);
      requireSelf(personId);
      return toCapacity(await capacityTable(db).get(rowId(projectId, personId)), personId);
    },
    async saveTemplate(projectId, current, template) {
      requireSelf(current.personId);
      if (template && (template.weekdays.length !== 7 || template.weekdays.some((m) => m !== null && (!Number.isInteger(m) || m < 0 || m > 1440)))) {
        throw new RepositoryError("invalid", "weekdays");
      }
      return projectWrite(db, projectId, [capacityTable(db)], async (emit) => {
        const id = rowId(projectId, current.personId);
        const stored = await capacityTable(db).get(id);
        // Without a row the revision is the virtual 1; the first save writes 2 so two tabs that both saw 1 cannot both win.
        if ((stored?.rev ?? 1) !== current.revision) throw staleRow("capacity", id);
        const body = { template: template ? structuredClone(template) : null };
        const saved = stored
          ? await updateRow(capacityTable(db), { ...stored, ...body }, ctx, "projectCapacity", emit, { expectedRev: current.revision, what: "capacity" })
          : await createRow(capacityTable(db), { id, projectId, personId: current.personId, ...body, rev: 2, updatedAt: ctx.clock() }, "projectCapacity", emit);
        return toCapacity(saved, current.personId);
      });
    },
    async effective(projectId, personId, range) {
      await requireReadableProject(db, projectId);
      requireSelf(personId);
      return effectiveDays(db, projectId, range);
    },
  };
}

export function createLocalWorkloadRepository(db: LocalDb): WorkloadRepository {
  const member = async (projectId: string) => {
    const project = await requireReadableProject(db, projectId);
    return { person: await localPerson(db), capacity: (project as { capacityHours?: number | null }).capacityHours ?? null };
  };
  return {
    async week(projectId) {
      const who = await member(projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      return [{ person: who.person, hours: openEstimateHours(tasks, workflow, who.person.id), capacity: who.capacity }];
    },
    async byWeek(projectId, { from, weeks }) {
      const who = await member(projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      return computeWorkloadGrid({ periods: weekPeriods(from, weeks), unit: "week", tasks, workflow, member: who });
    },
    async byPeriod(projectId, { from, unit, count, calendar }) {
      const who = await member(projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      return computeWorkloadGrid({ periods: workloadPeriods(from, unit, count, calendar), unit, tasks, workflow, member: who });
    },
  };
}

