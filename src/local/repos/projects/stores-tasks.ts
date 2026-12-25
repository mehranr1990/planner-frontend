// P16 lane B (ProjectTask + Personal projection) owns this file. Pure constant (see stores-core.ts).
// Tables are P16-unshipped until the owner accepts P16; lane B may still edit these index strings.
export const PROJECT_TASK_STORES: Record<string, string> = {
  projectTasks: "id, projectId, [projectId+statusId], phaseId, milestoneId, updatedAt",
  projectTaskTombstones: "id, projectId, deletedAt",
  projectTaskDetails: "id, projectId",
  projectTaskComments: "id, projectId, taskId",
  projectTaskDeps: "id, projectId, successorId, predecessorId",
  projectImportBatches: "id, projectId",
  projectTaskChecklists: "id, projectId",
  projectTaskWorkLogs: "id, projectId, taskId",
  projectTaskFieldValues: "id, projectId, taskId, fieldId",
};
