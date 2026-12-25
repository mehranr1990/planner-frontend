import { RepositoryError } from "@/data/repositories";
import type { ProjectWorkflow } from "@/data/project-domain";
import type { LocalDb } from "../../../db";
import type { ProjectWorkflowRow } from "./rows";

// Reads the Project's workflow inside the caller's transaction (db.table("projectWorkflows") must be in its table list).
export async function readWorkflowInTx(db: LocalDb, projectId: string): Promise<ProjectWorkflow> {
  const row = (await db.table("projectWorkflows").get(projectId)) as ProjectWorkflowRow | undefined;
  if (!row) throw new RepositoryError("not-found", `No workflow for project ${projectId}`);
  return structuredClone(row.workflow);
}
