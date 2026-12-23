import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { VoiceAttachment } from "./voice-attachment";

/*
 * P09 caller chain: Inbox voice attachment → POST /files/voice/{id}/complete →
 * GET /files/voice/{id}/download (signed) and PATCH /capture/{id} (detach).
 * The transport is a recording fake; nothing here talks to a server.
 */

const runtime = vi.hoisted(() => ({ calls: [] as { method: string; path: string; init?: Record<string, unknown> }[], handler: null as null | ((method: string, path: string, init?: Record<string, unknown>) => unknown) }));
vi.mock("@/api/runtime", () => ({
  isLiveApi: () => true,
  getApiClient: () => ({
    request: async (method: string, path: string, init?: Record<string, unknown>) => {
      runtime.calls.push({ method, path, init });
      return { data: runtime.handler!(method, path, init) };
    },
  }),
}));
vi.mock("./voice-cleanup-status", () => ({ VoiceCleanupStatus: () => null }));

const FILE = "11111111-1111-4111-8111-111111111111";
const CAPTURE = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  runtime.calls = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:voice"), revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Inbox voice attachment (P09 recorded-caller chain)", () => {
  it("completes then downloads with the signed proof, and plays the blob", async () => {
    runtime.handler = (method, path) => {
      if (path === "/api/v1/files/voice/{id}/complete") return { status: "READY", download: { url: "/api/v1/files/voice/x/download?expires=123&signature=abc" } };
      if (path === "/api/v1/files/voice/{id}/download") return new Blob(["wav"], { type: "audio/wav" });
      throw new Error(`unexpected ${method} ${path}`);
    };
    renderWithProviders(<VoiceAttachment captureId={CAPTURE} fileId={FILE} />);
    await userEvent.click(screen.getByRole("button", { name: "Play recording" }));
    await waitFor(() => expect(document.querySelector("audio")).not.toBeNull());
    expect(runtime.calls.map((call) => `${call.method.toUpperCase()} ${call.path}`)).toEqual(["POST /api/v1/files/voice/{id}/complete", "GET /api/v1/files/voice/{id}/download"]);
    expect(runtime.calls[1]!.init).toMatchObject({ path: { id: FILE }, query: { expires: "123", signature: "abc" } });
  });

  it("shows an error, never a player, when the file is not READY", async () => {
    runtime.handler = () => ({ status: "PENDING", download: null });
    renderWithProviders(<VoiceAttachment captureId={CAPTURE} fileId={FILE} />);
    await userEvent.click(screen.getByRole("button", { name: "Play recording" }));
    await waitFor(() => expect(screen.getByText(/couldn.t|failed|wrong|try again/i)).toBeInTheDocument());
    expect(document.querySelector("audio")).toBeNull();
    expect(runtime.calls.map((call) => call.path)).toEqual(["/api/v1/files/voice/{id}/complete"]);
  });

  it("detaches with the capture revision (If-Match) and voiceFileId null", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    runtime.handler = (method) => (method === "get" ? { id: CAPTURE, revision: 7, voiceFileId: FILE } : { id: CAPTURE, revision: 8, voiceFileId: null });
    const removed = vi.fn();
    renderWithProviders(<VoiceAttachment captureId={CAPTURE} fileId={FILE} onRemoved={removed} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove recording" }));
    await waitFor(() => expect(removed).toHaveBeenCalled());
    const patch = runtime.calls.find((call) => call.method === "patch")!;
    expect(patch.path).toBe("/api/v1/capture/{id}");
    expect(patch.init).toMatchObject({ path: { id: CAPTURE }, header: { "If-Match": '"7"' }, body: { voiceFileId: null } });
  });

  it("does not detach (and reports) when the capture now points at another recording", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    runtime.handler = () => ({ id: CAPTURE, revision: 7, voiceFileId: "33333333-3333-4333-8333-333333333333" });
    const removed = vi.fn();
    renderWithProviders(<VoiceAttachment captureId={CAPTURE} fileId={FILE} onRemoved={removed} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove recording" }));
    await waitFor(() => expect(runtime.calls.some((call) => call.method === "get")).toBe(true));
    expect(runtime.calls.some((call) => call.method === "patch")).toBe(false);
    expect(removed).not.toHaveBeenCalled();
  });
});
