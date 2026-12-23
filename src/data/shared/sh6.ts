import { newIdempotencyKey, typedAs } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths as ProjectPaths } from "@/api/generated/openapi-p6-projects";
import { retryOnConflict, revisionTag } from "../api/api-shared";
import type { SharedContext } from "./context";

/*
 * P08 SH-6 (BE-04): channel creation and roster invitations.
 * - POST /conversations with `participantActorIds` (roster actor ids, never account ids; the
 *   server resolves them inside the conversation space and invites them: nobody is added silently).
 * - POST /conversations/{id}/invitations with `actorId` (exclusive with `userId`).
 * The server is the authority: `canCreate` is only a hint from access/me; every refusal is shown.
 * A create or an invite keeps one id + one Idempotency-Key per client operation id, so a retry
 * replays instead of creating a second channel / invitation.
 */

export type Sh6WorkspaceKind = "project" | "team" | "company";
export interface Sh6Source {
  kind: Sh6WorkspaceKind;
  workspaceId: string;
}
export interface Sh6Person {
  /** Space-local roster actor id (what the API takes). */
  actorId: string;
  name: string;
}
export interface Sh6Workspace {
  source: Sh6Source;
  /** Hint only (project role Owner/Admin; Team/Company `conversation.create`); the server re-checks. */
  canCreate: boolean;
  /** Active roster members other than me. */
  roster: Sh6Person[];
}

export type Sh6Refusal = "forbidden" | "not-found" | "invalid" | "conflict" | "already-pending" | "rate-limited" | "unavailable";
/** A refused or failed SH-6 call; `reason` selects the user-visible copy. */
export class Sh6Error extends Error {
  constructor(
    readonly reason: Sh6Refusal,
    readonly retryAfter?: number,
  ) {
    super(reason);
    this.name = "Sh6Error";
  }
}

export interface Sh6CreateInput {
  source: Sh6Source;
  title: string;
  /** Roster actor ids chosen from `workspace().roster`. */
  actorIds: string[];
  /** One client operation: a retry with the same id replays the same create. */
  clientOpId: string;
}
export interface Sh6Invitable {
  /** Roster members not yet in the channel. */
  candidates: Sh6Person[];
  /** Outstanding in-app invitations on the channel (the server names no recipient). */
  pending: number;
}
export interface Sh6Invitation {
  id: string;
  state: string;
}

export interface Sh6Repository {
  workspace(source: Sh6Source): Promise<Sh6Workspace>;
  createChannel(input: Sh6CreateInput): Promise<{ id: string; invited: number }>;
  invitable(conversationId: string, source: Sh6Source): Promise<Sh6Invitable>;
  invite(conversationId: string, actorId: string): Promise<Sh6Invitation>;
}

const WORK_KIND = { project: "PROJECT", team: "TEAM", company: "COMPANY" } as const;
const PAGE = 100;
const ROLE_CAN_CREATE: ReadonlySet<string> = new Set(["OWNER", "ADMIN"]);
const CREATE_CAPABILITY = "conversation.create";

export function toSh6Error(error: unknown): unknown {
  if (!(error instanceof ApiHttpError)) return error;
  if (error.status === 403) return new Sh6Error("forbidden");
  if (error.status === 404) return new Sh6Error("not-found");
  if (error.status === 400 || error.status === 422) return new Sh6Error("invalid");
  if (error.status === 409) return apiReasonCodes(error).includes("INVITATION_ALREADY_PENDING") ? new Sh6Error("already-pending") : new Sh6Error("conflict");
  if (error.status === 429) return new Sh6Error("rate-limited", error.retryAfter);
  if (error.status === 503) return new Sh6Error("unavailable", error.retryAfter);
  return error;
}

export function createApiSh6({ client, api, allPages, work }: SharedContext): Sh6Repository {
  const projects = typedAs<ProjectPaths>(client);
  /** clientOpId → the ids and key of one channel create. */
  const creating = new Map<string, { id: string; key: string }>();
  /** `${conversation}:${actor}` → the ids and key of one pending invitation. */
  const inviting = new Map<string, { id: string; key: string }>();
  const guarded = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw toSh6Error(error);
    }
  };

  const canCreateIn = async (source: Sh6Source): Promise<boolean> => {
    if (source.kind === "project") {
      const { data } = await projects.request("get", "/api/v1/projects/{id}/access/me", { path: { id: source.workspaceId } });
      return data.role !== null && ROLE_CAN_CREATE.has(data.role);
    }
    return Boolean((await work.capabilities(WORK_KIND[source.kind], source.workspaceId))?.includes(CREATE_CAPABILITY));
  };
  const rosterOf = async (source: Sh6Source) => {
    const { me: myActor, members } = await work.roster(WORK_KIND[source.kind], source.workspaceId);
    return members.filter((member) => member.state === "ACTIVE" && member.actorId !== myActor).map((member): Sh6Person => ({ actorId: member.actorId, name: member.displayName ?? "" }));
  };

  return {
    workspace: (source) =>
      guarded(async () => {
        const [canCreate, roster] = await Promise.all([canCreateIn(source), rosterOf(source)]);
        return { source, canCreate, roster };
      }),

    createChannel: (input) =>
      guarded(async () => {
        const title = input.title.trim();
        if (!title || title.length > 200 || new Set(input.actorIds).size !== input.actorIds.length || input.actorIds.length > 49) throw new Sh6Error("invalid");
        const run = creating.get(input.clientOpId) ?? { id: crypto.randomUUID(), key: newIdempotencyKey() };
        creating.set(input.clientOpId, run);
        const { data } = await api.request("post", "/api/v1/conversations", {
          header: { "Idempotency-Key": run.key },
          body: { id: run.id, kind: WORK_KIND[input.source.kind], title, sourceId: input.source.workspaceId, participants: [], participantActorIds: input.actorIds },
        });
        return { id: data.id, invited: input.actorIds.length };
      }),

    invitable: (conversationId, source) =>
      guarded(async () => {
        const [roster, members, sent] = await Promise.all([
          rosterOf(source),
          allPages(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/members", { path: { id: conversationId }, query: { cursor, limit: PAGE } })).data),
          allPages(async (cursor) => (await api.request("get", "/api/v1/conversations/{id}/invitations", { path: { id: conversationId }, query: { cursor, limit: PAGE } })).data),
        ]);
        const inside = new Set(members.filter((member) => member.state === "ACTIVE").map((member) => member.actorId));
        return { candidates: roster.filter((person) => !inside.has(person.actorId)), pending: sent.length };
      }),

    invite: (conversationId, actorId) =>
      guarded(async () => {
        const slot = `${conversationId}:${actorId}`;
        const run = inviting.get(slot) ?? { id: crypto.randomUUID(), key: newIdempotencyKey() };
        inviting.set(slot, run);
        const read = async () => {
          const { data, etag } = await api.request("get", "/api/v1/conversations/{id}", { path: { id: conversationId } });
          return etag ?? revisionTag(data.revision);
        };
        let ifMatch = await read();
        const { data } = await retryOnConflict(
          () =>
            api.request("post", "/api/v1/conversations/{id}/invitations", {
              path: { id: conversationId },
              header: { "If-Match": ifMatch, "Idempotency-Key": run.key },
              body: { id: run.id, actorId },
            }),
          async () => {
            ifMatch = await read();
          },
        );
        inviting.delete(slot);
        return { id: data.id, state: data.state };
      }),
  };
}
