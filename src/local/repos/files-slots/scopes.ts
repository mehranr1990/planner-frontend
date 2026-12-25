import type { Table } from "dexie";
import { RepositoryError } from "@/data/repositories";
import type { LocalDb } from "../../db";
import type { OwnerScope } from "../../files/file-store";
import { assertProjectWritable } from "../projects/shared";

/** A Project library scope: every write re-checks the Project gate inside its own transaction. */
export const projectScope = (db: LocalDb, projectId: string): OwnerScope => ({
  ownerType: "project",
  ownerId: projectId,
  gate: async () => {
    await assertProjectWritable(db, projectId);
  },
  gateTables: (d) => [d.table("projects")],
});

/**
 * A task scope: Personal tasks live in `tasks`, individual-Project tasks in `projectTasks` (+ the Project gate).
 * The owner is resolved with a read first, then the gate re-checks it inside the write transaction.
 */
export async function taskScope(db: LocalDb, taskId: string): Promise<OwnerScope> {
  const personal = await db.table("tasks").get(taskId);
  if (personal) {
    return {
      ownerType: "task",
      ownerId: taskId,
      gate: async () => {
        if (!(await db.table("tasks").get(taskId))) throw new RepositoryError("not-found", `No task ${taskId}`);
      },
      gateTables: (d): Table[] => [d.table("tasks")],
    };
  }
  const projectTask = (await db.table("projectTasks").get(taskId)) as { projectId?: string } | undefined;
  const projectId = projectTask?.projectId;
  if (!projectId) throw new RepositoryError("not-found", `No task ${taskId}`);
  return {
    ownerType: "task",
    ownerId: taskId,
    gate: async () => {
      await assertProjectWritable(db, projectId);
      if (!(await db.table("projectTasks").get(taskId))) throw new RepositoryError("not-found", `No task ${taskId}`);
    },
    gateTables: (d): Table[] => [d.table("projects"), d.table("projectTasks")],
  };
}
