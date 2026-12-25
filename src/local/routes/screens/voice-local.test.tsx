import "fake-indexeddb/auto";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markLocalTree } from "@/api/local-tree";
import { renderWithProviders } from "@/test/render";
import { listOutbox, openLocalDb, type LocalDb } from "../../db";
import { createVoiceStore, VoiceCaptureError, type VoiceSource } from "../../files";
import { wavBlob } from "../../files/voice/wav";
import { captureWithVoice } from "../../repos/capture/voice-link";
import { makeRepoContext } from "../../repos/shared/context";
import { LocalVoiceAttachment } from "./voice-attachment-local";
import { LocalVoiceSheetBody } from "./voice-sheet";

// The local voice UI on a real fake-indexeddb database and a fake VoiceSource: no microphone, no network.
let db: LocalDb;
let counter = 0;
let ids = 0;
const ctx = () => makeRepoContext({ today: () => "2026-10-13", now: () => "2026-10-13T14:35:00+03:30", clock: () => 1000, newId: () => `id-${(ids += 1)}` });

/** Pushes 0.2 s of audio at 16 kHz right after start. */
const source = (): VoiceSource => ({
  async start(onChunk) {
    queueMicrotask(() => onChunk(new Float32Array(3200).fill(0.2)));
    return 16000;
  },
  stop() {},
});

beforeEach(async () => {
  markLocalTree();
  counter += 1;
  ids = 0;
  db = await openLocalDb(`acct-voice-ui-${counter}`);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:voice"), revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rows = async () => ({ inbox: await db.table("captureInbox").toArray(), voice: await db.table("localVoiceCaptures").count(), files: await db.table("localFiles").count() });

describe("local voice sheet", () => {
  it("goes idle -> recording -> saving -> saved -> inbox capture, claiming saved only after the commit", async () => {
    const onClose = vi.fn();
    renderWithProviders(<LocalVoiceSheetBody db={db} ctx={ctx()} source={source()} onClose={onClose} />);
    // Idle shows the visible maximum.
    expect(document.querySelector("[data-state='idle']")).not.toBeNull();
    expect(screen.getByText(/327 seconds per recording/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await waitFor(() => expect(document.querySelector("[data-state='recording']")).not.toBeNull());
    expect(screen.getByRole("timer")).toBeInTheDocument();
    expect((await rows()).voice).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Stop and save" }));
    await waitFor(() => expect(document.querySelector("[data-state='saved']")).not.toBeNull());
    expect(screen.getByText(/Recording saved on this device/)).toBeInTheDocument();
    expect((await rows()).voice).toBe(1);
    // Text is optional: empty falls back to the default label.
    await userEvent.click(screen.getByRole("button", { name: "Save to Inbox" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const { inbox } = await rows();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ source: "voice", text: "Voice recording", state: "untriaged" });
    expect(inbox[0]!.voiceFileId).toBeTruthy();
    expect((await listOutbox(db)).map((o) => [o.entityType, o.op])).toEqual([
      ["file", "create"],
      ["voice-capture", "create"],
      ["inboxItem", "create"],
    ]);
  });

  it("shows a denied microphone truthfully and stores nothing", async () => {
    const denied: VoiceSource = {
      async start() {
        throw new VoiceCaptureError("denied", "no");
      },
      stop() {},
    };
    renderWithProviders(<LocalVoiceSheetBody db={db} ctx={ctx()} source={denied} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Start recording" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Microphone access was not allowed");
    expect(await rows()).toMatchObject({ voice: 0, files: 0 });
    // Retry returns to idle.
    await userEvent.click(screen.getByRole("button", { name: "Record again" }));
    expect(document.querySelector("[data-state='idle']")).not.toBeNull();
  });

  it("reports a full device (quota) and keeps nothing: the recording is NOT claimed saved", async () => {
    vi.spyOn(db.table("localVoiceCaptures") as unknown as { add: () => Promise<unknown> }, "add").mockImplementation(async () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    renderWithProviders(<LocalVoiceSheetBody db={db} ctx={ctx()} source={source()} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await userEvent.click(await screen.findByRole("button", { name: "Stop and save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("device storage is full");
    expect(screen.queryByText(/Recording saved on this device/)).toBeNull();
    expect(await rows()).toMatchObject({ voice: 0, files: 0 });
    expect(await db.table("captureInbox").count()).toBe(0);
  });

  it("a failed inbox write keeps the recording and says so; discard removes it after a confirm", async () => {
    renderWithProviders(<LocalVoiceSheetBody db={db} ctx={ctx()} source={source()} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Start recording" }));
    await userEvent.click(await screen.findByRole("button", { name: "Stop and save" }));
    await screen.findByText(/Recording saved on this device/);
    const add = vi.spyOn(db.table("captureInbox") as unknown as { add: () => Promise<unknown> }, "add").mockImplementation(async () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await userEvent.click(screen.getByRole("button", { name: "Save to Inbox" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The recording is still on this device");
    expect(await rows()).toMatchObject({ inbox: [], voice: 1, files: 1 });
    add.mockRestore();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Discard recording" }));
    await waitFor(() => expect(document.querySelector("[data-state='idle']")).not.toBeNull());
    expect(await rows()).toMatchObject({ voice: 0, files: 0 });
  });
});

describe("local voice attachment in the inbox row", () => {
  async function attached() {
    const voice = await createVoiceStore(db, ctx()).save({ blob: wavBlob(new Int16Array(1600).fill(1000), 16000), durationMs: 100, sampleRate: 16000 });
    const item = await captureWithVoice(db, ctx(), { voiceCaptureId: voice.id, text: "memo" });
    return { voice, item };
  }

  it("plays the stored recording after the integrity check", async () => {
    const { voice, item } = await attached();
    renderWithProviders(<LocalVoiceAttachment db={db} ctx={ctx()} inboxId={item.id} fileId={voice.fileId} />);
    await userEvent.click(screen.getByRole("button", { name: "Play recording" }));
    await waitFor(() => expect(document.querySelector("audio")).not.toBeNull());
    expect(document.querySelector("audio")!.getAttribute("src")).toBe("blob:voice");
  });

  it("refuses to play damaged bytes and shows the integrity failure", async () => {
    const { voice, item } = await attached();
    await db.table("localFileBlobs").toCollection().modify((row: { bytes: ArrayBuffer }) => {
      const copy = Uint8Array.from(new Uint8Array(row.bytes));
      copy[100] = (copy[100] ?? 0) ^ 0xff;
      row.bytes = copy.buffer;
    });
    renderWithProviders(<LocalVoiceAttachment db={db} ctx={ctx()} inboxId={item.id} fileId={voice.fileId} />);
    await userEvent.click(screen.getByRole("button", { name: "Play recording" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("damaged");
    expect(document.querySelector("audio")).toBeNull();
  });

  it("remove detaches the capture and purges the recording only after the confirm", async () => {
    const { voice, item } = await attached();
    const onRemoved = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderWithProviders(<LocalVoiceAttachment db={db} ctx={ctx()} inboxId={item.id} fileId={voice.fileId} onRemoved={onRemoved} />);
    const remove = within(screen.getByLabelText("Play recording")).getByRole("button", { name: "Remove recording" });
    await userEvent.click(remove);
    expect(await rows()).toMatchObject({ voice: 1, files: 1 });
    await userEvent.click(remove);
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(await rows()).toMatchObject({ voice: 0, files: 0 });
    expect((await db.table("captureInbox").get(item.id))?.voiceFileId).toBeUndefined();
  });
});
