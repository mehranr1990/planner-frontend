import { newIdempotencyKey, type ApiClient } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { GuestInviteInput, GuestOffer, GuestAccessRepository, GuestRecipientReason } from "../personal-services";
import { RepositoryError } from "../repositories";
import { invalid, isConflict, mapErrors, pageAll, revisionTag } from "./api-shared";

/*
 * FND-3 · Project guest access over the existing resource-grant operations.
 *  - Sender: POST /projects/{id}/resource-invitations (read / update / complete) or, when a comment
 *    or file-read right is chosen, POST /projects/{id}/content-grant-offers. The recipient is named
 *    by e-mail; the SERVER resolves it (there is no lookup in the Client). After authorising the
 *    sender it either creates the real offer or answers 409 with a reviewed reason (not registered /
 *    not verified / not eligible); no offer, proof or link exists for a refused address. The
 *    one-time proof is returned once and only ever shown to the sender as the link to hand over.
 *  - Revoke an offer (If-Match = served revision) or a grant (If-Match = the grant's revision, which
 *    is 1 until it is revoked) and a guest may leave collaboration (If-Match = own revision).
 *  - Recipient: preview (header proof only) → accept / decline with the offer revision.
 *  - GET /projects/{id}/guest-access lists the persisted offers and grants (recipient by name only).
 */

type ApiOffer = { id: string; spaceId: string; target: GuestOffer["target"]; capabilities: string[]; state: GuestOffer["state"]; revision: number; expiresAt: string; grantExpiresAt: string; grantId: string | null };
const toOffer = (offer: ApiOffer): GuestOffer => ({ id: offer.id, spaceId: offer.spaceId, target: offer.target, capabilities: offer.capabilities, state: offer.state, revision: offer.revision, expiresAt: offer.expiresAt, grantExpiresAt: offer.grantExpiresAt, grantId: offer.grantId });

const RECIPIENT_REASONS: readonly GuestRecipientReason[] = ["RECIPIENT_NOT_REGISTERED", "RECIPIENT_NOT_VERIFIED", "RECIPIENT_NOT_ELIGIBLE"];
export const recipientReasonOf = (error: unknown): GuestRecipientReason | null =>
  error instanceof RepositoryError && error.code === "recipient-unavailable" ? (error.message as GuestRecipientReason) : null;

const RESOURCE_CAPS = new Set(["read", "update", "complete"]);

export function createApiGuestAccess(client: ApiClient): GuestAccessRepository {
  return {
    invite: (projectId, input: GuestInviteInput) =>
      mapErrors(async () => {
        const email = input.email.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("email");
        if (!input.capabilities.includes("read")) invalid("read");
        const base = { id: crypto.randomUUID(), recipientEmail: email, target: input.target, grantExpiresAt: input.grantExpiresAt };
        const header = { "Idempotency-Key": newIdempotencyKey() };
        const content = input.capabilities.some((cap) => !RESOURCE_CAPS.has(cap));
        try {
          const { data } = content
            ? await client.request("post", "/api/v1/projects/{projectId}/content-grant-offers", { path: { projectId }, header, body: { ...base, capabilities: [...input.capabilities] as ("read" | "comment" | "update" | "complete" | "file.read")[] } })
            : await client.request("post", "/api/v1/projects/{id}/resource-invitations", { path: { id: projectId }, header, body: { ...base, capabilities: [...input.capabilities] as ("read" | "update" | "complete")[] } });
          return { offer: toOffer(data.offer as ApiOffer), proof: data.proof };
        } catch (error) {
          // Reviewed, issuer-only reasons; everything else keeps its normal handling.
          const reason = error instanceof ApiHttpError && error.status === 409 ? RECIPIENT_REASONS.find((code) => apiReasonCodes(error).includes(code)) : undefined;
          if (reason) throw new RepositoryError("recipient-unavailable", reason);
          throw error;
        }
      }),

    list: (projectId) =>
      mapErrors(async () => {
        const { data } = await client.request("get", "/api/v1/projects/{id}/guest-access", { path: { id: projectId } });
        return {
          offers: data.offers.map((offer) => ({ ...toOffer(offer as ApiOffer), recipientName: offer.recipientName, createdAt: offer.createdAt })),
          grants: data.grants.map((grant) => ({ id: grant.id, target: grant.target as GuestOffer["target"], capabilities: grant.capabilities, expiresAt: grant.expiresAt, revokedAt: grant.revokedAt, revision: grant.revision, status: grant.status, recipientName: grant.recipientName })),
          truncated: data.truncated,
        };
      }),

    read: (projectId, offerId) => mapErrors(async () => toOffer((await client.request("get", "/api/v1/projects/{id}/resource-invitations/{offerId}", { path: { id: projectId, offerId } })).data as ApiOffer)),

    revokeOffer: (projectId, offerId) =>
      mapErrors(async () => {
        const send = async () => {
          const current = (await client.request("get", "/api/v1/projects/{id}/resource-invitations/{offerId}", { path: { id: projectId, offerId } })).data;
          return client.request("post", "/api/v1/projects/{id}/resource-invitations/{offerId}/revoke", { path: { id: projectId, offerId }, header: { "If-Match": revisionTag(current.revision) }, body: {} });
        };
        try {
          return toOffer((await send()).data as ApiOffer);
        } catch (error) {
          if (!isConflict(error)) throw error;
          return toOffer((await send()).data as ApiOffer);
        }
      }),

    revokeGrant: (projectId, grantId, revision) =>
      mapErrors(async () => {
        try {
          await client.request("post", "/api/v1/projects/{id}/grants/{grantId}/revoke", { path: { id: projectId, grantId }, header: { "If-Match": revisionTag(revision) }, body: {} });
        } catch (error) {
          if (isConflict(error)) throw new RepositoryError("conflict", "Changed elsewhere");
          throw error;
        }
      }),

    // A guest leaves: If-Match is the revision of THEIR OWN admission (found through access/me, then the roster).
    leave: (projectId) =>
      mapErrors(async () => {
        const { data: me } = await client.request("get", "/api/v1/projects/{id}/access/me", { path: { id: projectId } });
        const members = await pageAll<{ id: string; revision: number }>(async (after) => (await client.request("get", "/api/v1/projects/{id}/members", { path: { id: projectId }, query: { limit: 100, after } })).data);
        const mine = members.find((member) => member.id === me.accessId);
        if (!mine) throw new RepositoryError("not-found", "Not found");
        await client.request("post", "/api/v1/projects/{id}/leave-collaboration", { path: { id: projectId }, header: { "If-Match": revisionTag(mine.revision) }, body: {} });
      }),

    preview: (proof) =>
      mapErrors(async () => {
        const { data } = await client.request("get", "/api/v1/resource-invitations/preview", { header: { "X-Invitation-Proof": proof } });
        return { contextLabel: data.contextLabel, expiresAt: data.expiresAt };
      }),

    accept: (offerId, proof, revision) =>
      mapErrors(async () => {
        const { data } = await client.request("post", "/api/v1/resource-invitations/{id}/accept", { path: { id: offerId }, header: { "X-Invitation-Proof": proof, "If-Match": revisionTag(revision) }, body: {} });
        // A guest holding only a task grant does not see the Project in the directory; the grant's scope is the Project.
        const projects = await pageAll<{ id: string; spaceId: string }>(async (after) => (await client.request("get", "/api/v1/projects", { query: { limit: 100, after } })).data);
        const projectId = projects.find((project) => project.spaceId === data.offer.spaceId)?.id ?? data.grant.scopeId ?? null;
        return { projectId, taskId: data.grant.target.kind === "TASK" ? data.grant.target.id : null };
      }),

    decline: (offerId, proof, revision) =>
      mapErrors(async () => {
        await client.request("post", "/api/v1/resource-invitations/{id}/decline", { path: { id: offerId }, header: { "X-Invitation-Proof": proof, "If-Match": revisionTag(revision) }, body: {} });
      }),
  };
}

export const isGone = (error: unknown) => error instanceof ApiHttpError && (error.status === 404 || error.status === 409);
