import type { CenterNotification } from "@/data/personal-services";
import { messagesHref } from "@/features/messages/paths";
import { companyHref, projectHref, teamHref } from "@/features/navigation/contexts";
import { taskDetailHref } from "@/features/personal/routes";
import { socialHref } from "@/features/social/paths";

/*
 * FND-2 · Where a center item opens. The server's `navigation.path` is an API path, never a UI
 * route, so the UI route is derived from the item's own source and type with the routes the app
 * already has. When the source gives no more than "this workspace" the workspace module is
 * opened; when nothing can be opened (platform notices) the row is shown without a link:
 * never a dead link.
 */
export function centerDestination(item: CenterNotification): string | null {
  const space = item.spaceId;
  switch (item.sourceKind) {
    case "PERSONAL":
      if (item.resourceType === "TASK") return taskDetailHref(item.id);
      if (item.resourceType === "GOAL") return "/personal/goals";
      return "/personal";
    case "PROJECT":
      if (!space) return "/projects";
      return item.resourceType === "TASK_WORKFLOW_APPROVAL" || item.resourceType === "TASK_CHANGE" ? `${projectHref(space)}/tasks` : projectHref(space);
    case "TEAM":
      if (!space) return "/teams";
      if (item.resourceType === "TEAM_TASK_ASSIGNMENT" || item.resourceType === "TASK_ASSIGNMENT" || item.resourceType === "TASK_CHANGE") return teamHref(space, "work");
      return item.resourceType === "GOAL" ? teamHref(space, "goals") : teamHref(space);
    case "COMPANY":
      if (!space) return "/companies";
      if (item.resourceType === "COMPANY_FINANCIAL_APPROVAL") return companyHref(space, "approvals");
      if (item.resourceType === "COMPANY_RESOURCE_REQUEST" || item.resourceType === "COMPANY_RESOURCE_ALLOCATION") return companyHref(space, "resources");
      return companyHref(space);
    case "SOCIAL":
      if (item.resourceType === "SOCIAL_ACTIVITY" || item.resourceType === "SOCIAL_CHECKLIST_ITEM") return socialHref.activity(item.id);
      if (item.resourceType === "SOCIAL_GOAL") return socialHref.home;
      return socialHref.home;
    case "MEETING":
      return messagesHref.meeting(item.contextId);
    case "CONVERSATION":
      return item.communication ? messagesHref.conversation(item.communication.conversationId) : messagesHref.conversation(item.contextId);
    case "PLATFORM":
      return null;
  }
}
