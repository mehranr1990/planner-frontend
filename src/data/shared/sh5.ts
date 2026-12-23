import { newIdempotencyKey, type ResponseDataIn } from "@/api/client";
import { ApiHttpError } from "@/api/errors";
import type { paths } from "@/api/generated/openapi-p6-messaging";
import { MessagingError } from "../messaging-repositories";
import type { MsgSourceKind } from "../messaging-domain";
import { retryOnConflict, revisionTag } from "../api/api-shared";
import type { SharedContext } from "./context";
import { ANNOUNCEMENT_FILE_MAX_BYTES, announcementFileType } from "./sh5-staging";

/*
 * P08 SH-5 — announcement version controls and attachments (live only).
 * - Pin / unpin (BL-08: untimed only — the API has no pin-until), withdraw and
 *   cancel-schedule are source-manager commands on one VERSION: pin / withdraw
 *   need a PUBLISHED version, cancel-schedule a DRAFT with a SCHEDULED schedule.
 *   Each reads the version fresh, sends If-Match = its revision and a new
 *   Idempotency-Key, and after a 409 re-reads and sends once more.
 * - Attachments belong to the announcement (manager creates / uploads / cancels;
 *   members see only READY files linked to a version published to them).
 *   Bytes go to `…/complete` as application/octet-stream; downloads are
 *   authenticated blob reads (no storage URL exists). With the malware scanner
 *   disabled the server refuses completion — surfaced as such, never as READY.
 * The server is the authority for every permission; nothing is cached across users.
 */

type Version = ResponseDataIn<paths, "/api/v1/announcements/scopes/{kind}/{scopeId}", "get">["items"][number];
type ApiFile = ResponseDataIn<paths, "/api/v1/announcements/{id}/attachments/{attachmentId}", "get">;
type ApiSchedule = ResponseDataIn<paths, "/api/v1/announcements/{id}/versions/{versionId}/schedule", "get">;
type WorkKind = "PROJECT" | "TEAM" | "COMPANY";

export type Sh5FileStatus = ApiFile["status"];
export interface Sh5File {
  id: string;
  filename: string;
  mimeType: ApiFile["mimeType"];
  status: Sh5FileStatus;
  expectedSize: number;
  actualSize: number | null;
  sha256: string | null;
  revision: number;
  createdAt: string;
  uploadExpiresAt: string;
}

/** What one feed card may offer: the version it shows and whether the caller manages the source. */
export interface Sh5CardControl {
  versionId: string;
  /** PUBLISHED: pin / withdraw. SCHEDULED: cancel scheduled publication. */
  state: "PUBLISHED" | "SCHEDULED";
  pinned: boolean;
  attachmentCount: number;
}
export interface Sh5Controls {
  canManage: boolean;
  cards: Record<string, Sh5CardControl>;
}

export interface Sh5Repository {
  /** Per-card controls of one workspace's feed (re-derived from the server's versions every time). */
  controls: (workspaceId: string, kind: MsgSourceKind) => Promise<Sh5Controls>;
  pin: (announcementId: string, versionId: string, pinned: boolean) => Promise<void>;
  withdraw: (announcementId: string, versionId: string) => Promise<void>;
  cancelSchedule: (announcementId: string, versionId: string) => Promise<void>;
  files: {
    list: (announcementId: string) => Promise<Sh5File[]>;
    detail: (announcementId: string, fileId: string) => Promise<Sh5File>;
    /** Creates the upload record (INITIATED). `fileId` makes a retry replay instead of duplicating. */
    create: (announcementId: string, file: File, fileId?: string) => Promise<Sh5File>;
    /** Sends the bytes. With the scanner disabled the server refuses (403 → MessagingError "forbidden"). */
    complete: (announcementId: string, fileId: string, file: Blob) => Promise<Sh5File>;
    /** Aborts an INITIATED upload (If-Match = the file's revision). */
    cancel: (announcementId: string, fileId: string) => Promise<Sh5File>;
    download: (announcementId: string, fileId: string) => Promise<{ blob: Blob; name: string }>;
  };
}

const PAGE = 100;
const WORK_KIND: Partial<Record<MsgSourceKind, WorkKind>> = { project: "PROJECT", team: "TEAM", company: "COMPANY" };
const fileOf = (row: ApiFile): Sh5File => ({
  id: row.id,
  filename: row.filename,
  mimeType: row.mimeType,
  status: row.status,
  expectedSize: row.expectedSize,
  actualSize: row.actualSize,
  sha256: row.sha256,
  revision: row.revision,
  createdAt: row.createdAt,
  uploadExpiresAt: row.uploadExpiresAt,
});
const sha256Of = async (blob: Blob) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export function createApiSh5({ api, mapped, allPages, work }: SharedContext): Sh5Repository {
  const scheduleOf = async (id: string, versionId: string): Promise<ApiSchedule> => {
    try {
      return (await api.request("get", "/api/v1/announcements/{id}/versions/{versionId}/schedule", { path: { id, versionId } })).data;
    } catch (error) {
      if (error instanceof ApiHttpError && (error.status === 403 || error.status === 404)) return null;
      throw error;
    }
  };
  const version = async (id: string, versionId: string) => (await api.request("get", "/api/v1/announcements/{id}/versions/{versionId}", { path: { id, versionId } })).data;

  /** One version command: fresh revision → If-Match, a new key per attempt, one retry after a 409 and a re-read. */
  const command = <T>(id: string, versionId: string, send: (revision: number, key: string) => Promise<T>) =>
    mapped(() => {
      let revision = 0;
      const refresh = async () => void (revision = (await version(id, versionId)).revision);
      return refresh().then(() => retryOnConflict(() => send(revision, newIdempotencyKey()), refresh));
    });

  const fileRevision = async (id: string, fileId: string) => (await api.request("get", "/api/v1/announcements/{id}/attachments/{attachmentId}", { path: { id, attachmentId: fileId } })).data.revision;

  return {
    controls: (workspaceId, kind) =>
      mapped(async () => {
        const scope = WORK_KIND[kind];
        if (!scope) return { canManage: false, cards: {} };
        const versions = await allPages<Version>(
          async (cursor) => (await api.request("get", "/api/v1/announcements/scopes/{kind}/{scopeId}", { path: { kind: scope, scopeId: workspaceId }, query: { cursor, limit: PAGE } })).data,
        );
        const latest = new Map<string, Version>();
        const newestDraft = new Map<string, Version>();
        for (const v of versions) {
          const into = v.state === "PUBLISHED" ? latest : v.state === "DRAFT" ? newestDraft : null;
          if (into && (into.get(v.announcementId)?.number ?? 0) < v.number) into.set(v.announcementId, v);
        }
        const canManage = !!(await work.capabilities(scope, workspaceId))?.includes(scope === "PROJECT" ? "meeting.create" : "announcement.publish");
        const cards: Record<string, Sh5CardControl> = {};
        for (const v of latest.values()) cards[v.announcementId] = { versionId: v.id, state: "PUBLISHED", pinned: v.pinned, attachmentCount: v.attachments.length };
        if (canManage) {
          const drafts = [...newestDraft.values()].filter((draft) => !latest.has(draft.announcementId));
          for (const draft of drafts)
            if ((await scheduleOf(draft.announcementId, draft.id))?.status === "SCHEDULED")
              cards[draft.announcementId] = { versionId: draft.id, state: "SCHEDULED", pinned: false, attachmentCount: draft.attachments.length };
        }
        return { canManage, cards };
      }),

    pin: (id, versionId, pinned) =>
      command(id, versionId, async (revision, key) => {
        await api.request("patch", "/api/v1/announcements/{id}/versions/{versionId}/pin", {
          path: { id, versionId },
          header: { "If-Match": revisionTag(revision), "Idempotency-Key": key },
          body: { pinned },
        });
      }),
    withdraw: (id, versionId) =>
      command(id, versionId, async (revision, key) => {
        await api.request("post", "/api/v1/announcements/{id}/versions/{versionId}/withdraw", {
          path: { id, versionId },
          header: { "If-Match": revisionTag(revision), "Idempotency-Key": key },
          body: {},
        });
      }),
    cancelSchedule: (id, versionId) =>
      command(id, versionId, async (revision, key) => {
        await api.request("post", "/api/v1/announcements/{id}/versions/{versionId}/schedule/cancel", {
          path: { id, versionId },
          header: { "If-Match": revisionTag(revision), "Idempotency-Key": key },
          body: {},
        });
      }),

    files: {
      list: (id) =>
        mapped(async () => (await allPages<ApiFile>(async (cursor) => (await api.request("get", "/api/v1/announcements/{id}/attachments", { path: { id }, query: { cursor, limit: PAGE } })).data)).map(fileOf)),
      detail: (id, fileId) => mapped(async () => fileOf((await api.request("get", "/api/v1/announcements/{id}/attachments/{attachmentId}", { path: { id, attachmentId: fileId } })).data)),
      create: (id, file, fileId) =>
        mapped(async () => {
          const mimeType = announcementFileType(file);
          if (!mimeType) throw new MessagingError("invalid", "Announcement files: txt, pdf, png or jpeg only");
          if (file.size < 1) throw new MessagingError("invalid", "Announcement files: the file is empty");
          if (file.size > ANNOUNCEMENT_FILE_MAX_BYTES) throw new MessagingError("too-large");
          // One attachment operation = one id = one Idempotency-Key (derived from the id): the same file retried with its id replays, a new pick is a new operation.
          const attachmentId = fileId ?? crypto.randomUUID();
          const { data } = await api.request("post", "/api/v1/announcements/{id}/attachments", {
            path: { id },
            header: { "Idempotency-Key": `announcement-file:${attachmentId}` },
            body: { id: attachmentId, filename: file.name.slice(0, 180), mimeType, expectedSize: file.size, sha256: await sha256Of(file) },
          });
          return fileOf(data);
        }),
      complete: (id, fileId, file) =>
        mapped(async () => fileOf((await api.request("post", "/api/v1/announcements/{id}/attachments/{attachmentId}/complete", { path: { id, attachmentId: fileId }, body: file })).data)),
      cancel: (id, fileId) =>
        mapped(() =>
          retryOnConflict(
            async () => fileOf((await api.request("post", "/api/v1/announcements/{id}/attachments/{attachmentId}/cancel", { path: { id, attachmentId: fileId }, header: { "If-Match": revisionTag(await fileRevision(id, fileId)) }, body: {} })).data),
            async () => void (await fileRevision(id, fileId)),
          ),
        ),
      // The server authorises every read; bytes are streamed through this client, no storage URL is ever exposed.
      download: (id, fileId) =>
        mapped(async () => {
          const [{ data }, { data: meta }] = await Promise.all([
            api.request("get", "/api/v1/announcements/{id}/attachments/{attachmentId}/download", { path: { id, attachmentId: fileId } }),
            api.request("get", "/api/v1/announcements/{id}/attachments/{attachmentId}", { path: { id, attachmentId: fileId } }),
          ]);
          return { blob: new Blob([data], { type: meta.mimeType }), name: meta.filename };
        }),
    },
  };
}
