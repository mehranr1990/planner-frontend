import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import fixture from "./file-limits.fixture.json";
import {
  ANNOUNCEMENT_ATTACHMENT_MAX_COUNT,
  IMAGE_MIME_TYPES,
  MEETING_ATTACHMENT_MAX_COUNT,
  MESSAGE_ATTACHMENT_MAX_COUNT,
  UPLOAD_MAX_BYTES,
  UPLOAD_MIME_TYPES,
  UPLOAD_NAME_MAX,
  VOICE_MAX_UPLOAD_BYTES,
  VOICE_MIME_TYPE,
  VOICE_MIN_BYTES,
  checkUpload,
  checkVoiceUpload,
  uploadMimeType,
} from "./file-limits";
import { MEETING_UPLOAD_MAX_BYTES, MEETING_UPLOAD_TYPES } from "./shared/sh4a";
import { ANNOUNCEMENT_FILE_MAX_BYTES, ANNOUNCEMENT_FILE_MAX_COUNT, ANNOUNCEMENT_FILE_TYPES } from "./shared/sh5-staging";
import { VOICE_MAX_BYTES } from "./mock/mock-messaging";

describe("shared attachment limits are pinned to the Backend-derived fixture", () => {
  it("constants equal the fixture", () => {
    expect(UPLOAD_MAX_BYTES).toBe(fixture.fileMaxBytesDefault.value);
    expect([...UPLOAD_MIME_TYPES]).toEqual(fixture.mimeTypes.value);
    expect(VOICE_MIME_TYPE).toBe(fixture.voice.mime);
    expect(VOICE_MIN_BYTES).toBe(fixture.voice.minBytes);
    expect(VOICE_MAX_UPLOAD_BYTES).toBe(fixture.voice.maxBytes);
    expect(UPLOAD_NAME_MAX).toBe(fixture.fileNameMax.value);
    expect(MESSAGE_ATTACHMENT_MAX_COUNT).toBe(fixture.messageAttachmentsMax.value);
    expect(MEETING_ATTACHMENT_MAX_COUNT).toBe(fixture.meetingVersionAttachmentsMax.value);
    expect(ANNOUNCEMENT_ATTACHMENT_MAX_COUNT).toBe(fixture.announcementVersionAttachmentsMax.value);
    expect(UPLOAD_MAX_BYTES).toBeLessThan(fixture.contractMaxExpectedSize.value);
  });

  it("conversation, meeting and announcement paths all use the one constant", () => {
    expect(MEETING_UPLOAD_MAX_BYTES).toBe(UPLOAD_MAX_BYTES);
    expect(ANNOUNCEMENT_FILE_MAX_BYTES).toBe(UPLOAD_MAX_BYTES);
    expect(MEETING_UPLOAD_TYPES).toBe(UPLOAD_MIME_TYPES);
    expect(ANNOUNCEMENT_FILE_TYPES).toBe(UPLOAD_MIME_TYPES);
    expect(ANNOUNCEMENT_FILE_MAX_COUNT).toBe(ANNOUNCEMENT_ATTACHMENT_MAX_COUNT);
    expect(VOICE_MAX_BYTES).toBe(VOICE_MAX_UPLOAD_BYTES);
    expect(IMAGE_MIME_TYPES.every((type) => (UPLOAD_MIME_TYPES as readonly string[]).includes(type))).toBe(true);
  });

  it("checkUpload mirrors the server policy", () => {
    expect(checkUpload({ name: "a.pdf", type: "application/pdf", size: UPLOAD_MAX_BYTES })).toEqual({ ok: true, mime: "application/pdf" });
    expect(checkUpload({ name: "a.pdf", type: "application/pdf", size: UPLOAD_MAX_BYTES + 1 })).toEqual({ ok: false, problem: "too-large" });
    expect(checkUpload({ name: "a.pdf", type: "application/pdf", size: 0 })).toEqual({ ok: false, problem: "empty" });
    expect(checkUpload({ name: "a.exe", type: "application/x-msdownload", size: 5 })).toEqual({ ok: false, problem: "type" });
    expect(checkUpload({ name: "a.webp", type: "image/webp", size: 5 })).toEqual({ ok: false, problem: "type" });
    expect(uploadMimeType({ name: "notes.TXT", type: "" })).toBe("text/plain");
    expect(uploadMimeType({ name: "notes.txt", type: "application/zip" })).toBeNull();
  });

  it("checkVoiceUpload: WAV only, 46 B .. 10 MiB", () => {
    expect(checkVoiceUpload({ type: "audio/wav", size: 46 })).toBeNull();
    expect(checkVoiceUpload({ type: "audio/wav", size: 45 })).toBe("empty");
    expect(checkVoiceUpload({ type: "audio/wav", size: UPLOAD_MAX_BYTES + 1 })).toBe("too-large");
    expect(checkVoiceUpload({ type: "audio/webm", size: 100 })).toBe("type");
  });

  // Runs only on a machine that has the Backend worktree: the fixture itself must still match the Backend source.
  const backend = "D:/New folder/planner-backend-p08";
  it.skipIf(!existsSync(`${backend}/apps/api/src/bootstrap/environment.ts`))("fixture still matches the Backend source", () => {
    const read = (path: string) => readFileSync(`${backend}/${path}`, "utf8");
    expect(read("apps/api/src/bootstrap/environment.ts")).toMatch(/FILE_MAX_BYTES: z\.coerce[\s\S]{0,80}\.default\(10485760\)/);
    const files = read("packages/api-contracts/src/files.ts");
    for (const mime of fixture.mimeTypes.value) expect(files).toContain(`'${mime}'`);
    expect(files).toContain(".max(180)");
    expect(read("packages/api-contracts/src/messaging-media.ts")).toMatch(/\.min\(1\)\s*\.max\(5\)/);
    expect(read("packages/api-contracts/src/voice-files.ts")).toMatch(/min\(46\)\.max\(10485760\)/);
  });
});
