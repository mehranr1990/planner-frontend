/*
 * P08 SH-5 — files picked in the announcement composer, waiting for "Publish".
 * The announcement repository's `publish` input is fixed (messaging-domain), so
 * the composer parks the picked File objects here under the publish's
 * `clientOpId`; the live `publish` uploads them (create → complete) after the
 * announcement exists and links only files the server marks READY. In memory
 * only, never persisted, cleared once the publish finished.
 */
import { ANNOUNCEMENT_ATTACHMENT_MAX_COUNT, UPLOAD_MAX_BYTES, UPLOAD_MIME_TYPES, uploadMimeType, type UploadMime } from "../file-limits";

const staged = new Map<string, File[]>();

export const stagedAnnouncementFiles = {
  set: (clientOpId: string, files: File[]) => {
    if (files.length) staged.set(clientOpId, files);
    else staged.delete(clientOpId);
  },
  get: (clientOpId: string): File[] => staged.get(clientOpId) ?? [],
  clear: (clientOpId: string) => void staged.delete(clientOpId),
};

/** Announcement limits are the shared server-aligned ones (`@/data/file-limits`): txt / pdf / png / jpeg, 10 MiB, at most 20 per version. */
export const ANNOUNCEMENT_FILE_TYPES = UPLOAD_MIME_TYPES;
export type AnnouncementFileType = UploadMime;
export const ANNOUNCEMENT_FILE_MAX_BYTES = UPLOAD_MAX_BYTES;
export const ANNOUNCEMENT_FILE_MAX_COUNT = ANNOUNCEMENT_ATTACHMENT_MAX_COUNT;

/** The contract mime type of a picked file, or null when it is not an allowed type. */
export const announcementFileType = (file: { name: string; type: string }): AnnouncementFileType | null => uploadMimeType(file);
