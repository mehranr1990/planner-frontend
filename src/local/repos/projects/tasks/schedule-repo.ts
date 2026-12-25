import type { AssigneeOverlap, ScheduleGraph, ScheduleItem } from "@/data/project-domain";
import type { ScheduleRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import { LocalUnavailableError } from "../../errors";
import { LOCAL_PERSON } from "../core/rows";
import { atomic, isDoneStatus, readableScope, writableScope, type Kit } from "./kit";
import { addLinkInTx, liveLinks, removeLinkInTx, toScheduleLink, updateLinkInTx } from "./links";
import { followOtherParts, type ProjectionWrites } from "./projection";
import { depRows, taskRows, type ProjectTaskRow } from "./rows";
import { computeCriticalPath, computePreview, defaultTaskStart } from "./schedule-math";
import { patched, writeChanged } from "./tasks-repo";

/*
 * ScheduleRepository over Dexie (behaviour: mock-project-schedule.ts). Dated tasks (+ milestones, read from lane C's
 * `projectMilestones` through `extras.milestones` or directly), links from `projectTaskDeps`, an explicit preview, and ONE
 * all-or-nothing apply with expected revisions (stale -> "conflict"). A task move writes `due` + `start`; the projection follows
 * (deadline, and date while it was not rescheduled in Personal) in the same transaction.
 */

export interface MilestoneNode {
  id: string;
  title: string;
  due: string;
  rev: number;
}

/** Dated milestones of the Project: the hook, else lane C's table (documented row shape, read-only). */
export async function milestonesOf(kit: Kit, projectId: string): Promise<readonly MilestoneNode[]> {
  if (kit.extras.milestones) return kit.extras.milestones(kit.db, projectId);
  const table = kit.db.tables.find((candidate) => candidate.name === "projectMilestones");
  if (!table) return [];
  const rows = (await table.where("projectId").equals(projectId).toArray()) as { id: string; title: string; due: string | null; rev: number }[];
  return rows.flatMap((row) => (row.due ? [{ id: row.id, title: row.title, due: row.due, rev: row.rev }] : []));
}

const startOf = (row: Pick<ProjectTaskRow, "start" | "due" | "estimateHours">): string | null => row.start ?? defaultTaskStart(row);

async function graphOf(kit: Kit, projectId: string): Promise<ScheduleGraph> {
  const [rows, milestones] = await Promise.all([taskRows(kit.db).where("projectId").equals(projectId).toArray(), milestonesOf(kit, projectId)]);
  const items: ScheduleItem[] = [
    ...rows.filter((row) => row.due !== null).sort((a, b) => a.order - b.order).map((row): ScheduleItem => ({ id: row.id, kind: "task", title: row.title, start: startOf(row)!, end: row.due!, revision: row.rev })),
    ...milestones.map((milestone): ScheduleItem => ({ id: milestone.id, kind: "milestone", title: milestone.title, start: milestone.due, end: milestone.due, revision: milestone.rev })),
  ];
  const ids = new Set(items.map((item) => item.id));
  const links = (await liveLinks(kit, projectId, (id) => milestones.some((milestone) => milestone.id === id)))
    .filter((link) => ids.has(link.predecessorId) && ids.has(link.successorId))
    .map(toScheduleLink);
  return { items, links };
}

export function createScheduleRepository(kit: Kit): ScheduleRepository {
  const { db, ctx } = kit;
  const linkRow = async (projectId: string, linkId: string) => {
    const row = await depRows(db).get(linkId);
    if (!row || row.projectId !== projectId) throw new RepositoryError("not-found", `No link ${linkId}`);
    return row;
  };

  return {
    async graph(projectId) {
      await readableScope(db, projectId);
      return graphOf(kit, projectId);
    },

    async criticalPath(projectId) {
      await readableScope(db, projectId);
      return computeCriticalPath(await graphOf(kit, projectId));
    },

    async preview(projectId, change, mode) {
      await readableScope(db, projectId);
      return computePreview(await graphOf(kit, projectId), change, mode);
    },

    async addLink(projectId, input) {
      return atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        const milestones = new Set((await milestonesOf(kit, projectId)).map((milestone) => milestone.id));
        return toScheduleLink(await addLinkInTx(kit, projectId, input, (id) => milestones.has(id), emit));
      });
    },

    async updateLink(projectId, linkId, patch) {
      return atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        return toScheduleLink(await updateLinkInTx(kit, await linkRow(projectId, linkId), patch, emit));
      });
    },

    async removeLink(projectId, linkId) {
      await atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        await removeLinkInTx(kit, await linkRow(projectId, linkId), emit);
      });
    },

    async overlaps(projectId): Promise<readonly AssigneeOverlap[]> {
      const scope = await readableScope(db, projectId);
      const rows = (await taskRows(db).where("projectId").equals(projectId).toArray()).filter((row) => row.due !== null && !isDoneStatus(scope.workflow, row.statusId));
      // Local mode has one person: every open dated task is theirs.
      const ids = new Set<string>();
      let pairs = 0;
      rows.forEach((a, index) =>
        rows.slice(index + 1).forEach((b) => {
          if (startOf(a)! <= b.due! && startOf(b)! <= a.due!) {
            pairs += 1;
            ids.add(a.id);
            ids.add(b.id);
          }
        }),
      );
      return pairs > 0 ? [{ person: structuredClone(LOCAL_PERSON), taskIds: [...ids], pairs }] : [];
    },

    async apply(projectId, moves) {
      if (moves.length === 0) return;
      await atomic(kit, async (emit) => {
        const scope = await writableScope(db, projectId);
        const milestones = new Map((await milestonesOf(kit, projectId)).map((milestone) => [milestone.id, milestone]));
        const writes: ProjectionWrites = { changes: [] };
        for (const move of moves) {
          if (move.to.start > move.to.end && move.kind === "task") throw new RepositoryError("invalid", "The start day is after the due day");
          if (move.kind === "milestone") {
            const milestone = milestones.get(move.id);
            if (!milestone) throw new RepositoryError("not-found", `No milestone ${move.id}`);
            if (!kit.extras.moveMilestone) throw new LocalUnavailableError("project-milestone-schedule");
            await kit.extras.moveMilestone(db, ctx, projectId, move.id, move.to.end, move.revision, emit);
            continue;
          }
          const before = await taskRows(db).get(move.id);
          if (!before || before.projectId !== projectId) throw new RepositoryError("not-found", `No task ${move.id}`);
          if (before.rev !== move.revision) throw new RepositoryError("conflict", `${move.id} changed`);
          const after = patched(kit, scope, before, { due: move.to.end, start: move.to.start }, {});
          if (after) await writeChanged(kit, scope, before, after, emit, writes);
        }
        await followOtherParts(kit, writes, ctx.clock(), emit);
      });
    },
  };
}
