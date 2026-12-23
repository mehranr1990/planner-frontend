import { newIdempotencyKey, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { revisionTag } from "../api/api-shared";
import type { SharedContext } from "./context";

/*
 * P08 SH-4b — agenda history and summary, action-item release, action-item → task conversion.
 *
 * Server facts (Backend meeting-documents / agenda-details services):
 *  - Conversion only exists for a FINAL minutes version. A work-source (Project / Team) meeting needs an
 *    ACTIVE release made by an organiser first (`ACTION_RELEASE_REQUIRED`, 403) and the caller needs `task.create`
 *    in the source workspace; the server creates the task itself (no taskId) in the meeting's own source
 *    workspace and links it. Conversion is idempotent: an existing link is returned, never a second task.
 *  - The public API strips domain 403 / 409 reasons, so a refusal is shown as "refused" plus what the client knows.
 *  - Nothing here fabricates state: history / summary / release come only from the server.
 */

type Data<P extends keyof paths, M extends "get" | "post" | "patch"> = ResponseDataIn<paths, P, M>;
type ApiHistory = Data<"/api/v1/meetings/{id}/agenda/{entryId}/history", "get">;
type ApiSummary = Data<"/api/v1/meetings/{id}/agenda-summary", "get">;
type ApiRelease = Data<"/api/v1/meetings/{id}/actions/{actionId}/release", "get">;
type ApiTaskLink = Data<"/api/v1/meetings/{id}/actions/{actionId}/tasks", "get">["items"][number];

const PAGE = 100;

export type Sh4bErrorKind = "forbidden" | "not-found" | "conflict" | "invalid" | "rate-limited" | "unavailable" | "unknown";

/** A refusal or failure with what the transport knows; the UI maps `kind` / `reason` to copy. */
export class Sh4bError extends Error {
  constructor(
    readonly kind: Sh4bErrorKind,
    /** Client-side guard reasons (`not-released`, `destination-no-create`, …) or public API reason codes. */
    readonly reason: string = kind,
    readonly retryAfter?: number,
  ) {
    super(reason);
    this.name = "Sh4bError";
  }
}

export function toSh4bError(error: unknown): Sh4bError {
  if (error instanceof Sh4bError) return error;
  if (error instanceof ApiHttpError) {
    const reason = apiReasonCodes(error)[0] ?? `HTTP ${error.status}`;
    if (error.status === 403) return new Sh4bError("forbidden", reason);
    if (error.status === 404) return new Sh4bError("not-found", reason);
    if (error.status === 409) return new Sh4bError("conflict", reason);
    if (error.status === 400 || error.status === 422) return new Sh4bError("invalid", reason);
    if (error.status === 429) return new Sh4bError("rate-limited", reason, error.retryAfter);
    if (error.status === 503) return new Sh4bError("unavailable", reason, error.retryAfter);
  }
  return new Sh4bError("unknown", error instanceof Error ? error.message : "unknown");
}

const guarded = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (error) {
    throw toSh4bError(error);
  }
};

export interface AgendaHistoryRow {
  id: string;
  entryId: string;
  revision: number;
  plannedMinutes: number | null;
  completed: boolean;
  completedAt: string | null;
  notes: string;
  /** The editor's display name from the meeting roster; null when the server names nobody or the member is no longer listed. */
  updatedBy: string | null;
  /** The server's member id of the editor (null when none is recorded). */
  updatedByMemberId: string | null;
  updatedAt: string | null;
}
export interface AgendaHistoryPage {
  items: AgendaHistoryRow[];
  nextCursor: string | null;
  hasMore: boolean;
}
export interface AgendaSummary {
  totalPlannedMinutes: number;
  meetingMinutes: number | null;
  exceedsMeetingLength: boolean;
}
export interface ActionRelease {
  actionId: string;
  active: boolean;
  revision: number;
}

/** Where a conversion creates the task: the meeting's own source workspace (the server never takes another). */
export interface ConversionDestination {
  kind: "project" | "team" | "company" | "personal";
  workspaceId: string | null;
  name: string;
  /** Destination `task.create` hint from the workspace's own access/me; null = could not be established. */
  canCreateTasks: boolean | null;
  /** Why `canCreateTasks` is false / null. */
  blocked: "company-no-tasks" | "not-admitted" | "no-create" | "unreadable" | "personal" | null;
}

export interface ActionTaskLink {
  linkId: string;
  personal: boolean;
  /** Null when the link exists but the task is not readable by me (never invented). */
  task: { id: string; revision: number } | null;
}

export type ConvertStatus = "converted" | "already" | "failed" | "not-attempted";
export interface ConvertResult {
  actionId: string;
  status: ConvertStatus;
  link: ActionTaskLink | null;
  error: Sh4bError | null;
}

export interface Sh4bRepository {
  agendaHistory(meetingId: string, entryId: string, cursor?: string): Promise<AgendaHistoryPage>;
  agendaSummary(meetingId: string): Promise<AgendaSummary>;
  releaseState(meetingId: string, actionId: string): Promise<ActionRelease>;
  /** If-Match from the revision just read; a 409 is reported (kind "conflict"), the caller re-reads. */
  setRelease(meetingId: string, actionId: string, active: boolean, revision: number): Promise<ActionRelease>;
  destination(meetingId: string): Promise<ConversionDestination>;
  taskLinks(meetingId: string, actionId: string): Promise<ActionTaskLink[]>;
  /** Converts the items one by one with per-item results; never re-creates an already converted item. */
  convert(meetingId: string, actionIds: readonly string[]): Promise<ConvertResult[]>;
}

/** Stable per item: the same key on every retry, so the server answers with the original link. */
export const conversionKey = (meetingId: string, actionId: string) => `sh4b-convert:${meetingId}:${actionId}`;

const linkOf = (row: ApiTaskLink): ActionTaskLink => ({ linkId: row.id, personal: row.personal, task: row.task ? { id: row.task.id, revision: row.task.revision } : null });

export function createApiSh4b({ api, allPages, workspaceName, work }: SharedContext): Sh4bRepository {
  const members = (meetingId: string) =>
    allPages(async (cursor) => (await api.request("get", "/api/v1/meetings/{id}/members", { path: { id: meetingId }, query: { cursor, limit: PAGE } })).data);

  const readLinks = async (meetingId: string, actionId: string): Promise<ActionTaskLink[]> => {
    const rows = await allPages(async (cursor) => (await api.request("get", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meetingId, actionId }, query: { cursor, limit: PAGE } })).data);
    return rows.map(linkOf);
  };
  const readRelease = async (meetingId: string, actionId: string): Promise<ActionRelease> => {
    const data: ApiRelease = (await api.request("get", "/api/v1/meetings/{id}/actions/{actionId}/release", { path: { id: meetingId, actionId } })).data;
    return { actionId: data.actionId, active: data.active, revision: data.revision };
  };
  const readDestination = async (meetingId: string): Promise<ConversionDestination> => {
    // The meeting must be readable by me first (a non-participant is refused here, before anything else).
    await api.request("get", "/api/v1/meetings/{id}/access/me", { path: { id: meetingId } });
    const { kind, sourceId } = (await api.request("get", "/api/v1/meetings/{id}", { path: { id: meetingId } })).data;
    if (kind === "INDEPENDENT" || !sourceId) return { kind: "personal", workspaceId: null, name: "", canCreateTasks: false, blocked: "personal" };
    const workKind = kind as "PROJECT" | "TEAM" | "COMPANY";
    const lower = workKind.toLowerCase() as "project" | "team" | "company";
    const name = await workspaceName(workKind, sourceId).catch(() => "");
    if (workKind === "COMPANY") return { kind: lower, workspaceId: sourceId, name, canCreateTasks: false, blocked: "company-no-tasks" };
    let caps: readonly string[] | null;
    try {
      caps = await work.capabilities(workKind, sourceId);
    } catch {
      return { kind: lower, workspaceId: sourceId, name, canCreateTasks: null, blocked: "unreadable" };
    }
    if (caps === null) return { kind: lower, workspaceId: sourceId, name, canCreateTasks: false, blocked: "not-admitted" };
    const canCreate = caps.includes("task.create");
    return { kind: lower, workspaceId: sourceId, name, canCreateTasks: canCreate, blocked: canCreate ? null : "no-create" };
  };

  const convertOne = async (meetingId: string, actionId: string): Promise<ConvertResult> => {
    try {
      // Already linked → never POST again (the server would also return the same link, but no request is needed).
      const existing = (await readLinks(meetingId, actionId)).find((link) => !link.personal);
      if (existing) return { actionId, status: "already", link: existing, error: null };
      const release = await readRelease(meetingId, actionId);
      if (!release.active) throw new Sh4bError("forbidden", "not-released");
      const { data } = await api.request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", {
        path: { id: meetingId, actionId },
        header: { "Idempotency-Key": conversionKey(meetingId, actionId) },
        body: {},
      });
      return { actionId, status: "converted", link: { linkId: data.id, personal: data.personal, task: data.task ? { id: data.task.id, revision: data.task.revision } : null }, error: null };
    } catch (error) {
      return { actionId, status: "failed", link: null, error: toSh4bError(error) };
    }
  };

  return {
    agendaHistory: (meetingId, entryId, cursor) =>
      guarded(async () => {
        const [page, roster] = await Promise.all([
          api.request("get", "/api/v1/meetings/{id}/agenda/{entryId}/history", { path: { id: meetingId, entryId }, query: { cursor, limit: 50 } }).then((r) => r.data as ApiHistory),
          members(meetingId).catch(() => []),
        ]);
        const names = new Map(roster.map((member) => [member.id, member.displayName ?? null]));
        return {
          // The server can return rows of the same minute in id order; a history reads by revision.
          items: [...page.items].sort((x, y) => x.revision - y.revision).map((row) => ({
            id: row.id,
            entryId: row.entryId,
            revision: row.revision,
            plannedMinutes: row.plannedMinutes,
            completed: row.completed,
            completedAt: row.completedAt,
            notes: row.notes,
            updatedBy: row.updatedByMemberId ? (names.get(row.updatedByMemberId) ?? null) : null,
            updatedByMemberId: row.updatedByMemberId,
            updatedAt: row.updatedAt,
          })),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        };
      }),

    agendaSummary: (meetingId) =>
      guarded(async () => {
        const data: ApiSummary = (await api.request("get", "/api/v1/meetings/{id}/agenda-summary", { path: { id: meetingId } })).data;
        return { totalPlannedMinutes: data.totalPlannedMinutes, meetingMinutes: data.meetingMinutes, exceedsMeetingLength: data.exceedsMeetingLength };
      }),

    releaseState: (meetingId, actionId) => guarded(() => readRelease(meetingId, actionId)),

    setRelease: (meetingId, actionId, active, revision) =>
      guarded(async () => {
        const { data } = await api.request("patch", "/api/v1/meetings/{id}/actions/{actionId}/release", {
          path: { id: meetingId, actionId },
          header: { "If-Match": revisionTag(revision), "Idempotency-Key": newIdempotencyKey() },
          body: { active },
        });
        return { actionId: data.actionId, active: data.active, revision: data.revision };
      }),

    destination: (meetingId) => guarded(() => readDestination(meetingId)),

    taskLinks: (meetingId, actionId) => guarded(() => readLinks(meetingId, actionId)),

    convert: (meetingId, actionIds) =>
      guarded(async () => {
        // (a) permission first: nothing is created when the destination refuses or cannot be established.
        const destination = await readDestination(meetingId);
        if (destination.canCreateTasks !== true) {
          const error = new Sh4bError(destination.canCreateTasks === null ? "unavailable" : "forbidden", `destination-${destination.blocked ?? "no-create"}`);
          return actionIds.map((actionId): ConvertResult => ({ actionId, status: "failed", link: null, error }));
        }
        const unique = [...new Set(actionIds)];
        const results: ConvertResult[] = [];
        for (const actionId of unique) {
          const stop = results.find((result) => result.error?.kind === "rate-limited");
          if (stop) {
            results.push({ actionId, status: "not-attempted", link: null, error: null });
            continue;
          }
          results.push(await convertOne(meetingId, actionId));
        }
        return results;
      }),
  };
}
