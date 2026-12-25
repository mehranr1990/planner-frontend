// P16 lane C (milestones, risks, goals, activity, capacity, allocations, reports) owns this file. Pure constant.
// Tables are P16-unshipped until the owner accepts P16; lane C may still edit these index strings.
export const PROJECT_EXTRA_STORES: Record<string, string> = {
  projectPhases: "id, projectId, [projectId+position], updatedAt",
  projectMilestones: "id, projectId, phaseId, updatedAt",
  projectRisks: "id, projectId, [projectId+kind], updatedAt",
  projectRiskHistory: "id, projectId, riskId, at",
  projectRiskComments: "id, projectId, riskId",
  projectGoals: "id, projectId, milestoneId, updatedAt",
  projectActivity: "id, projectId, [projectId+at], at",
  projectCapacity: "id, projectId, updatedAt",
  projectAllocations: "id, projectId, taskId, date",
  projectMemberAssignments: "id, projectId, updatedAt",
};
