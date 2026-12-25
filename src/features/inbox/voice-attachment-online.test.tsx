import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isLocalTree } from "@/api/local-tree";
import { renderWithProviders } from "@/test/render";
import { VoiceAttachmentHost } from "./voice-attachment";

// P16 guard: with `isLocalTree()` false (never marked in this file) the host is the unchanged online component.
const calls = vi.hoisted(() => [] as string[]);
vi.mock("@/api/runtime", () => ({
  isLiveApi: () => true,
  getApiClient: () => ({
    request: async (method: string, path: string) => {
      calls.push(`${method.toUpperCase()} ${path}`);
      if (path === "/api/v1/files/voice/{id}/complete") return { data: { status: "READY", download: { url: "/d?expires=1&signature=s" } } };
      return { data: new Blob(["wav"], { type: "audio/wav" }) };
    },
  }),
}));
vi.mock("./voice-cleanup-status", () => ({ VoiceCleanupStatus: () => <p>cleanup-status</p> }));

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:voice"), revokeObjectURL: vi.fn() }));
});
afterEach(() => vi.unstubAllGlobals());

it("uses the server chain and the cleanup status, not the local store", async () => {
  expect(isLocalTree()).toBe(false);
  renderWithProviders(<VoiceAttachmentHost captureId="c1" fileId="f1" />);
  expect(screen.getByText("cleanup-status")).toBeInTheDocument();
  expect(document.querySelector("[data-local-voice-attachment]")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Play recording" }));
  await waitFor(() => expect(document.querySelector("audio")).not.toBeNull());
  expect(calls).toEqual(["POST /api/v1/files/voice/{id}/complete", "GET /api/v1/files/voice/{id}/download"]);
});
