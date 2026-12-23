import { newIdempotencyKey, type ResponseDataIn } from "@/api/client";
import { ApiHttpError, apiReasonCodes, SHARED_NOT_ENABLED_CODES } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import type { MsgSource } from "../messaging-domain";
import { revisionTag } from "../api/api-shared";
import type { SharedContext } from "./context";

/*
 * P08 SH-4a — meeting controls beyond the MT-02 page: busy visibility (OD-12),
 * reschedule / cancel, the organiser's invitations, member removal and meeting
 * attachments (create + share). The SERVER is the authority on every rule:
 * - busy-visibility: organiser of a work-source meeting only (a personal meeting has no source
 *   → 409). There is NO read of the setting, so its revision is only known from this session's
 *   own PUT answers (`1` while nothing was ever saved): never guessed or probed.
 * - meeting-busy: serves only `schedule` + `recurrence` of OTHER meetings of the source that
 *   their organiser opted in; titles / descriptions / ids never leave the server.
 * - invitations: organiser lists / creates (If-Match = meeting revision) / revokes (= the
 *   invitation's own revision); revoking an accepted one also ends that membership.
 * - member removal: If-Match = the target member's revision; organisers cannot be removed.
 * - attachments: uploads stay private to the uploader; completion is refused while the file
 *   scanner is unavailable (PD-04) so a file never becomes READY locally; sharing needs the
 *   organiser's own READY upload.
 */

type Data<P extends keyof paths, M extends "get" | "post" | "patch" | "put"> = ResponseDataIn<paths, P, M>;
type ApiMeeting = Data<"/api/v1/meetings/{id}", "get">;
type ApiMember = Data<"/api/v1/meetings/{id}/members", "get">["items"][number];
type ApiInvitation = Data<"/api/v1/meetings/{id}/invitations", "get">["items"][number];
type ApiFile = Data<"/api/v1/meetings/{id}/attachments", "get">["items"][number];
type ApiBusy = Data<"/api/v1/meeting-busy", "get">["items"][number];
type Schedule = ApiMeeting["event"]["schedule"];
type WorkKind = "PROJECT" | "TEAM" | "COMPANY";

import { UPLOAD_MAX_BYTES, UPLOAD_MIME_TYPES } from "../file-limits";

const PAGE = 100;
const WORK_KIND = { project: "PROJECT", team: "TEAM", company: "COMPANY" } as const;
/** Server cap of a meeting upload (contract `expectedSize` max) and the accepted types. */
export const MEETING_UPLOAD_MAX_BYTES = UPLOAD_MAX_BYTES;
export const MEETING_UPLOAD_TYPES = UPLOAD_MIME_TYPES;

/** A refused / failed meeting command, with the HTTP facts the UI words honestly (never the server message). */
export class Sh4aError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | undefined,
    readonly retryAfter?: number,
    readonly notEnabled = false,
  ) {
    super(reason ? `${status} ${reason}` : String(status));
    this.name = "Sh4aError";
  }
}

export type InvitationState = ApiInvitation["state"];
export type FileStatus = ApiFile["status"];
export type BusyVisibility = "NONE" | "SOURCE";

/** The organiser-relevant facts of one meeting (read fresh before every command). */
export interface MeetingControl {
  id: string;
  title: string;
  description: string | null;
  state: "ACTIVE" | "CANCELED";
  revision: number;
  /** INDEPENDENT = personal meeting (no source → no busy visibility, no roster names). */
  kind: ApiMeeting["kind"];
  source: MsgSource | null;
  externalUrl: string | null;
  myRole: "ORGANIZER" | "PARTICIPANT";
  myMemberId: string | null;
  /** Server capability `meeting.manage` (organiser with a managing source role, meeting active). */
  canManage: boolean;
  /** Served by `access/me` to the active organiser of a source-linked meeting only; absent otherwise. Never guessed. */
  busy: { visibility: BusyVisibility; revision: number } | null;
  schedule:
    | { kind: "TIMED"; timezone: string; date: string; start: string; end: string; endDate: string }
    | { kind: "ALL_DAY"; timezone: string; startDate: string; endDate: string };
}

export interface MeetingMemberRow {
  memberId: string;
  actorId: string;
  name: string;
  role: "ORGANIZER" | "PARTICIPANT";
  revision: number;
  isMe: boolean;
}

export interface OrganizerInvitation {
  id: string;
  recipientActorId: string;
  /** Resolved from the source roster / meeting roster; empty = unknown person (never invented). */
  recipientName: string;
  state: InvitationState;
  revision: number;
  expiresAt: string;
  acceptedMemberId: string | null;
}

export interface MeetingFileRow {
  id: string;
  name: string;
  mimeType: ApiFile["mimeType"];
  status: FileStatus;
  bytes: number;
  revision: number;
  shared: boolean;
}

export interface BusyBlock {
  kind: "TIMED" | "ALL_DAY";
  timezone: string;
  /** TIMED: instants (null when the server could not place the local time); ALL_DAY: dates. */
  start: string | null;
  end: string | null;
  recurring: boolean;
}

export interface UploadResult {
  file: MeetingFileRow;
  /** "blocked": the server refused completion (file scanning unavailable, PD-04) — the file stays INITIATED, never READY. */
  outcome: "ready" | "blocked";
  /** Status of the refusal when blocked (403 expected). */
  refusal?: number;
}

export interface Sh4aRepository {
  /** Meeting facts + my capabilities; null when the server does not admit me (403 / 404). */
  control(id: string): Promise<MeetingControl | null>;
  /** Active members (ids + revisions the removal needs). */
  members(id: string): Promise<MeetingMemberRow[]>;
  /** Organiser: every invitation of the meeting with its state. */
  invitations(id: string): Promise<OrganizerInvitation[]>;
  /** Organiser: invite a source member (actor id from `invitable`). `attemptId` doubles as the invitation id and Idempotency-Key (a retry replays). */
  invite(id: string, actorId: string, attemptId: string): Promise<OrganizerInvitation>;
  revokeInvitation(id: string, invitation: { id: string; revision: number }): Promise<void>;
  removeMember(id: string, member: { memberId: string; revision: number }): Promise<void>;
  /** PUT busy visibility with the revision served by `access/me` (`MeetingControl.busy`). */
  setBusyVisibility(id: string, visibility: BusyVisibility, revision: number): Promise<{ visibility: BusyVisibility; revision: number }>;
  /** Busy-only blocks of a work source (other people's opted-in meetings). */
  busy(source: MsgSource): Promise<BusyBlock[]>;
  /** Reschedule a timed meeting in its own timezone (If-Match = the meeting revision just read; no automatic retry). */
  reschedule(id: string, when: { date: string; start: string; end: string }): Promise<void>;
  cancel(id: string): Promise<void>;
  /** Every attachment the caller may see, whatever its status. */
  files(id: string): Promise<MeetingFileRow[]>;
  upload(id: string, file: { name: string; blob: Blob }, attemptId: string): Promise<UploadResult>;
  share(id: string, file: { id: string; revision: number }): Promise<MeetingFileRow>;
}

const toFile = (file: ApiFile): MeetingFileRow => ({
  id: file.id,
  name: file.filename,
  mimeType: file.mimeType,
  status: file.status,
  bytes: file.actualSize ?? file.expectedSize,
  revision: file.revision,
  shared: file.shared,
});

const sha256 = async (blob: Blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const clock = (value: string) => value.slice(0, 5);
const dayOf = (value: string) => value.slice(0, 10);

function scheduleOf(schedule: Schedule): MeetingControl["schedule"] {
  if ("localStart" in schedule) {
    const [startDay = "", startTime = ""] = schedule.localStart.split("T");
    const [endDay = "", endTime = ""] = schedule.localEnd.split("T");
    return { kind: "TIMED", timezone: schedule.timezone, date: startDay, start: clock(startTime), end: clock(endTime), endDate: endDay };
  }
  return { kind: "ALL_DAY", timezone: schedule.timezone, startDate: dayOf(schedule.startDate), endDate: dayOf(schedule.endDate) };
}

export function createApiSh4a(context: SharedContext): Sh4aRepository {
  const { api, work } = context;

  /** HTTP failures → Sh4aError (status + stable reason codes); everything else passes through. */
  const guard = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiHttpError) {
        const codes = apiReasonCodes(error);
        throw new Sh4aError(error.status, codes.find((code) => code !== error.code) ?? error.code, error.retryAfter, codes.some((code) => SHARED_NOT_ENABLED_CODES.includes(code)));
      }
      throw error;
    }
  };

  const readMeeting = async (id: string) => (await api.request("get", "/api/v1/meetings/{id}", { path: { id } })).data;
  const memberRows = async (id: string): Promise<ApiMember[]> => {
    const rows: ApiMember[] = [];
    let cursor: string | undefined;
    for (;;) {
      const { data } = await api.request("get", "/api/v1/meetings/{id}/members", { path: { id }, query: { cursor, limit: PAGE } });
      rows.push(...data.items);
      if (!data.nextCursor || data.hasMore === false) return rows;
      cursor = data.nextCursor;
    }
  };
  const fileRows = async (id: string): Promise<ApiFile[]> => {
    const rows: ApiFile[] = [];
    let cursor: string | undefined;
    for (;;) {
      const { data } = await api.request("get", "/api/v1/meetings/{id}/attachments", { path: { id }, query: { cursor, limit: PAGE } });
      rows.push(...data.items);
      if (!data.nextCursor || data.hasMore === false) return rows;
      cursor = data.nextCursor;
    }
  };

  /** If-Match used by each invite attempt: a replay (same Idempotency-Key) must repeat the original precondition, or the server answers 409. */
  const inviteTags = new Map<string, string>();

  const repository: Sh4aRepository = {
    control: (id) =>
      guard(async () => {
        let me: Data<"/api/v1/meetings/{id}/access/me", "get">;
        try {
          me = (await api.request("get", "/api/v1/meetings/{id}/access/me", { path: { id } })).data;
        } catch (error) {
          if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return null;
          throw error;
        }
        const meeting = await readMeeting(id);
        const kind = meeting.kind === "INDEPENDENT" || !meeting.sourceId ? null : meeting.kind;
        return {
          id: meeting.id,
          title: meeting.event.title,
          description: meeting.event.description ?? null,
          state: meeting.state,
          revision: meeting.revision,
          kind: meeting.kind,
          source: kind ? { kind: kind === "PROJECT" ? "project" : kind === "TEAM" ? "team" : "company", workspaceId: meeting.sourceId, name: "" } : null,
          externalUrl: meeting.externalUrl,
          myRole: me.role,
          myMemberId: me.memberId,
          canManage: me.capabilities.includes("meeting.manage"),
          busy: me.busyVisibility ? { visibility: me.busyVisibility.visibility, revision: me.busyVisibility.revision } : null,
          schedule: scheduleOf(meeting.event.schedule),
        };
      }),

    members: (id) =>
      guard(async () => {
        const me = (await api.request("get", "/api/v1/meetings/{id}/access/me", { path: { id } })).data;
        return (await memberRows(id)).map((member) => ({
          memberId: member.id,
          actorId: member.actorId,
          name: member.displayName ?? "",
          role: member.role,
          revision: member.revision,
          isMe: member.actorId === me.actorId,
        }));
      }),

    invitations: (id) =>
      guard(async () => {
        const rows: ApiInvitation[] = [];
        let cursor: string | undefined;
        for (;;) {
          const { data } = await api.request("get", "/api/v1/meetings/{id}/invitations", { path: { id }, query: { cursor, limit: PAGE } });
          rows.push(...data.items);
          if (!data.nextCursor || data.hasMore === false) break;
          cursor = data.nextCursor;
        }
        // Names: the meeting roster first, then the source roster (work meetings); unknown stays blank.
        const names = new Map<string, string>();
        for (const member of await memberRows(id)) if (member.displayName) names.set(member.actorId, member.displayName);
        const meeting = await readMeeting(id);
        if (meeting.sourceId && meeting.kind !== "INDEPENDENT")
          await work
            .roster(meeting.kind, meeting.sourceId)
            .then(({ members }) => members.forEach((member) => member.displayName && names.set(member.actorId, member.displayName)))
            .catch(() => undefined);
        return rows.map((row) => ({
          id: row.id,
          recipientActorId: row.recipientActorId,
          recipientName: names.get(row.recipientActorId) ?? "",
          state: row.state,
          revision: row.revision,
          expiresAt: row.expiresAt,
          acceptedMemberId: row.acceptedMemberId,
        }));
      }),

    invite: (id, actorId, attemptId) =>
      guard(async () => {
        const tag = inviteTags.get(attemptId) ?? revisionTag((await readMeeting(id)).revision);
        inviteTags.set(attemptId, tag);
        const { data } = await api.request("post", "/api/v1/meetings/{id}/invitations", {
          path: { id },
          header: { "If-Match": tag, "Idempotency-Key": attemptId },
          body: { id: attemptId, actorId },
        });
        return { id: data.id, recipientActorId: actorId, recipientName: "", state: data.state, revision: data.revision, expiresAt: data.expiresAt, acceptedMemberId: null };
      }),

    revokeInvitation: (id, invitation) =>
      guard(async () => {
        await api.request("post", "/api/v1/meetings/{id}/invitations/{invitationId}/revoke", {
          path: { id, invitationId: invitation.id },
          header: { "If-Match": revisionTag(invitation.revision), "Idempotency-Key": newIdempotencyKey() },
          body: {},
        });
      }),

    removeMember: (id, member) =>
      guard(async () => {
        await api.request("post", "/api/v1/meetings/{id}/members/{memberId}/remove", {
          path: { id, memberId: member.memberId },
          header: { "If-Match": revisionTag(member.revision), "Idempotency-Key": newIdempotencyKey() },
          body: {},
        });
      }),

    setBusyVisibility: (id, visibility, revision) =>
      guard(async () => {
        const { data } = await api.request("put", "/api/v1/meetings/{id}/busy-visibility", {
          path: { id },
          header: { "If-Match": revisionTag(revision) },
          body: { visibility },
        });
        return { visibility: data.visibility, revision: data.revision };
      }),

    busy: (source) =>
      guard(async () => {
        if (source.kind === "personal" || !source.workspaceId) return [];
        const { data } = await api.request("get", "/api/v1/meeting-busy", { query: { sourceKind: WORK_KIND[source.kind] satisfies WorkKind, sourceId: source.workspaceId } });
        return data.items.map((item: ApiBusy): BusyBlock => {
          const schedule = item.schedule;
          return schedule.kind === "TIMED"
            ? { kind: "TIMED", timezone: schedule.timezone, start: schedule.startAt, end: schedule.endAt, recurring: item.recurrence !== null }
            : { kind: "ALL_DAY", timezone: schedule.timezone, start: schedule.startDate, end: schedule.endDate, recurring: item.recurrence !== null };
        });
      }),

    reschedule: (id, when) =>
      guard(async () => {
        const meeting = await readMeeting(id);
        const schedule = meeting.event.schedule;
        if (!("localStart" in schedule)) throw new Sh4aError(422, "ALL_DAY_RESCHEDULE_UNSUPPORTED");
        if (when.end <= when.start) throw new Sh4aError(422, "END_BEFORE_START");
        // Same wall-clock zone as the meeting itself: no conversion, no shifted hours.
        await api.request("patch", "/api/v1/meetings/{id}", {
          path: { id },
          header: { "If-Match": revisionTag(meeting.revision), "Idempotency-Key": newIdempotencyKey() },
          body: { event: { schedule: { kind: "TIMED", timezone: schedule.timezone, localStart: `${when.date}T${when.start}`, localEnd: `${when.date}T${when.end}` } } },
        });
      }),

    cancel: (id) =>
      guard(async () => {
        const meeting = await readMeeting(id);
        await api.request("patch", "/api/v1/meetings/{id}", {
          path: { id },
          header: { "If-Match": revisionTag(meeting.revision), "Idempotency-Key": newIdempotencyKey() },
          body: { state: "CANCELED" },
        });
      }),

    files: (id) => guard(async () => (await fileRows(id)).filter((file) => file.status !== "DELETED").map(toFile)),

    upload: (id, file, attemptId) =>
      guard(async () => {
        const mimeType = MEETING_UPLOAD_TYPES.find((type) => type === file.blob.type);
        if (!mimeType) throw new Sh4aError(422, "UNSUPPORTED_TYPE");
        if (file.blob.size < 1 || file.blob.size > MEETING_UPLOAD_MAX_BYTES) throw new Sh4aError(413, "FILE_SIZE");
        const { data: created } = await api.request("post", "/api/v1/meetings/{id}/attachments", {
          path: { id },
          header: { "Idempotency-Key": attemptId },
          body: { id: attemptId, filename: file.name, mimeType, expectedSize: file.blob.size, sha256: await sha256(file.blob) },
        });
        try {
          const { data: done } = await api.request("post", "/api/v1/meetings/{id}/attachments/{attachmentId}/complete", { path: { id, attachmentId: created.id }, body: file.blob });
          return { file: toFile(done), outcome: done.status === "READY" ? ("ready" as const) : ("blocked" as const) };
        } catch (error) {
          // PD-04: completion refused while no scanner is available — the file stays INITIATED, never READY.
          if (error instanceof ApiHttpError && error.status === 403) return { file: toFile(created), outcome: "blocked" as const, refusal: error.status };
          throw error;
        }
      }),

    share: (id, file) =>
      guard(async () => {
        const { data } = await api.request("post", "/api/v1/meetings/{id}/attachments/{attachmentId}/share", {
          path: { id, attachmentId: file.id },
          header: { "If-Match": revisionTag(file.revision), "Idempotency-Key": newIdempotencyKey() },
          body: {},
        });
        return toFile(data);
      }),
  };
  return repository;
}

export const isRefusal = (error: unknown): error is Sh4aError => error instanceof Sh4aError && (error.status === 403 || error.status === 404);
