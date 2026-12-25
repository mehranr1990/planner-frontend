// P16 lane A (Projects core) owns this file. Pure constant: imported by db/migrations/v11.ts, so no runtime imports.
// Tables are P16-unshipped until the owner accepts P16; lane A may still edit these index strings.
export const PROJECT_CORE_STORES: Record<string, string> = {
  // One row per local Project (soft delete via deletedAt; rows stay for the 7-day recovery window).
  projects: "id, status, updatedAt, key, openedAt",
  // The published workflow of a Project (one row per Project, keyed by projectId).
  projectWorkflows: "projectId, updatedAt",
  // The open draft of the next workflow version (zero or one row per Project).
  projectWorkflowDrafts: "projectId, updatedAt",
  // Custom field definitions (Settings > Fields).
  projectFields: "id, projectId, [projectId+position]",
  // Projects held because they became collaborative (P18 must consult this table before draining the outbox).
  projectHolds: "projectId, since",
};
