import { toEmailOffer } from "./api-email-offers";
import { newIdempotencyKey, type ApiClientFor, type ResponseDataIn } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { addDaysToDay, dayOfInstant, instantAt, instantAtTime, instantToClockTime } from "@/lib/dates/clock-time";
import { getPlannerTimeZone } from "@/lib/dates/zone";
import type { ActionItem, Invitee, MeetingDetail, MeetingSummary, MeetingTab, Minutes, MinutesStatus, MsgPerson, MsgSource, Rsvp } from "../messaging-domain";
import { MessagingError, type MeetingRepository, type MinutesRepository } from "../messaging-repositories";
import { revisionTag } from "./api-shared";
import { initialsOf } from "./api-project-shared";

/*
 * Meetings + minutes (MT-01…MT-03) in live mode, over the meeting paths of
 * `openapi-p6-messaging.d.ts`. X1-M is resolved by `GET /meetings/{id}/access/me`
 * (own memberId, actorId, role, RSVP, state, capabilities); the server's
 * admission rules stay authoritative: a meeting whose access/me answers 403/404
 * is not shown (pending invitations carry no source, so they are not listed).
 * - People: other members = their meeting actor id; my own row = the seam's `me`.
 * - RSVP: answered on my own invitation (`/meetings/invitations` → respond);
 *   the organiser who created the meeting has none.
 * - Minutes: immutable versions. A save is a new version (parent = latest)
 *   with fresh decision / action ids (they are global keys); one reviewer.
 * - Agenda (P5 gap closure): each entry's `…/agenda/{entryId}/details` gives
 *   planned minutes (null = unspecified, never 0) and completion; details share
 *   the entry revision (If-Match). Organiser add = create → accept → set
 *   minutes; done toggles `completed`. Unreadable details (403 / 404) stay null.
 * - Not served, so never shown as facts: location, minute-taker role, meeting
 *   notes (the API's notes are per agenda entry), source channel.
 * `API_COVERAGE_MATRIX.md` → "Messages & Meetings".
 */

type MeetClient = ApiClientFor<paths>;
type Data<P extends keyof paths, M extends "get" | "post" | "patch"> = ResponseDataIn<paths, P, M>;
type ApiMeeting = Data<"/api/v1/meetings/{id}", "get">;
type ApiMeetingMe = Data<"/api/v1/meetings/{id}/access/me", "get">;
type ApiMeetingMember = Data<"/api/v1/meetings/{id}/members", "get">["items"][number];
type ApiVersion = Data<"/api/v1/meetings/{id}/versions/{versionId}", "get">;
type ApiInvitation = Data<"/api/v1/meetings/invitations", "get">["items"][number];
type ApiRestorable = Data<"/api/v1/meetings/restorable-admissions", "get">["items"][number];
const RESTORABLE_KIND = { PROJECT: "project", TEAM: "team", COMPANY: "company", INDEPENDENT: "independent" } as const;
type ApiAgendaEntry = Data<"/api/v1/meetings/{id}/agenda", "get">["items"][number];
type ApiAgendaDetail = Data<"/api/v1/meetings/{id}/agenda/{entryId}/details", "get">;
type ApiMeetingFile = Data<"/api/v1/meetings/{id}/attachments", "get">["items"][number];
type ApiTaskLink = Data<"/api/v1/meetings/{id}/actions/{actionId}/tasks", "get">["items"][number];
type Page<T> = { items: T[]; nextCursor?: string | null; hasMore?: boolean };
type WorkKind = "PROJECT" | "TEAM" | "COMPANY";

export interface ApiMeetingsDeps {
  me: MsgPerson;
  mapped: <T>(call: () => Promise<T>) => Promise<T>;
  allPages: <T>(fetchPage: (cursor: string | undefined) => Promise<Page<T>>) => Promise<T[]>;
  /** The workspace title of a work source (blank when unreadable). */
  workspaceName: (kind: WorkKind, id: string) => Promise<string>;
  /** The caller's Projects / Teams / Companies (M-X5 hints, M-X4 rosters). */
  work: WorkSources;
  /** OD-1: the approved MEETING policy version of the operator catalog (Personal meetings). */
  retention: () => Promise<string>;
}

/** A work source the caller can read, with its root `access/me` capabilities. */
export interface WorkSource {
  kind: WorkKind;
  id: string;
  title: string;
  capabilities: readonly string[];
}
/** A source-roster row: its space-local actor id is what `participantActorIds` takes. */
export interface WorkMember {
  actorId: string;
  displayName?: string | null;
  state: string;
}
/** A source whose access/me could not be read now (5xx, 429, network): shown as unavailable, never dropped silently. */
export interface UnavailableWorkSource {
  kind: WorkKind;
  id: string;
  title: string;
}
export interface WorkSources {
  /** Every Project / Team / Company the server admits me to (403 / 404 → left out), read with bounded concurrency. */
  list(): Promise<{ sources: WorkSource[]; unavailable: UnavailableWorkSource[] }>;
  /** My actor id and the members of a source's root roster. */
  roster(kind: WorkKind, id: string): Promise<{ me: string; members: WorkMember[] }>;
  /** My root `access/me` capability hints in one source; null when not admitted (403 / 404). */
  capabilities(kind: WorkKind, id: string): Promise<readonly string[] | null>;
}

const PAGE = 100;
const RSVP: Record<ApiMeetingMe["rsvp"], Rsvp> = { ACCEPTED: "going", TENTATIVE: "maybe", DECLINED: "not-going" };
const DECISION = { going: "ACCEPTED", maybe: "TENTATIVE", "not-going": "DECLINED" } as const;
// REJECTED returns the minutes to Draft with the reviewer's reason (`changesComment`).
const STATUS: Record<ApiVersion["state"], MinutesStatus> = { DRAFT: "draft", IN_REVIEW: "in-review", APPROVED: "approved", REJECTED: "draft", FINAL: "final" };
const SOURCE_KIND = { PROJECT: "project", TEAM: "team", COMPANY: "company" } as const;
const WORK_KIND = { project: "PROJECT", team: "TEAM", company: "COMPANY" } as const;
/** Capability hint (M-X5) on a source's root access/me; the server re-checks on create. */
const CAN_CREATE = "meeting.create";
const ANSWERABLE: ReadonlySet<ApiInvitation["state"]> = new Set(["PENDING", "ACCEPTED", "TENTATIVE", "DECLINED"]);
const NOBODY: MsgPerson = { id: "", name: "", initials: "" };

const unavailable = (reason: string) => () => Promise.reject(new MessagingError("unavailable", `Meetings API: ${reason}`));
const newId = () => crypto.randomUUID();
/** Accepted meeting upload types (contract enum). */
const UPLOAD_TYPES = ["text/plain", "application/pdf", "image/png", "image/jpeg"] as const;
const sha256 = async (blob: Blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Start / end instants of a meeting; null when its local times cannot be placed (another zone, unresolved). */
function timesOf(schedule: ApiMeeting["event"]["schedule"]): { start: string; end: string } | null {
  if ("localStart" in schedule) {
    if (schedule.startAt && schedule.endAt) return { start: schedule.startAt, end: schedule.endAt };
    if (schedule.timezone !== getPlannerTimeZone()) return null;
    const [startDay, startTime] = schedule.localStart.split("T");
    const [endDay, endTime] = schedule.localEnd.split("T");
    return { start: instantAtTime(startDay, startTime), end: instantAtTime(endDay, endTime) };
  }
  // All-day (assumption: endDate inclusive) in the planner zone only.
  if (schedule.timezone !== getPlannerTimeZone()) return null;
  return { start: instantAt(schedule.startDate, 0), end: instantAt(addDaysToDay(schedule.endDate, 1), 0) };
}

const timed = (start: string, end: string) => ({
  kind: "TIMED" as const,
  timezone: getPlannerTimeZone(),
  localStart: `${dayOfInstant(start)}T${instantToClockTime(start)}`,
  localEnd: `${dayOfInstant(end)}T${instantToClockTime(end)}`,
});

/** Server rule (agenda-details.service): planned minutes / completion are locked once any version is IN_REVIEW, APPROVED or FINAL. */
export const minutesLocked = (versions: readonly Pick<ApiVersion, "state">[]): boolean => versions.some((version) => version.state === "IN_REVIEW" || version.state === "APPROVED" || version.state === "FINAL");
const newest = (versions: readonly ApiVersion[]): ApiVersion | undefined => versions.reduce<ApiVersion | undefined>((latest, version) => (!latest || version.number > latest.number ? version : latest), undefined);

export function createApiMeetings(api: MeetClient, { me: ME, mapped, allPages, workspaceName, work, retention }: ApiMeetingsDeps): { meetings: MeetingRepository; minutes: MinutesRepository } {
  const list = <T>(read: (cursor: string | undefined) => Promise<{ data: Page<T> }>) => allPages<T>(async (cursor) => (await read(cursor)).data);
  const meetingRows = () => list((cursor) => api.request("get", "/api/v1/meetings", { query: { cursor, limit: PAGE } }));
  const roster = (id: string) => list<ApiMeetingMember>((cursor) => api.request("get", "/api/v1/meetings/{id}/members", { path: { id }, query: { cursor, limit: PAGE } }));
  const versionsOf = (id: string) => list<ApiVersion>((cursor) => api.request("get", "/api/v1/meetings/{id}/versions", { path: { id }, query: { cursor, limit: PAGE } }));
  const readMeeting = async (id: string) => {
    // Meetings use the JSON revision; this GET sets no ETag of its own (an automatic hash ETag is not an If-Match value).
    const { data } = await api.request("get", "/api/v1/meetings/{id}", { path: { id } });
    return { meeting: data, tag: revisionTag(data.revision) };
  };
  /** My admission (X1-M); null when the server does not admit me (403 / 404). */
  const admitted = async (id: string): Promise<ApiMeetingMe | null> => {
    try {
      return (await api.request("get", "/api/v1/meetings/{id}/access/me", { path: { id } })).data;
    } catch (error) {
      if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return null;
      throw error;
    }
  };
  /** An agenda entry's details and their ETag; null when the caller may not read them (403 / 404). */
  const detailsOf = async (id: string, entryId: string): Promise<{ detail: ApiAgendaDetail; tag: string } | null> => {
    try {
      const { data, etag } = await api.request("get", "/api/v1/meetings/{id}/agenda/{entryId}/details", { path: { id, entryId } });
      return { detail: data, tag: etag ?? revisionTag(data.revision) };
    } catch (error) {
      if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return null;
      throw error;
    }
  };
  /** A list the caller may not be allowed to read (draft bodies, private uploads) reads as empty. */
  const orEmpty = <T>(read: Promise<T[]>): Promise<T[]> => read.catch((error: unknown) => (error instanceof ApiHttpError && error.status === 403 ? [] : Promise.reject(error)));

  const sourceOf = async (meeting: Pick<ApiMeeting, "kind" | "sourceId">): Promise<MsgSource> =>
    meeting.kind === "INDEPENDENT" || !meeting.sourceId
      ? { kind: "personal", workspaceId: null, name: "" }
      : { kind: SOURCE_KIND[meeting.kind], workspaceId: meeting.sourceId, name: await workspaceName(meeting.kind, meeting.sourceId) };
  /** clientOpId → meeting id, so a retried create sends the same body. */
  const created = new Map<string, string>();
  const workKindOf = (source: MsgSource): WorkKind => {
    if (source.kind === "personal" || !source.workspaceId) throw new MessagingError("unavailable", "Meetings API: not a work source");
    return WORK_KIND[source.kind];
  };
  const sameSource = (meeting: Pick<ApiMeeting, "kind" | "sourceId">, source: MsgSource) =>
    meeting.kind === "INDEPENDENT" ? source.kind === "personal" : SOURCE_KIND[meeting.kind] === source.kind && meeting.sourceId === source.workspaceId;

  const personOf = (member: ApiMeetingMember | undefined, me: ApiMeetingMe): MsgPerson => {
    if (!member) return NOBODY;
    if (member.actorId === me.actorId) return ME;
    const name = member.displayName ?? "";
    return { id: member.actorId, name, initials: initialsOf(name), ...(member.state === "ACTIVE" || member.displayName ? {} : { deleted: true }) };
  };

  interface Context {
    meeting: ApiMeeting;
    tag: string;
    me: ApiMeetingMe;
    members: ApiMeetingMember[];
    versions: ApiVersion[];
  }
  /** Everything one admitted meeting needs; null when I am not admitted. */
  const contextOf = async (id: string): Promise<Context | null> => {
    const me = await admitted(id);
    if (!me) return null;
    const [{ meeting, tag }, members, versions] = await Promise.all([readMeeting(id), roster(id), orEmpty(versionsOf(id))]);
    return { meeting, tag, me, members, versions };
  };

  const summaryOf = async ({ meeting, me, members, versions }: Context): Promise<MeetingSummary | null> => {
    const times = timesOf(meeting.event.schedule);
    if (!times) return null;
    const latest = newest(versions);
    const active = members.filter((member) => member.state === "ACTIVE");
    const final = meeting.currentFinalVersionId !== null || latest?.state === "FINAL";
    return {
      id: meeting.id,
      title: meeting.event.title,
      source: await sourceOf(meeting),
      start: times.start,
      end: times.end,
      link: meeting.externalUrl,
      location: null,
      myRsvp: RSVP[me.rsvp],
      organizer: personOf(
        active.find((member) => member.role === "ORGANIZER"),
        me,
      ),
      inviteeCount: active.length,
      minutesStatus: latest ? STATUS[latest.state] : null,
      // No minute-taker role in the API: minutes I may draft for an ended meeting that has no final version.
      needsMyMinutes: me.capabilities.includes("minutes.draft") && !final && Date.parse(times.end) <= Date.now(),
    };
  };

  /** Admitted, active meetings (cancelled ones are not modelled by the screens). */
  const summaries = async (keep: (row: ApiMeeting) => boolean = () => true) => {
    const rows = (await meetingRows()).filter((row) => row.state === "ACTIVE" && keep(row));
    const built = await Promise.all(
      rows.map(async (row) => {
        const context = await contextOf(row.id);
        return context ? summaryOf(context) : null;
      }),
    );
    return built.filter((summary): summary is MeetingSummary => summary !== null);
  };

  const meetings: MeetingRepository = {
    list: (tab: MeetingTab) =>
      mapped(async () => {
        const now = Date.now();
        const all = await summaries();
        if (tab === "needs-minutes") return all.filter((meeting) => meeting.needsMyMinutes).sort((a, b) => b.start.localeCompare(a.start));
        if (tab === "past") return all.filter((meeting) => Date.parse(meeting.end) <= now).sort((a, b) => b.start.localeCompare(a.start));
        return all.filter((meeting) => Date.parse(meeting.end) > now).sort((a, b) => a.start.localeCompare(b.start));
      }),

    // Admitted meetings in full; OD-12: other meetings of the source the organizer opted in appear as anonymous busy blocks.
    forCalendar: (source, from, to, withBusy = true) =>
      mapped(async () => {
        const admitted = (await summaries((row) => sameSource(row, source))).filter((meeting) => meeting.start < to && meeting.end > from).map((meeting) => ({ ...meeting, busyOnly: false }));
        if (!withBusy || source.kind === "personal" || !source.workspaceId) return admitted;
        const { data } = await api
          .request("get", "/api/v1/meeting-busy", { query: { sourceKind: WORK_KIND[source.kind], sourceId: source.workspaceId } })
          // 403 / 404: this person may not read the source's free/busy → none. Any other failure is reported, never swallowed (P08 SH-4a).
          .catch((error: unknown) => {
            if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return { data: { items: [] as { schedule: { kind: string; startAt: string | null; endAt: string | null }; recurrence: unknown }[] } };
            throw error;
          });
        const busy = data.items
          // One-off timed blocks only (recurring busy series are not expanded here).
          .filter((item) => item.schedule.kind === "TIMED" && item.schedule.startAt && item.schedule.endAt && !item.recurrence)
          .filter((item) => item.schedule.startAt! < to && item.schedule.endAt! > from)
          .filter((item) => !admitted.some((meeting) => meeting.start === item.schedule.startAt && meeting.end === item.schedule.endAt))
          .map((item, index) => ({
            id: `busy:${item.schedule.startAt}:${index}`,
            title: "",
            source,
            start: item.schedule.startAt!,
            end: item.schedule.endAt!,
            link: null,
            location: null,
            myRsvp: "none" as const,
            organizer: { id: "", name: "", initials: "" },
            inviteeCount: 0,
            minutesStatus: null,
            needsMyMinutes: false,
            busyOnly: true,
          }));
        return [...admitted, ...busy].sort((a, b) => a.start.localeCompare(b.start));
      }),

    get: (id) =>
      mapped(async () => {
        const context = await contextOf(id);
        if (!context) return null;
        const summary = await summaryOf(context);
        if (!summary) return null;
        const { meeting, me, members } = context;
        const [agenda, files] = await Promise.all([
          orEmpty(list<ApiAgendaEntry>((cursor) => api.request("get", "/api/v1/meetings/{id}/agenda", { path: { id }, query: { cursor, limit: PAGE } }))),
          orEmpty(list<ApiMeetingFile>((cursor) => api.request("get", "/api/v1/meetings/{id}/attachments", { path: { id }, query: { cursor, limit: PAGE } }))),
        ]);
        const shownAgenda = agenda.filter((entry) => entry.state !== "REJECTED");
        const details = new Map((await Promise.all(shownAgenda.map(async (entry) => [entry.id, (await detailsOf(id, entry.id))?.detail] as const))).filter(([, detail]) => detail));
        const invitees = members
          .filter((member) => member.state === "ACTIVE")
          .map((member): Invitee => ({ ...personOf(member, me), rsvp: RSVP[member.rsvp], role: member.role === "ORGANIZER" ? "organizer" : "attendee" }));
        const detail: MeetingDetail = {
          ...summary,
          invitees,
          // OD-16: accepted entries + proposals the server shows me; rejected ones are dropped. Completion applies to accepted entries only.
          agenda: shownAgenda.map((entry) => {
            const detail = details.get(entry.id);
            return {
              id: entry.id,
              title: entry.text,
              owner: personOf(members.find((member) => member.id === entry.memberId), me),
              minutes: detail?.plannedMinutes ?? null,
              done: detail && entry.state === "ACCEPTED" ? detail.completed : null,
              proposed: entry.state === "PROPOSED",
            };
          }),
          notes: null,
          files: files.filter((file) => file.status === "READY").map((file) => ({ id: file.id, name: file.filename, bytes: file.actualSize ?? file.expectedSize, linked: false })),
          channelId: null,
          myRole: me.role === "ORGANIZER" ? "organizer" : "attendee",
          canEdit: me.capabilities.includes("meeting.manage"),
          // Only organisers manage duration / completion (the server re-checks).
          canEditAgenda: me.capabilities.includes("meeting.manage"),
          canProposeAgenda: me.capabilities.includes("agenda.propose"),
          canDecideAgenda: me.capabilities.includes("meeting.manage"),
          description: meeting.event.description ?? "",
        };
        return detail;
      }),

    update: (id, patch) =>
      mapped(async () => {
        const { meeting, tag } = await readMeeting(id);
        const event: { title?: string; description?: string | null; schedule?: ReturnType<typeof timed> } = {};
        if (patch.title !== undefined) event.title = patch.title;
        if (patch.description !== undefined) event.description = patch.description || null;
        if (patch.start !== undefined || patch.end !== undefined) {
          const times = timesOf(meeting.event.schedule);
          const start = patch.start ?? times?.start;
          const end = patch.end ?? times?.end;
          if (!start || !end) throw new MessagingError("invalid", "Meeting time cannot be placed");
          event.schedule = timed(start, end);
        }
        await api.request("patch", "/api/v1/meetings/{id}", {
          path: { id },
          header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() },
          body: { ...(Object.keys(event).length ? { event } : {}), ...(patch.link !== undefined ? { externalUrl: patch.link } : {}) },
        });
      }),

    rsvp: (id, value) =>
      mapped(async () => {
        const invitations = await list<ApiInvitation>((cursor) => api.request("get", "/api/v1/meetings/invitations", { query: { cursor, limit: PAGE } }));
        const invitation = invitations.find((candidate) => candidate.meetingId === id && ANSWERABLE.has(candidate.state));
        if (!invitation) throw new MessagingError("unavailable", "Meetings API: no invitation of mine to answer for this meeting (its creator has none)");
        await api.request("post", "/api/v1/meetings/invitations/{invitationId}/respond", {
          path: { invitationId: invitation.id },
          header: { "If-Match": revisionTag(invitation.revision), "Idempotency-Key": newIdempotencyKey() },
          body: { decision: DECISION[value] },
        });
      }),

    // OD-15: pending invitations carry only title / schedule / state by policy → reduced rows (no source).
    invitations: () =>
      mapped(async () => {
        const invitations = await list<ApiInvitation>((cursor) => api.request("get", "/api/v1/meetings/invitations", { query: { cursor, limit: PAGE } }));
        return invitations
          .filter((invitation) => invitation.state === "PENDING" && Date.parse(invitation.expiresAt) > Date.now())
          .map((invitation) => {
            const times = timesOf(invitation.schedule);
            return { meetingId: invitation.meetingId, title: invitation.title, start: times?.start ?? null, end: times?.end ?? null };
          })
          .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      }),

      // Email offers: If-Match = the meeting revision, a fresh offer id + Idempotency-Key per attempt (no automatic resend).
      inviteByEmail: (id, email) =>
        mapped(async () => {
          const { tag } = await readMeeting(id);
          const { data } = await api.request("post", "/api/v1/meetings/{id}/email-invitations", {
            path: { id },
            header: { "If-Match": tag, "Idempotency-Key": newIdempotencyKey() },
            body: { id: newId(), email: email.trim() },
          });
          return toEmailOffer(data, email.trim());
        }),

      revokeEmailOffer: (id, offer) =>
        mapped(async () => {
          const { data } = await api.request("post", "/api/v1/meetings/{id}/email-invitations/{invitationId}/revoke", {
            path: { id, invitationId: offer.id },
            header: { "If-Match": revisionTag(offer.revision) },
            body: {},
          });
          return toEmailOffer(data, offer.email);
        }),

      emailOfferStatus: (id, offer) =>
        mapped(async () => toEmailOffer((await api.request("get", "/api/v1/meetings/{id}/email-invitations/{invitationId}", { path: { id, invitationId: offer.id } })).data, offer.email)),

      // Claim grants nothing: the recipient then RSVPs through the usual invitation answer.
      claimEmailInvitation: (invitationId, proof) =>
        mapped(async () => {
          const { data: invitation } = await api.request("post", "/api/v1/meetings/invitations/{invitationId}/claim-email", {
            path: { invitationId },
            header: { "If-Match": revisionTag(1), "X-Invitation-Proof": proof },
            body: {},
          });
          const times = timesOf(invitation.schedule);
          return { meetingId: invitation.meetingId, title: invitation.title, start: times?.start ?? null, end: times?.end ?? null };
        }),
    // Restore after archive+restore of the source: the list is the only source of `memberRevision` (If-Match); a user clicks, never automatic.
    restorableAdmissions: () =>
      mapped(async () => {
        // No query parameters (strict) and no cursor: at most 100 items in one answer.
        const { data } = await api.request("get", "/api/v1/meetings/restorable-admissions", {});
        return data.items.map((row: ApiRestorable) => ({ meetingId: row.meetingId, title: row.title ?? null, sourceKind: RESTORABLE_KIND[row.sourceKind], sourceId: row.sourceId, memberRevision: row.memberRevision }));
      }),
    restoreAdmission: (meetingId, memberRevision) =>
      mapped(async () => {
        await api.request("post", "/api/v1/meetings/{id}/restore-admission", {
          path: { id: meetingId },
          header: { "If-Match": revisionTag(memberRevision), "Idempotency-Key": newIdempotencyKey() },
        });
      }),

    // Organiser: create the stable entry, accept it, then set its planned minutes (each step If-Match = the entry's latest revision).
    // `operationId` names ONE user operation: the entry id and every Idempotency-Key derive from it, so a retry replays instead of duplicating.
    // Planned minutes are refused by the server once any minutes version is in review / approved / final (AGENDA_LOCKED): the independent
    // agenda entry is still added and the outcome says the minutes were not applied (never a silent partial success).
    addAgenda: (id, title, minutes, operationId) =>
      mapped(async () => {
        const op = operationId ?? newId();
        const wantsMinutes = Number.isInteger(minutes) && minutes >= 1;
        const locked = wantsMinutes && minutesLocked(await orEmpty(versionsOf(id)));
        const { data: created } = await api.request("post", "/api/v1/meetings/{id}/agenda", { path: { id }, header: { "Idempotency-Key": `${op}:agenda` }, body: { id: op, text: title.trim() } });
        let revision = created.revision;
        if (created.state === "PROPOSED")
          revision = (
            await api.request("patch", "/api/v1/meetings/{id}/agenda/{entryId}", {
              path: { id, entryId: created.id },
              header: { "If-Match": revisionTag(revision), "Idempotency-Key": `${op}:accept` },
              body: { state: "ACCEPTED" },
            })
          ).data.revision;
        if (!wantsMinutes) return { minutes: "none" as const };
        // A replayed operation sees the entry as it is NOW: minutes already stored by the first attempt are not written again
        // (the key would not match the newer revision), and the write uses the entry's current details revision.
        const current = await detailsOf(id, created.id);
        if (current?.detail.plannedMinutes === minutes) return { minutes: "applied" as const };
        if (locked) return { minutes: "locked" as const };
        try {
          await api.request("patch", "/api/v1/meetings/{id}/agenda/{entryId}/details", {
            path: { id, entryId: created.id },
            header: { "If-Match": current ? current.tag : revisionTag(revision), "Idempotency-Key": `${op}:minutes` },
            body: { plannedMinutes: minutes },
          });
        } catch (error) {
          // Locked between the check and the write: the entry exists, the minutes were not stored.
          if (error instanceof ApiHttpError && error.status === 409 && minutesLocked(await orEmpty(versionsOf(id)))) return { minutes: "locked" as const };
          throw error;
        }
        return { minutes: "applied" as const };
      }),
    toggleAgenda: (id, entryId) =>
      mapped(async () => {
        const current = await detailsOf(id, entryId);
        if (!current) throw new MessagingError("not-found");
        await api.request("patch", "/api/v1/meetings/{id}/agenda/{entryId}/details", {
          path: { id, entryId },
          header: { "If-Match": current.tag, "Idempotency-Key": newIdempotencyKey() },
          body: { completed: !current.detail.completed },
        });
      }),
    proposeAgenda: (id, text) =>
      mapped(async () => {
        await api.request("post", "/api/v1/meetings/{id}/agenda", { path: { id }, header: { "Idempotency-Key": newIdempotencyKey() }, body: { id: newId(), text: text.trim() } });
      }),
    decideAgenda: (id, entryId, accept) =>
      mapped(async () => {
        const entries = await list<ApiAgendaEntry>((cursor) => api.request("get", "/api/v1/meetings/{id}/agenda", { path: { id }, query: { cursor, limit: PAGE } }));
        const entry = entries.find((candidate) => candidate.id === entryId);
        if (!entry) throw new MessagingError("not-found");
        await api.request("patch", "/api/v1/meetings/{id}/agenda/{entryId}", {
          path: { id, entryId },
          header: { "If-Match": revisionTag(entry.revision), "Idempotency-Key": newIdempotencyKey() },
          body: { state: accept ? "ACCEPTED" : "REJECTED" },
        });
      }),
    saveNotes: unavailable("meetings have no shared notes"),
    // Uploads stay private to the uploader; sharing as agenda material is the organiser's explicit `/share` (not offered here).
    attach: (id, file) =>
      mapped(async () => {
        const mimeType = UPLOAD_TYPES.find((type) => type === file.blob?.type);
        if (!file.blob || !mimeType || file.linked) throw new MessagingError("invalid", "Meetings API: uploads take txt, pdf, png or jpeg bytes (no linked files)");
        const { data: created } = await api.request("post", "/api/v1/meetings/{id}/attachments", {
          path: { id },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: { id: newId(), filename: file.name, mimeType, expectedSize: file.blob.size, sha256: await sha256(file.blob) },
        });
        const { data: done } = await api.request("post", "/api/v1/meetings/{id}/attachments/{attachmentId}/complete", { path: { id, attachmentId: created.id }, body: file.blob });
        if (done.status !== "READY") throw new MessagingError("invalid", "Meetings API: the attachment was rejected");
      }),
    // The server authorises every read (403 / 404 = no longer mine to see); bytes are streamed, never a storage URL.
    download: (id, fileId) =>
      mapped(async () => {
        const { data: file } = await api.request("get", "/api/v1/meetings/{id}/attachments/{attachmentId}", { path: { id, attachmentId: fileId } });
        if (file.status !== "READY") throw new MessagingError("not-found");
        const { data } = await api.request("get", "/api/v1/meetings/{id}/attachments/{attachmentId}/download", { path: { id, attachmentId: fileId } });
        return { blob: data.type ? data : new Blob([data], { type: file.mimeType }), name: file.filename };
      }),
    // Work meetings only (M-X4): invitees are source-roster actor ids, resolved by the server inside the meeting's space.
    create: (input) =>
      mapped(async () => {
        const id = created.get(input.clientOpId) ?? newId();
        created.set(input.clientOpId, id);
        const event = { title: input.title.trim(), schedule: timed(input.start, input.end) };
        if (input.source.kind === "personal") {
          // Personal (INDEPENDENT) invitees are account ids, which no directory serves (MB-4) → organiser only.
          if (input.inviteeIds.length > 0) throw new MessagingError("unavailable", "Meetings API: personal meeting invitees are account ids that no directory serves");
          const retentionPolicyVersion = await retention().catch((error: unknown) => {
            throw new MessagingError("unavailable", error instanceof Error ? error.message : "No approved retention policy");
          });
          const { data } = await api.request("post", "/api/v1/meetings", {
            header: { "Idempotency-Key": input.clientOpId },
            body: { id, kind: "INDEPENDENT", event, externalUrl: input.link, retentionPolicyVersion },
          });
          return data.id;
        }
        const kind = workKindOf(input.source);
        const { data } = await api.request("post", "/api/v1/meetings", {
          header: { "Idempotency-Key": input.clientOpId },
          body: {
            id,
            kind,
            sourceId: input.source.workspaceId!,
            event,
            externalUrl: input.link,
            participantActorIds: input.inviteeIds,
          },
        });
        return data.id;
      }),
    invitable: (source) =>
      mapped(async () => {
        if (source.kind === "personal") return [];
        const { me, members } = await work.roster(workKindOf(source), source.workspaceId!);
        return members
          .filter((member) => member.state === "ACTIVE" && member.actorId !== me)
          .map((member) => ({ id: member.actorId, name: member.displayName ?? "", initials: initialsOf(member.displayName ?? "") }));
      }),
    // Personal first (account-owned, OD-1 catalog policy at create); work sources only where root access/me reports `meeting.create` (M-X5).
    sources: () =>
      mapped(async () => {
        const { sources, unavailable } = await work.list();
        return {
          sources: [
            { kind: "personal" as const, workspaceId: null, name: "" },
            ...sources.filter((source) => source.capabilities.includes(CAN_CREATE)).map((source) => ({ kind: SOURCE_KIND[source.kind], workspaceId: source.id, name: source.title })),
          ],
          unavailable: unavailable.map((source) => ({ kind: SOURCE_KIND[source.kind], workspaceId: source.id, name: source.title })),
        };
      }),
  };

  /** The latest version, my admission and the people of a meeting's minutes. */
  const minutesContext = async (meetingId: string) => {
    const context = await contextOf(meetingId);
    if (!context) throw new MessagingError("not-found");
    return { ...context, latest: newest(context.versions) };
  };
  const memberIdOf = (members: readonly ApiMeetingMember[], me: ApiMeetingMe, personId: string) =>
    personId === ME.id ? me.memberId : members.find((member) => member.actorId === personId && member.state === "ACTIVE")?.id;
  const versionCall = (meetingId: string, version: ApiVersion) => ({
    path: { id: meetingId, versionId: version.id },
    header: { "If-Match": revisionTag(version.revision), "Idempotency-Key": newIdempotencyKey() },
  });
  const reviewable = async (meetingId: string) => {
    const { latest, me } = await minutesContext(meetingId);
    if (!latest || latest.state !== "IN_REVIEW" || latest.reviewerMemberId !== me.memberId) throw new MessagingError("forbidden");
    return latest;
  };

  /** Task links of the actions of a final version (explicit "Make task" results). */
  const taskLinks = async (meeting: ApiMeeting, version: ApiVersion): Promise<Map<string, ActionItem["task"]>> => {
    const links = new Map<string, ActionItem["task"]>();
    if (version.state !== "FINAL") return links;
    await Promise.all(
      version.actions.map(async (action) => {
        const rows = await orEmpty(list<ApiTaskLink>((cursor) => api.request("get", "/api/v1/meetings/{id}/actions/{actionId}/tasks", { path: { id: meeting.id, actionId: action.id }, query: { cursor, limit: PAGE } })));
        // Personal links only (the one live "Make task" path); work-source tasks open from their workspace.
        const task = rows.find((row) => row.task && (row.personal || !meeting.sourceId))?.task;
        if (task) links.set(action.id, { id: task.id, href: `/personal/tasks/${encodeURIComponent(task.id)}`, workspace: { kind: "personal", workspaceId: null, name: "" } });
      }),
    );
    return links;
  };

  const minutes: MinutesRepository = {
    get: (meetingId) =>
      mapped(async () => {
        const context = await contextOf(meetingId);
        if (!context) return null;
        const { meeting, me, members, versions } = context;
        const latest = newest(versions);
        const person = (memberId: string) =>
          personOf(
            members.find((member) => member.id === memberId),
            me,
          );
        const can = me.capabilities;
        const state = latest?.state;
        const personal = meeting.kind === "INDEPENDENT";
        const tasks = latest ? await taskLinks(meeting, latest) :new Map<string, ActionItem["task"]>();
        const result: Minutes = {
          meetingId,
          status: latest ? STATUS[latest.state] : "draft",
          version: latest?.number ?? 0,
          summary: latest?.minutes ?? "",
          // M-X6 / M-X7: decision proposer, action assignee and due date (meeting members; null when unset).
          decisions: (latest?.decisions ?? []).map((decision) => ({ id: decision.id, text: decision.text, proposedBy: decision.proposedByMemberId ? person(decision.proposedByMemberId) : null })),
          actionItems: (latest?.actions ?? []).map((action) => ({
            id: action.id,
            text: action.title,
            assignee: action.assigneeMemberId ? person(action.assigneeMemberId) : null,
            due: action.dueDate ?? null,
            task: tasks.get(action.id) ?? null,
          })),
          reviews:
            latest?.reviewerMemberId && latest.state !== "DRAFT"
              ? [{ reviewer: person(latest.reviewerMemberId), state: latest.review ? (latest.review.decision === "APPROVE" ? "approved" : "changes") : "pending", comment: latest.review?.reason ?? null }]
              : [],
          versions: [...versions]
            .sort((a, b) => a.number - b.number)
            .map((version) => ({ version: version.number, status: STATUS[version.state], at: version.finalizedAt ?? version.createdAt, by: person(version.authorMemberId), note: version.review?.reason ?? null })),
          personal,
          can: {
            write: can.includes("minutes.draft") && (!latest || state === "DRAFT" || state === "REJECTED"),
            submit: state === "DRAFT" && latest?.authorMemberId === me.memberId,
            review: state === "IN_REVIEW" && latest?.reviewerMemberId === me.memberId,
            // The organiser finalizes an approval; a sole independent owner may self-finalize (the server re-checks).
            finalize: can.includes("meeting.manage") && (state === "APPROVED" || (state === "DRAFT" && personal && members.length === 1)),
            // Live: only independent meetings (Personal tasks) link after the final version; work sources need a release and their task engine.
            makeTask: personal && state === "FINAL",
            // Server rule: the version's author or the organiser, only IN_REVIEW / APPROVED (back to Draft); a final version never reopens.
            withdraw: (state === "IN_REVIEW" || state === "APPROVED") && (latest?.authorMemberId === me.memberId || can.includes("meeting.manage")),
          },
          changesComment: state === "REJECTED" ? (latest?.review?.reason ?? null) : null,
        };
        return result;
      }),

    save: (meetingId, patch) =>
      mapped(async () => {
        const { latest, me, members } = await minutesContext(meetingId);
        const member = (personId: string | undefined) => {
          if (!personId) return null;
          const memberId = memberIdOf(members, me, personId);
          if (!memberId) throw new MessagingError("not-found");
          return memberId;
        };
        // Every version owns its rows: carried-over decisions and actions get fresh ids (global keys); proposer, assignee and due date carry over.
        const opt = <K extends string>(key: K, value: string | null | undefined) => (value ? ({ [key]: value } as Record<K, string>) : {});
        const decisions = patch.decisions
          ? patch.decisions.map((decision) => ({ id: newId(), text: decision.text, ...opt("proposedByMemberId", member(decision.proposedBy?.id)) }))
          : (latest?.decisions ?? []).map((decision) => ({ id: newId(), text: decision.text, ...opt("proposedByMemberId", decision.proposedByMemberId) }));
        const actions = patch.actionItems
          ? patch.actionItems.map((item) => ({ id: newId(), title: item.text, ...opt("assigneeMemberId", member(item.assignee?.id)), ...opt("dueDate", item.due) }))
          : (latest?.actions ?? []).map((action) => ({
              id: newId(),
              title: action.title,
              description: action.description ?? null,
              ...opt("assigneeMemberId", action.assigneeMemberId),
              ...opt("dueDate", action.dueDate),
            }));
        await api.request("post", "/api/v1/meetings/{id}/versions", {
          path: { id: meetingId },
          header: { "Idempotency-Key": newIdempotencyKey() },
          body: {
            id: newId(),
            ...(latest ? { parentId: latest.id } : {}),
            minutes: patch.summary ?? latest?.minutes ?? "",
            decisions,
            actions,
            ...(latest ? { attachments: latest.attachments, contributors: latest.contributors } : {}),
            ...(latest?.reviewerMemberId ? { reviewerMemberId: latest.reviewerMemberId } : {}),
          },
        });
      }),

    submit: (meetingId, reviewerIds) =>
      mapped(async () => {
        if (reviewerIds.length !== 1) throw new MessagingError("invalid", "one-reviewer");
        const { latest, me, members } = await minutesContext(meetingId);
        if (!latest || latest.state !== "DRAFT") throw new MessagingError("forbidden");
        const memberId = memberIdOf(members, me, reviewerIds[0]);
        if (!memberId) throw new MessagingError("not-found");
        let version = latest;
        if (version.reviewerMemberId !== memberId) {
          version = (await api.request("patch", "/api/v1/meetings/{id}/versions/{versionId}/reviewer", { ...versionCall(meetingId, version), body: { memberId } })).data;
        }
        await api.request("post", "/api/v1/meetings/{id}/versions/{versionId}/submit", { ...versionCall(meetingId, version), body: {} });
      }),

    approve: (meetingId, comment) =>
      mapped(async () => {
        // The API stores a reason with every review decision.
        if (!comment?.trim()) throw new MessagingError("invalid", "reason-required");
        const version = await reviewable(meetingId);
        await api.request("post", "/api/v1/meetings/{id}/versions/{versionId}/review", { ...versionCall(meetingId, version), body: { decision: "APPROVE", reason: comment.trim() } });
      }),

    requestChanges: (meetingId, comment) =>
      mapped(async () => {
        const version = await reviewable(meetingId);
        await api.request("post", "/api/v1/meetings/{id}/versions/{versionId}/review", { ...versionCall(meetingId, version), body: { decision: "REJECT", reason: comment.trim() } });
      }),

    finalize: (meetingId) =>
      mapped(async () => {
        const { latest } = await minutesContext(meetingId);
        if (!latest || (latest.state !== "APPROVED" && latest.state !== "DRAFT")) throw new MessagingError("forbidden");
        await api.request("post", "/api/v1/meetings/{id}/versions/{versionId}/finalize", { ...versionCall(meetingId, latest), body: {} });
      }),

    // One attempt with the version's revision: a 409 (changed / finalized meanwhile) is shown, never retried onto newer state.
    withdraw: (meetingId) =>
      mapped(async () => {
        const { latest } = await minutesContext(meetingId);
        if (!latest || (latest.state !== "IN_REVIEW" && latest.state !== "APPROVED")) throw new MessagingError("invalid", "Changed elsewhere");
        await api.request("post", "/api/v1/meetings/{id}/versions/{versionId}/withdraw", { ...versionCall(meetingId, latest), body: {} });
      }),

    linkTask: (meetingId, itemId, task) =>
      mapped(async () => {
        await api.request("post", "/api/v1/meetings/{id}/actions/{actionId}/tasks", {
          path: { id: meetingId, actionId: itemId },
          // One link operation per (meeting, action, task): a retry replays; an already linked action returns its link (never a second one).
          header: { "Idempotency-Key": `minutes-link:${meetingId}:${itemId}:${task.id}` },
          body: { taskId: task.id },
        });
      }),
  };

  return { meetings, minutes };
}
