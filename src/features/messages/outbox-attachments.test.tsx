import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { MessagingError, type MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { renderWithProviders } from "@/test/render";
import { resetOutbox, useOutbox, useSendMessage } from "./outbox";

vi.mock("@/components/ui/toast", async (original) => ({ ...(await original<typeof import("@/components/ui/toast")>()), toast: vi.fn() }));

/* SH-3: a send whose file the server refused says why (once), keeps the "failed" entry and never shows it as sent. */

function Probe({ attachments, onDiscard }: { attachments: boolean; onDiscard?: boolean }) {
  const sender = useSendMessage();
  const entries = useOutbox("c1");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void sender.send({
            clientOpId: "op-1",
            conversationId: "c1",
            body: "hi",
            ...(attachments ? { attachments: [{ id: "a1", kind: "file" as const, name: "x.txt", bytes: 3, mime: "text/plain", shareable: true }] } : {}),
          })
        }
      >
        send
      </button>
      <p>{entries.map((entry) => entry.status).join(",")}</p>
      {onDiscard ? <button type="button" onClick={() => entries.forEach((entry) => sender.discard(entry.clientOpId))}>discard</button> : null}
    </>
  );
}

function mount(error: unknown, attachments: boolean, release?: () => Promise<void>) {
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  const repository: MessagingRepository = { ...base, messages: { ...base.messages, send: () => Promise.reject(error), ...(release ? { releaseAttachments: release } : {}) } };
  renderWithProviders(
    <MessagingDataProvider repository={repository}>
      <Probe attachments={attachments} onDiscard={Boolean(release)} />
    </MessagingDataProvider>,
  );
}

describe("outbox: refused attachment", () => {
  afterEach(() => {
    resetOutbox();
    vi.mocked(toast).mockClear();
  });

  it("explains a file the server did not accept and keeps the entry failed", async () => {
    mount(new MessagingError("policy", "attachment-blocked"), true);
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "danger", title: expect.stringContaining("did not accept this file") })));
    expect(screen.getByText("failed")).toBeInTheDocument();
  });

  it("a plain text failure keeps the existing 'Not sent' mark without an extra toast", async () => {
    mount(new MessagingError("unavailable"), false);
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByText("failed")).toBeInTheDocument());
    expect(toast).not.toHaveBeenCalled();
  });

  it("discarding a failed send with files releases what the server already holds for them (8a)", async () => {
    const release = vi.fn(() => Promise.resolve());
    mount(new MessagingError("unavailable"), true, release);
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByText("failed")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "discard" }));
    expect(release).toHaveBeenCalledWith("c1", [expect.objectContaining({ id: "a1" })]);
  });
});
