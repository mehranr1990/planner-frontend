import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import { newIdempotencyKey, type ApiClient } from "@/api/client";
import type { DeletionStatus, RecoverableItem, RecoverableKind, RecoveryRepository } from "../personal-services";
import { RecoveryError } from "../personal-services";
import { pageAll, revisionTag } from "./api-shared";

/*
 * FND-1 · Seven-day recovery (ADR 0069, owner decisions GD-04 / BL-01).
 * The directory is GET /me/recoverable-items (durable, server side, custodian only: another
 * person's deleted content is never listed). Recovery itself is unchanged and re-checked by the
 * server on every call: the job is READ AGAIN right before the proof, so `If-Match` and
 * `generation` are always the live ones (never the directory's possibly stale copy); the proof
 * stays in this call. The browser keeps nothing: no storage, no cache of passwords or proofs.
 */

type Job = { jobId: string; generation: number; revision: number; state: string; recoveryDeadline: string };
type Proof = { jobId: string; generation: number; revision: number; recoveryDeadline: string; proof: string };
type JobKind = Exclude<RecoverableKind, "SOCIAL_ACTIVITY">;

const PAGE = 100;

function map(error: unknown): never {
  if (error instanceof ApiHttpError) {
    if (apiReasonCodes(error).includes("REAUTHENTICATION_FAILED")) throw new RecoveryError("password");
    if (error.status === 401 || error.status === 403) throw new RecoveryError("forbidden");
    if (error.status === 404 || error.status === 410) throw new RecoveryError("ended");
    if (error.status === 409) throw new RecoveryError("changed");
  }
  throw error;
}

export function createApiRecoveryRepository(client: ApiClient): RecoveryRepository {
  const job = async (kind: JobKind, id: string): Promise<Job> => {
    switch (kind) {
      case "PROJECT":
        return (await client.request("get", "/api/v1/projects/{projectId}/lifecycle-job", { path: { projectId: id } })).data;
      case "TEAM":
        return (await client.request("get", "/api/v1/teams/{id}/lifecycle-job", { path: { id } })).data;
      case "COMPANY":
        return (await client.request("get", "/api/v1/companies/{id}/lifecycle-job", { path: { id } })).data;
      case "SOCIAL_GROUP":
        return (await client.request("get", "/api/v1/social-groups/{id}/lifecycle-job", { path: { id } })).data;
      case "CONVERSATION":
        return (await client.request("get", "/api/v1/conversations/{projectId}/lifecycle-job", { path: { projectId: id } })).data;
      case "MEETING":
        return (await client.request("get", "/api/v1/meetings/{projectId}/lifecycle-job", { path: { projectId: id } })).data;
    }
  };

  const proof = async (kind: JobKind, id: string, revision: number, password: string): Promise<Proof> => {
    const header = { "If-Match": revisionTag(revision) };
    const body = { password };
    switch (kind) {
      case "PROJECT":
        return (await client.request("post", "/api/v1/projects/{projectId}/lifecycle-job/recovery-proof", { path: { projectId: id }, header, body })).data;
      case "TEAM":
        return (await client.request("post", "/api/v1/teams/{id}/lifecycle-job/recovery-proof", { path: { id }, header, body })).data;
      case "COMPANY":
        return (await client.request("post", "/api/v1/companies/{id}/lifecycle-job/recovery-proof", { path: { id }, header, body })).data;
      case "SOCIAL_GROUP":
        return (await client.request("post", "/api/v1/social-groups/{id}/lifecycle-job/recovery-proof", { path: { id }, header, body })).data;
      case "CONVERSATION":
        return (await client.request("post", "/api/v1/conversations/{projectId}/lifecycle-job/recovery-proof", { path: { projectId: id }, header, body })).data;
      case "MEETING":
        return (await client.request("post", "/api/v1/meetings/{projectId}/lifecycle-job/recovery-proof", { path: { projectId: id }, header, body })).data;
    }
  };

  const recover = async (kind: JobKind, id: string, given: Proof, password: string): Promise<void> => {
    const header = { "If-Match": revisionTag(given.revision), "X-Deletion-Recovery": given.proof };
    const body = { password, generation: given.generation };
    switch (kind) {
      case "PROJECT":
        await client.request("post", "/api/v1/projects/{projectId}/lifecycle-job/recover", { path: { projectId: id }, header, body });
        return;
      case "TEAM":
        await client.request("post", "/api/v1/teams/{id}/lifecycle-job/recover", { path: { id }, header, body });
        return;
      case "COMPANY":
        await client.request("post", "/api/v1/companies/{id}/lifecycle-job/recover", { path: { id }, header, body });
        return;
      case "SOCIAL_GROUP":
        await client.request("post", "/api/v1/social-groups/{id}/lifecycle-job/recover", { path: { id }, header, body });
        return;
      case "CONVERSATION":
        await client.request("post", "/api/v1/conversations/{projectId}/lifecycle-job/recover", { path: { projectId: id }, header, body });
        return;
      case "MEETING":
        await client.request("post", "/api/v1/meetings/{projectId}/lifecycle-job/recover", { path: { projectId: id }, header, body });
        return;
    }
  };

  const list = async (): Promise<RecoverableItem[]> => {
    const items = await pageAll(async (after) => (await client.request("get", "/api/v1/me/recoverable-items", { query: { limit: PAGE, after } })).data);
    return items.map((item) => ({ kind: item.kind, id: item.id, title: item.title, state: item.state, recoveryDeadline: item.recoveryDeadline, revision: item.revision }));
  };

  return {
    list: async () => {
      try {
        return await list();
      } catch (error) {
        return map(error);
      }
    },

    // The custodian's own view of a workspace that was just deleted (never a way to read other people's content).
    status: async (kind, id): Promise<DeletionStatus> => {
      try {
        const { data } =
          kind === "PROJECT"
            ? await client.request("get", "/api/v1/projects/{id}/lifecycle", { path: { id } })
            : kind === "TEAM"
              ? await client.request("get", "/api/v1/teams/{id}/status", { path: { id } })
              : await client.request("get", "/api/v1/companies/{id}/status", { path: { id } });
        return { state: data.state, recoveryDeadline: data.recoveryDeadline, jobState: data.jobState };
      } catch (error) {
        return map(error);
      }
    },

    recover: async (item, password) => {
      try {
        if (item.kind === "SOCIAL_ACTIVITY") {
          // Activities are restored (no job): If-Match is the freshly listed revision of the deleted activity.
          const fresh = (await list()).find((entry) => entry.kind === "SOCIAL_ACTIVITY" && entry.id === item.id);
          if (!fresh || Date.parse(fresh.recoveryDeadline) <= Date.now()) throw new RecoveryError("ended");
          await client.request("post", "/api/v1/social-activities/{id}/restore", {
            path: { id: item.id },
            header: { "If-Match": revisionTag(fresh.revision), "Idempotency-Key": newIdempotencyKey() },
            body: {},
          });
          return;
        }
        if (!password) throw new RecoveryError("password");
        const current = await job(item.kind, item.id);
        if (!(current.state === "CLOSING_GRACE" || current.state === "OWNER_EXIT_FROZEN") || Date.parse(current.recoveryDeadline) <= Date.now()) throw new RecoveryError("ended");
        const given = await proof(item.kind, item.id, current.revision, password);
        await recover(item.kind, item.id, given, password);
      } catch (error) {
        if (error instanceof RecoveryError) throw error;
        return map(error);
      }
    },
  };
}
