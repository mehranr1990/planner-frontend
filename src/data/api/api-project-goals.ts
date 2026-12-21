import { newIdempotencyKey, type ApiClient } from "@/api/client";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { ProjectGoal, ProjectGoalsRepository } from "../personal-services";
import { RepositoryError } from "../repositories";
import { conflictAware } from "./api-project-shared";
import { invalid, mapErrors, pageAll, retryOnConflict, revisionTag } from "./api-shared";

/*
 * FND-6 · Project goals over /projects/{id}/goals: create, read, edit (status, manual progress 0–100 with
 * up to 6 decimals), and the milestone association. Progress is the server's `manualProgress`; nothing is
 * derived here. Linking a task to a goal is P04 and not done here.
 */

type ApiGoal = { id: string; title: string; horizon: "SHORT_TERM" | "LONG_TERM"; description: string | null; status: ProjectGoal["status"]; revision: number; manualProgress: string };

export function createApiProjectGoals(client: ApiClient): ProjectGoalsRepository {
  const goalOf = async (projectId: string, goalId: string): Promise<ProjectGoal> => {
    const [{ data }, { data: link }] = await Promise.all([
      client.request("get", "/api/v1/projects/{id}/goals/{goalId}", { path: { id: projectId, goalId } }),
      client.request("get", "/api/v1/projects/{id}/goals/{goalId}/association", { path: { id: projectId, goalId } }).catch(() => ({ data: { milestoneId: null } })),
    ]);
    return toGoal(data as ApiGoal, link.milestoneId ?? null);
  };
  const toGoal = (goal: ApiGoal, milestoneId: string | null): ProjectGoal => ({ id: goal.id, title: goal.title, horizon: goal.horizon, description: goal.description, status: goal.status, progress: Number(goal.manualProgress), milestoneId });
  return {
    list: (projectId) =>
      mapErrors(async () => {
        const rows = await pageAll(async (after) => (await client.request("get", "/api/v1/projects/{id}/goals", { path: { id: projectId }, query: { limit: 100, after } })).data);
        return Promise.all(rows.map((row) => goalOf(projectId, row.id)));
      }),

    create: (projectId, input) =>
      mapErrors(async () => {
        const title = input.title.trim();
        if (!title || title.length > 300) invalid("A goal needs a title (up to 300 characters)");
        const { data } = await client.request("post", "/api/v1/projects/{id}/goals", {
          path: { id: projectId },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { id: crypto.randomUUID(), title, horizon: input.horizon, description: input.description.trim() || null, milestoneId: input.milestoneId, timezone: getPlannerTimeZone() },
        });
        return goalOf(projectId, data.id);
      }),

    update: (projectId, goalId, patch) =>
      mapErrors(async () => {
        if (patch.progress !== undefined && !(patch.progress >= 0 && patch.progress <= 100)) invalid("Progress is 0–100");
        const read = async () => (await client.request("get", "/api/v1/projects/{id}/goals/{goalId}", { path: { id: projectId, goalId } })).data;
        let current = await read();
        const body = {
          ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.progress !== undefined ? { manualProgress: patch.progress.toFixed(6).replace(/\.?0+$/, "") || "0" } : {}),
        };
        const send = () =>
          client.request("patch", "/api/v1/projects/{id}/goals/{goalId}", { path: { id: projectId, goalId }, header: { "If-Match": revisionTag(current.revision), "Idempotency-Key": newIdempotencyKey() }, body });
        await conflictAware(() => retryOnConflict(send, async () => (current = await read())));
        return goalOf(projectId, goalId);
      }),

    setMilestone: (projectId, goalId, milestoneId) =>
      mapErrors(async () => {
        const read = async () => (await client.request("get", "/api/v1/projects/{id}/goals/{goalId}/association", { path: { id: projectId, goalId } })).data;
        let current = await read();
        const send = () => client.request("put", "/api/v1/projects/{id}/goals/{goalId}/association", { path: { id: projectId, goalId }, header: { "If-Match": revisionTag(current.revision) }, body: { milestoneId } });
        await conflictAware(() => retryOnConflict(send, async () => (current = await read())));
      }),
  };
}

export const noGoals = () => new RepositoryError("unsupported", "Project goals are not available in demo mode");
