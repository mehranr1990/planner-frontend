import type { MilestoneRow as MilestoneRowDto, PhaseRow as PhaseRowDto, ProjectMilestone, ProjectPhase, ProjectWorkflow } from "@/data/project-domain";
import { compareMilestoneDue } from "@/data/project-domain";
import type { MilestoneRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { logProjectActivityInTx, PROJECT_ACTIVITY_TABLES } from "./activity";
import { createRow, deleteRow, getOwned, projectWrite, requireText, stamp, updateRow } from "./common";
import { computeMilestoneRows, computePhaseRows, isTaskOpen } from "./compute";
import { goalsTable, milestonesTable, phasesTable, risksTable, type MilestoneRow, type PhaseRow } from "./rows";
import { readWork, requireReadableProject, sourceTables, readProjectTasks, readWorkflow, type SourceTask } from "./task-source";

const sortPhases = (rows: PhaseRow[]) => rows.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));

function milestoneDto(row: MilestoneRow, tasks: readonly SourceTask[], workflow: ProjectWorkflow): ProjectMilestone {
  const linked = tasks.filter(({ task }) => task.milestoneId === row.id);
  return {
    id: row.id,
    title: row.title,
    due: row.due,
    phaseId: row.phaseId,
    done: row.done,
    tasksLeft: linked.filter(({ task }) => isTaskOpen(task, workflow)).length,
    revision: row.rev,
  };
}

function phaseDto(row: PhaseRow, tasks: readonly SourceTask[], workflow: ProjectWorkflow): ProjectPhase {
  return computePhaseRows([row], tasks.map((item) => item.task), workflow)[0]!.phase;
}

const checkDates = (start: string | null, end: string | null) => {
  if (start && end && end < start) throw new RepositoryError("invalid", "End is before start");
};

export function createLocalMilestoneRepository(db: LocalDb, ctx: LocalRepoContext): MilestoneRepository {
  // Tables every write lists: the gate's `projects`, tasks/workflow (read-only participants), phases and milestones.
  const writeTables = () => [phasesTable(db), milestonesTable(db), goalsTable(db), ...sourceTables(db), ...PROJECT_ACTIVITY_TABLES(db)];

  const readMilestones = async (projectId: string): Promise<MilestoneRow[]> =>
    (await milestonesTable(db).where("projectId").equals(projectId).toArray()).sort(
      (a, b) => compareMilestoneDue(a, b) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
    );

  return {
    async listPhases(projectId) {
      await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const rows = sortPhases(await phasesTable(db).where("projectId").equals(projectId).toArray());
      return rows.map((row) => phaseDto(row, tasks, workflow));
    },
    async listMilestones(projectId) {
      await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      return (await readMilestones(projectId)).map((row) => milestoneDto(row, tasks, workflow));
    },
    async phaseRows(projectId): Promise<readonly PhaseRowDto[]> {
      await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const rows = sortPhases(await phasesTable(db).where("projectId").equals(projectId).toArray());
      return computePhaseRows(rows, tasks.map((item) => item.task), workflow);
    },
    async milestoneRows(projectId): Promise<readonly MilestoneRowDto[]> {
      await requireReadableProject(db, projectId);
      const { tasks, workflow } = await readWork(db, projectId);
      const milestones = (await readMilestones(projectId)).map((row) => milestoneDto(row, tasks, workflow));
      const risks = (await risksTable(db).where("projectId").equals(projectId).toArray()).map((risk) => ({
        open: risk.status !== "closed",
        milestoneId: risk.milestoneId,
        severity: risk.severity,
      }));
      return computeMilestoneRows({ milestones, tasks: tasks.map((item) => item.task), workflow, risks, today: ctx.today() });
    },

    reorderPhases(projectId, phaseIds) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const rows = sortPhases(await phasesTable(db).where("projectId").equals(projectId).toArray());
        if (phaseIds.length !== rows.length || new Set(phaseIds).size !== rows.length || !rows.every((row) => phaseIds.includes(row.id))) {
          throw new RepositoryError("invalid", "Order must list every phase");
        }
        const byId = new Map(rows.map((row) => [row.id, row]));
        const tasks = await readProjectTasks(db, projectId);
        const workflow = await readWorkflow(db, projectId);
        const out: ProjectPhase[] = [];
        for (const [position, id] of phaseIds.entries()) {
          const row = byId.get(id)!;
          // Only a phase whose place changed is written (one update op each, with its own baseRev).
          const saved = row.position === position ? row : await updateRow(phasesTable(db), { ...row, position }, ctx, "projectPhase", emit, { what: "phase" });
          out.push(phaseDto(saved, tasks, workflow));
        }
        return out;
      });
    },

    updateMilestone(projectId, milestoneId, patch, revision) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const before = await getOwned(milestonesTable(db), projectId, milestoneId, "milestone");
        if (before.rev !== revision) throw new RepositoryError("conflict", `Milestone ${milestoneId} changed`);
        const next: MilestoneRow = { ...before };
        if (patch.title !== undefined) next.title = requireText(patch.title, "Title");
        if (patch.due !== undefined) next.due = patch.due;
        if (patch.done !== undefined) next.done = patch.done;
        const saved = await updateRow(milestonesTable(db), next, ctx, "projectMilestone", emit, { expectedRev: revision, what: "milestone" });
        // A reached milestone is a real event; one without a target day cannot be stated by the activity line, so it is not logged.
        if (!before.done && saved.done && saved.due) await logProjectActivityInTx(db, ctx, projectId, { kind: "milestone", title: saved.title, due: saved.due }, emit);
        return milestoneDto(saved, await readProjectTasks(db, projectId), await readWorkflow(db, projectId));
      });
    },

    createPhase(projectId, input) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const name = requireText(input.name, "Name");
        checkDates(input.start, input.end);
        const rows = await phasesTable(db).where("projectId").equals(projectId).toArray();
        const position = rows.length ? Math.max(...rows.map((row) => row.position)) + 1 : 0;
        const row = await createRow(phasesTable(db), { id: ctx.newId(), projectId, name, start: input.start, end: input.end, position, ...stamp(ctx) }, "projectPhase", emit);
        return phaseDto(row, await readProjectTasks(db, projectId), await readWorkflow(db, projectId));
      });
    },

    updatePhase(projectId, phaseId, patch) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const before = await getOwned(phasesTable(db), projectId, phaseId, "phase");
        const next: PhaseRow = { ...before };
        if (patch.name !== undefined) next.name = requireText(patch.name, "Name");
        if (patch.start !== undefined) next.start = patch.start;
        if (patch.end !== undefined) next.end = patch.end;
        checkDates(next.start, next.end);
        const saved = await updateRow(phasesTable(db), next, ctx, "projectPhase", emit, { expectedRev: before.rev, what: "phase" });
        return phaseDto(saved, await readProjectTasks(db, projectId), await readWorkflow(db, projectId));
      });
    },

    deletePhase(projectId, phaseId) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const row = await getOwned(phasesTable(db), projectId, phaseId, "phase");
        const tasks = await readProjectTasks(db, projectId);
        const milestones = await milestonesTable(db).where("projectId").equals(projectId).toArray();
        if (tasks.some(({ task }) => task.phaseId === phaseId) || milestones.some((milestone) => milestone.phaseId === phaseId)) {
          throw new RepositoryError("conflict", "in-use");
        }
        await deleteRow(db, phasesTable(db), row, ctx, "projectPhase", emit);
      });
    },

    createMilestone(projectId, input) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const title = requireText(input.title, "Title");
        if (input.phaseId !== null) await getOwned(phasesTable(db), projectId, input.phaseId, "phase");
        const row = await createRow(
          milestonesTable(db),
          { id: ctx.newId(), projectId, title, due: input.due, phaseId: input.phaseId, done: false, ...stamp(ctx) },
          "projectMilestone",
          emit,
        );
        return milestoneDto(row, await readProjectTasks(db, projectId), await readWorkflow(db, projectId));
      });
    },

    deleteMilestone(projectId, milestoneId) {
      return projectWrite(db, projectId, writeTables(), async (emit) => {
        const row = await getOwned(milestonesTable(db), projectId, milestoneId, "milestone");
        const tasks = await readProjectTasks(db, projectId);
        const goals = await goalsTable(db).where("milestoneId").equals(milestoneId).toArray();
        if (tasks.some(({ task }) => task.milestoneId === milestoneId) || goals.length > 0) throw new RepositoryError("conflict", "in-use");
        await deleteRow(db, milestonesTable(db), row, ctx, "projectMilestone", emit);
      });
    },
  };
}
