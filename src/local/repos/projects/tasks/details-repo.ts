import type { ProjectTaskActivity, ProjectTaskDetail, TaskComment } from "@/data/project-domain";
import type { CommentRepository, DependencyRepository, TaskDetailRepository } from "@/data/project-repositories";
import { RepositoryError } from "@/data/repositories";
import { LocalUnavailableError } from "../../errors";
import { LOCAL_PERSON } from "../core/rows";
import { toTasks } from "./derive";
import { atomic, readableScope, writableScope, type Kit } from "./kit";
import { addLinkInTx, removeLinkInTx, toDependency } from "./links";
import { customFieldsOf, loggedHoursOf } from "./work-methods";
import { milestonesOf } from "./schedule-repo";
import { commentRows, depRows, detailRows, detailPayload, taskRows, type ProjectTaskDetailRow, type ProjectTaskRow } from "./rows";

/*
 * Task detail (PJ-15), comments and dependencies over Dexie (behaviour: mock-project-task-detail.ts). Subtasks, comments and links
 * are rows of their own: they never bump the ProjectTask revision (so a held revision stays valid), and the subtask / comment counts
 * on the task are derived on read. Detail rows are created lazily; a task without one has no subtasks and shows in My Calendar.
 */

const COMMENT_MAX = 20_000;

async function taskIn(kit: Kit, projectId: string, taskId: string): Promise<ProjectTaskRow> {
  const row = await taskRows(kit.db).get(taskId);
  if (!row || row.projectId !== projectId) throw new RepositoryError("not-found", `No task ${taskId}`);
  return row;
}

async function buildDetail(kit: Kit, projectId: string, taskId: string): Promise<ProjectTaskDetail> {
  const { db } = kit;
  const scope = await readableScope(db, projectId);
  const row = await taskIn(kit, projectId, taskId);
  const [task] = await toTasks(db, projectId, [row], scope.writable);
  const [detail, comments, links, milestones] = await Promise.all([
    detailRows(db).get(taskId),
    commentRows(db).where("taskId").equals(taskId).toArray(),
    depRows(db).where("successorId").equals(taskId).toArray(),
    milestonesOf(kit, projectId),
  ]);
  const titles = new Map<string, string>(milestones.map((milestone) => [milestone.id, milestone.title]));
  const dependencies = [];
  for (const link of links) {
    const predecessor = await taskRows(db).get(link.predecessorId);
    if (!predecessor && !titles.has(link.predecessorId)) continue; // deleted (kept for Undo) or unknown item
    dependencies.push(await toDependency(kit, link, async () => predecessor?.title ?? titles.get(link.predecessorId)));
  }
  const activity: ProjectTaskActivity[] = [
    { id: `${taskId}-created`, at: row.createdAt, actor: LOCAL_PERSON, kind: "created" },
    { id: `${taskId}-status`, at: row.modifiedAt, actor: LOCAL_PERSON, kind: "status", statusId: row.statusId },
  ];
  const [loggedHours, customFields, files] = await Promise.all([
    kit.extras.loggedHours?.(db, projectId, taskId) ?? loggedHoursOf(db, taskId),
    kit.extras.customFields?.(db, projectId, taskId) ?? customFieldsOf(db, projectId, taskId),
    kit.extras.files?.(db, projectId, taskId) ?? Promise.resolve([]),
  ]);
  return {
    task: task!,
    start: row.start,
    section: null,
    customFields: [...customFields],
    loggedHours,
    subtasks: (detail?.subtasks ?? []).map((item) => ({ ...item })),
    dependencies,
    files: [...files],
    activity: activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    comments: comments.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map((comment) => ({ id: comment.id, author: LOCAL_PERSON, at: comment.at, body: comment.body })),
    unreadComments: 0,
    showInCalendar: detail?.showInCalendar ?? true,
  };
}

export function createTaskDetailRepository(kit: Kit): TaskDetailRepository {
  const { db, ctx } = kit;

  /** One transaction: gate, task exists, `mutate` the (lazily created) detail row, store it with its op. */
  async function writeDetail(projectId: string, taskId: string, mutate: (row: ProjectTaskDetailRow) => void): Promise<ProjectTaskDetail> {
    await atomic(kit, async (emit) => {
      await writableScope(db, projectId);
      await taskIn(kit, projectId, taskId);
      const existing = await detailRows(db).get(taskId);
      const next: ProjectTaskDetailRow = existing ? structuredClone(existing) : { id: taskId, projectId, subtasks: [], showInCalendar: true, rev: 0, updatedAt: 0 };
      mutate(next);
      next.rev = (existing?.rev ?? 0) + 1;
      next.updatedAt = ctx.clock();
      await detailRows(db).put(next);
      emit(existing ? { entityType: "projectTaskDetail", entityId: taskId, op: "update", baseRev: existing.rev, payload: detailPayload(next) } : { entityType: "projectTaskDetail", entityId: taskId, op: "create", payload: detailPayload(next) });
    });
    return buildDetail(kit, projectId, taskId);
  }

  const subtask = (row: ProjectTaskDetailRow, id: string) => {
    const found = row.subtasks.find((item) => item.id === id);
    if (!found) throw new RepositoryError("not-found", `No subtask ${id}`);
    return found;
  };

  return {
    get: (projectId, taskId) => buildDetail(kit, projectId, taskId),

    toggleSubtask: (projectId, taskId, subtaskId) =>
      writeDetail(projectId, taskId, (row) => {
        const item = subtask(row, subtaskId);
        item.done = !item.done;
      }),

    addSubtask: async (projectId, taskId, title) => {
      const name = title.trim();
      if (!name) throw new RepositoryError("invalid", "title");
      return writeDetail(projectId, taskId, (row) => void row.subtasks.push({ id: ctx.newId(), title: name, done: false }));
    },

    detachSubtask: (projectId, taskId, subtaskId) =>
      writeDetail(projectId, taskId, (row) => {
        subtask(row, subtaskId);
        row.subtasks = row.subtasks.filter((item) => item.id !== subtaskId);
      }),

    setShowInCalendar: (projectId, taskId, on) =>
      writeDetail(projectId, taskId, (row) => {
        row.showInCalendar = on;
      }),

    async downloadFile(projectId, taskId, fileId) {
      if (!kit.extras.downloadFile) throw new LocalUnavailableError("project-task-files");
      await readableScope(db, projectId);
      await taskIn(kit, projectId, taskId);
      return kit.extras.downloadFile(db, projectId, taskId, fileId);
    },
  };
}

export function createCommentRepository(kit: Kit): CommentRepository {
  const { db, ctx } = kit;
  return {
    async add(projectId, taskId, body): Promise<TaskComment> {
      const text = body.trim();
      if (!text) throw new RepositoryError("invalid", "Empty comment");
      if (text.length > COMMENT_MAX) throw new RepositoryError("invalid", `A comment is at most ${COMMENT_MAX} characters`);
      return atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        await taskIn(kit, projectId, taskId);
        const at = ctx.now();
        const row = { id: ctx.newId(), projectId, taskId, authorId: LOCAL_PERSON.id, at, body: text, versions: [{ revision: 1, body: text, at }], rev: 1, updatedAt: ctx.clock() };
        await commentRows(db).add(row);
        // Private text stays in the row; the op carries identifiers only.
        emit({ entityType: "projectTaskComment", entityId: row.id, op: "create", payload: { id: row.id, projectId, taskId, authorId: row.authorId, at, rev: 1 } });
        return { id: row.id, author: LOCAL_PERSON, at, body: text };
      });
    },
  };
}

export function createDependencyRepository(kit: Kit): DependencyRepository {
  const { db } = kit;
  return {
    async add(projectId, taskId, { predecessorId, type, lagDays }) {
      return atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        const row = await addLinkInTx(kit, projectId, { predecessorId, successorId: taskId, type, lagDays }, () => false, emit);
        const predecessor = await taskRows(db).get(predecessorId);
        return toDependency(kit, row, async () => predecessor?.title);
      });
    },

    async remove(projectId, taskId, dependencyId) {
      await atomic(kit, async (emit) => {
        await writableScope(db, projectId);
        const row = await depRows(db).get(dependencyId);
        if (!row || row.projectId !== projectId || row.successorId !== taskId) throw new RepositoryError("not-found", `No dependency ${dependencyId}`);
        await removeLinkInTx(kit, row, emit);
      });
    },
  };
}
