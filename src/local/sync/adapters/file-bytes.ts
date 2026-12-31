/*
 * The existing upload / download routes, used by the file adapters inside `prepare`. Bytes never pass through /sync;
 * the server's authorization, limits and malware scan apply unchanged. Errors are the sync transport's two kinds.
 */
import { SyncHttpError, SyncNetworkError } from "../transport";

export interface ServerUpload {
  id: string;
  status: string;
  uploadExpiresAt?: string;
}

export type ProjectTarget = { kind: "PROJECT" | "TASK" | "GOAL" | "DOCUMENT"; id: string };

export interface FileBytes {
  /** Idempotent: the same key and body return the same server file. */
  initiate(voice: boolean, body: Record<string, unknown>, key: string): Promise<ServerUpload>;
  /** `bytes` null = only ask whether an earlier upload finished (409 when it has not). */
  complete(voice: boolean, id: string, bytes: Blob | null): Promise<ServerUpload>;
  download(voice: boolean, id: string): Promise<Blob>;
  initiateProject(projectId: string, body: Record<string, unknown>, key: string): Promise<ServerUpload>;
  completeProject(projectId: string, target: ProjectTarget, id: string, bytes: Blob | null): Promise<ServerUpload>;
  /** The revision a new version of this Project file must be added on. */
  projectFileRevision(projectId: string, fileId: string): Promise<number>;
  initiateProjectVersion(projectId: string, fileId: string, revision: number, body: Record<string, unknown>, key: string): Promise<ServerUpload>;
  /** `versionId` = the file itself for its first version. */
  downloadProject(projectId: string, fileId: string, versionId: string): Promise<Blob>;
}

export function createHttpFileBytes(options: { baseUrl: string; fetch?: typeof fetch }): FileBytes {
  const request = options.fetch ?? ((input, init) => fetch(input, init));

  async function call<T>(method: "GET" | "POST", path: string, body?: Blob | Record<string, unknown> | null, key?: string, binary = false, match?: number): Promise<T> {
    const raw = typeof Blob !== "undefined" && body instanceof Blob;
    let response: Response;
    let payload: unknown;
    try {
      response = await request(`${options.baseUrl}/api/v1/${path}`, {
        method,
        credentials: "include",
        cache: "no-store",
        headers: {
          ...(body ? { "Content-Type": raw ? "application/octet-stream" : "application/json" } : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
          ...(match !== undefined ? { "If-Match": `"${match}"` } : {}),
        },
        ...(body ? { body: raw ? (body as Blob) : JSON.stringify(body) } : {}),
      });
      payload = response.ok ? await (binary ? response.blob() : response.json()) : await response.json().catch(() => null);
    } catch {
      throw new SyncNetworkError();
    }
    if (!response.ok) {
      const envelope = payload as { error?: { code?: string; details?: { code?: string }[] }; code?: string } | null;
      // The upload routes' own limit names its header after itself.
      const retry = Number(response.headers.get("Retry-After") ?? response.headers.get("Retry-After-files") ?? "");
      throw new SyncHttpError(response.status, envelope?.error?.details?.[0]?.code ?? envelope?.error?.code ?? envelope?.code, Number.isFinite(retry) && retry > 0 ? retry : undefined);
    }
    return payload as T;
  }

  const personal = (voice: boolean) => (voice ? "files/voice" : "files");

  return {
    initiate: (voice, body, key) => call("POST", `${personal(voice)}/uploads`, body, key),
    complete: (voice, id, bytes) => call("POST", `${personal(voice)}/${id}/complete`, bytes ?? {}),
    async download(voice, id) {
      // A fresh short-lived signed link, used as given and never stored.
      const view = await call<{ download: { url: string } | null }>("POST", `${personal(voice)}/${id}/complete`, {});
      if (!view.download) throw new SyncHttpError(409, "NO_DOWNLOAD_LINK", undefined);
      return call<Blob>("GET", view.download.url.replace(/^\/api\/v1\//, ""), undefined, undefined, true);
    },
    initiateProject: (projectId, body, key) => call("POST", `projects/${projectId}/files`, body, key),
    completeProject: (projectId, target, id, bytes) => call("POST", `projects/${projectId}/content/${target.kind}/${target.id}/files/${id}/complete`, bytes ?? {}),
    projectFileRevision: async (projectId, fileId) => (await call<{ revision: number }>("GET", `projects/${projectId}/files/${fileId}/metadata`)).revision,
    initiateProjectVersion: (projectId, fileId, revision, body, key) => call("POST", `projects/${projectId}/files/${fileId}/versions`, body, key, false, revision),
    downloadProject: (projectId, fileId, versionId) => call("GET", `projects/${projectId}/files/${fileId}/versions/${versionId}/download`, undefined, undefined, true),
  };
}
