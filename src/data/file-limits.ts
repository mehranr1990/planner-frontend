/*
 * P08 correction 7 — the ONE place for attachment limits shared by conversation, meeting and
 * announcement files. Values mirror the real server:
 *   - Backend `bootstrap/environment.ts` FILE_MAX_BYTES default 10 MiB (the contract schema allows up to
 *     100 MiB but `FilesService.initiate` refuses anything above FILE_MAX_BYTES with 413);
 *   - contract `FileMimeSchema`: text/plain, application/pdf, image/png, image/jpeg;
 *   - voice: `VoiceFileUploadSchema` audio/wav only, 46 B .. 10 MiB (`wav-policy.ts`);
 *   - counts: media message 5 attachments (`MediaMessageCreateSchema`), meeting minutes version 20
 *     (`attachments: .max(20)`), announcement version 20; file names 1..180 chars.
 * Pinned to a Backend-derived fixture by `file-limits.test.ts`.
 */
export const MIB = 1024 * 1024;
export const UPLOAD_MAX_BYTES = 10 * MIB;
export const UPLOAD_MIME_TYPES = ["text/plain", "application/pdf", "image/png", "image/jpeg"] as const;
export type UploadMime = (typeof UPLOAD_MIME_TYPES)[number];
export const IMAGE_MIME_TYPES = ["image/png", "image/jpeg"] as const;
export const VOICE_MIME_TYPE = "audio/wav";
export const VOICE_MIN_BYTES = 46;
export const VOICE_MAX_UPLOAD_BYTES = UPLOAD_MAX_BYTES;
export const UPLOAD_NAME_MAX = 180;
export const MESSAGE_ATTACHMENT_MAX_COUNT = 5;
export const MEETING_ATTACHMENT_MAX_COUNT = 20;
export const ANNOUNCEMENT_ATTACHMENT_MAX_COUNT = 20;

const EXTENSION: Record<string, UploadMime> = { txt: "text/plain", pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };

/** The contract mime type of a picked file, or null when it is not an allowed type (an empty declared type falls back to the extension). */
export function uploadMimeType(file: { name: string; type: string }): UploadMime | null {
  const declared = UPLOAD_MIME_TYPES.find((type) => type === file.type);
  if (declared) return declared;
  if (file.type) return null;
  return EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

export type UploadProblem = "type" | "empty" | "too-large";

/** Client-side mirror of the server file policy for a document/image upload (the server stays the authority). */
export function checkUpload(file: { name: string; type: string; size: number }): { ok: true; mime: UploadMime } | { ok: false; problem: UploadProblem } {
  const mime = uploadMimeType(file);
  if (!mime) return { ok: false, problem: "type" };
  if (file.size < 1) return { ok: false, problem: "empty" };
  if (file.size > UPLOAD_MAX_BYTES) return { ok: false, problem: "too-large" };
  return { ok: true, mime };
}

/** Client-side mirror of the voice policy: audio/wav, 46 B .. 10 MiB. */
export function checkVoiceUpload(file: { type: string; size: number }): UploadProblem | null {
  if (file.type !== VOICE_MIME_TYPE) return "type";
  if (file.size < VOICE_MIN_BYTES) return "empty";
  if (file.size > VOICE_MAX_UPLOAD_BYTES) return "too-large";
  return null;
}
