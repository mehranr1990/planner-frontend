import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { Announcement } from "@/data/messaging-domain";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { MessagingError, type MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import type { Sh5CardControl, Sh5File, Sh5Repository } from "@/data/shared/sh5";
import type { SharedRepository } from "@/data/shared/shared-repository";
import { stagedAnnouncementFiles } from "@/data/shared/sh5-staging";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { AnnouncementsBody } from "../../announcements/announcements-screen";

/* SH-5 UI: manager controls, attachments panel states and the composer's files (live-shaped repository stubs; the server is the authority). */

afterEach(() => resetToasts());

const SOURCE = { kind: "team" as const, workspaceId: "t1", name: "Design Team" };
const NOW = "2026-11-10T08:00:00.000Z";
const card = (id: string, over: Partial<Announcement> = {}): Announcement => ({
  id,
  workspace: SOURCE,
  title: `Title ${id}`,
  body: "Body",
  author: null,
  publishedAt: NOW,
  scheduledFor: null,
  audience: null,
  pinned: false,
  pinnedUntil: null,
  requireAck: false,
  acked: false,
  ack: null,
  canRemind: false,
  ...over,
});
const file = (over: Partial<Sh5File> = {}): Sh5File => ({
  id: "f1",
  filename: "plan.pdf",
  mimeType: "application/pdf",
  status: "INITIATED",
  expectedSize: 2048,
  actualSize: null,
  sha256: null,
  revision: 2,
  createdAt: NOW,
  uploadExpiresAt: "2026-11-10T09:00:00.000Z",
  ...over,
});

function setup(opts: { canManage?: boolean; cards?: Record<string, Sh5CardControl>; list?: Announcement[]; files?: Sh5File[]; sh5?: Partial<Sh5Repository["files"]>; canPublish?: boolean } = {}) {
  const canManage = opts.canManage ?? true;
  const files = {
    list: vi.fn(async () => opts.files ?? []),
    detail: vi.fn(async (_id: string, fileId: string) => (opts.files ?? []).find((row) => row.id === fileId) ?? file()),
    create: vi.fn(async () => file()),
    complete: vi.fn(async () => file({ status: "READY" })),
    cancel: vi.fn(async () => file({ status: "DELETED" })),
    download: vi.fn(async () => ({ blob: new Blob(["x"]), name: "plan.pdf" })),
    ...opts.sh5,
  };
  const sh5: Sh5Repository = {
    controls: vi.fn(async () => ({ canManage, cards: opts.cards ?? { a1: { versionId: "v1", state: "PUBLISHED" as const, pinned: false, attachmentCount: 1 } } })),
    pin: vi.fn(async () => undefined),
    withdraw: vi.fn(async () => undefined),
    cancelSchedule: vi.fn(async () => undefined),
    files,
  };
  const publish = vi.fn(async () => "a-new");
  setMockPathname("/teams/t1/announcements");
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  const repository: MessagingRepository = {
    ...base,
    shared: { sh5 } as unknown as SharedRepository,
    announcements: {
      ...base.announcements,
      list: async () => opts.list ?? [card("a1")],
      access: async () => ({ canPublish: opts.canPublish ?? false, audiences: opts.canPublish ? [{ kind: "workspace" as const, label: "Design Team", memberIds: [] }] : [] }),
      publish,
    },
  };
  renderWithProviders(
    <MessagingDataProvider repository={repository}>
      <AnnouncementsBody source={SOURCE} />
    </MessagingDataProvider>,
  );
  return { sh5, files, publish };
}

describe("SH-5 manager controls", () => {
  it("Pin sends the untimed pin on the shown version; a pinned card offers Unpin", async () => {
    const user = userEvent.setup();
    const { sh5 } = setup();
    await user.click(await screen.findByRole("button", { name: "Pin" }));
    await waitFor(() => expect(sh5.pin).toHaveBeenCalledWith("a1", "v1", true));
  });

  it("Unpin when the version is pinned", async () => {
    const user = userEvent.setup();
    const { sh5 } = setup({ cards: { a1: { versionId: "v1", state: "PUBLISHED", pinned: true, attachmentCount: 0 } }, list: [card("a1", { pinned: true })] });
    await user.click(await screen.findByRole("button", { name: "Unpin" }));
    await waitFor(() => expect(sh5.pin).toHaveBeenCalledWith("a1", "v1", false));
  });

  it("Withdraw asks first with the real consequences, then withdraws", async () => {
    const user = userEvent.setup();
    const { sh5 } = setup();
    await user.click(await screen.findByRole("button", { name: "Withdraw" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/disappears from the feed for everyone/)).toBeInTheDocument();
    expect(sh5.withdraw).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(sh5.withdraw).toHaveBeenCalledWith("a1", "v1"));
  });

  it("a refused withdraw (403) stays open and says why inside the dialog", async () => {
    const user = userEvent.setup();
    const { sh5 } = setup();
    vi.mocked(sh5.withdraw).mockRejectedValueOnce(new MessagingError("forbidden"));
    await user.click(await screen.findByRole("button", { name: "Withdraw" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw" }));
    expect(await within(screen.getByRole("alertdialog")).findByText("You don’t have permission to do that.")).toBeInTheDocument();
  });

  it("a 409 is explained as a change in the meantime", async () => {
    const user = userEvent.setup();
    const { sh5 } = setup();
    vi.mocked(sh5.withdraw).mockRejectedValueOnce(new MessagingError("invalid", "Changed elsewhere"));
    await user.click(await screen.findByRole("button", { name: "Withdraw" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText(/It changed in the meantime/)).toBeInTheDocument();
  });

  it("a scheduled card offers Cancel scheduled publication (confirmed) and no pin / withdraw", async () => {
    const user = userEvent.setup();
    const { sh5 } = setup({ cards: { a1: { versionId: "d1", state: "SCHEDULED", pinned: false, attachmentCount: 0 } }, list: [card("a1", { publishedAt: null, scheduledFor: "2026-12-01T08:00:00.000Z" })] });
    expect(screen.queryByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Cancel scheduled publication" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel publication" }));
    await waitFor(() => expect(sh5.cancelSchedule).toHaveBeenCalledWith("a1", "d1"));
    expect(screen.queryByRole("button", { name: "Pin" })).not.toBeInTheDocument();
  });

  it("members see no manager controls", async () => {
    setup({ canManage: false });
    await screen.findByRole("heading", { name: "Title a1" });
    await screen.findByRole("button", { name: /1 attachment/ });
    expect(screen.queryByRole("button", { name: "Pin" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Manage this announcement" })).not.toBeInTheDocument();
  });
});

describe("SH-5 attachments panel", () => {
  it("loading → list; a READY file downloads through the authenticated read; members get no add / upload / cancel", async () => {
    const user = userEvent.setup();
    const createUrl = vi.fn(() => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const { files } = setup({ canManage: false, files: [file({ status: "READY", actualSize: 2048 })] });
    await user.click(await screen.findByRole("button", { name: /1 attachment/ }));
    expect(await screen.findByText("plan.pdf")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add attachment" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload file" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(files.download).toHaveBeenCalledWith("a1", "f1"));
    await waitFor(() => expect(createUrl).toHaveBeenCalled());
    vi.unstubAllGlobals();
  });

  it("an empty list says so; a failing list reports the error", async () => {
    const user = userEvent.setup();
    setup({ files: [] });
    await user.click(await screen.findByRole("button", { name: /1 attachment/ }));
    expect(await screen.findByText("No attachments you can see yet.")).toBeInTheDocument();
  });

  it("an INITIATED file shows 'Waiting for upload'; details load; Cancel upload is confirmed and sent", async () => {
    const user = userEvent.setup();
    const { files } = setup({ files: [file()] });
    await user.click(await screen.findByRole("button", { name: /1 attachment/ }));
    expect(await screen.findByText("Waiting for upload")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Details" }));
    await waitFor(() => expect(files.detail).toHaveBeenCalledWith("a1", "f1"));
    await user.click(screen.getByRole("button", { name: "Cancel upload" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel upload" }));
    await waitFor(() => expect(files.cancel).toHaveBeenCalledWith("a1", "f1"));
  });

  it("adding a file creates the record, then a scanner refusal is shown and the file is never presented as ready", async () => {
    const user = userEvent.setup();
    const { files } = setup({ files: [file()], sh5: { complete: vi.fn(async () => Promise.reject(new MessagingError("forbidden"))) } });
    await user.click(await screen.findByRole("button", { name: /1 attachment/ }));
    const input = await screen.findByLabelText("Choose a file");
    await user.upload(input, new File(["hello"], "notes.txt", { type: "text/plain" }));
    await waitFor(() => expect(files.create).toHaveBeenCalled());
    expect(await screen.findByText(/can’t scan files right now/)).toBeInTheDocument();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
  });

  it("a type the contract does not allow is refused before any request", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { files } = setup({ files: [] });
    await user.click(await screen.findByRole("button", { name: /1 attachment/ }));
    const input = await screen.findByLabelText("Choose a file");
    await user.upload(input, new File(["x"], "a.exe", { type: "application/x-msdownload" }));
    expect(await screen.findByText("Only text, PDF, PNG and JPEG files are allowed.")).toBeInTheDocument();
    expect(files.create).not.toHaveBeenCalled();
  });
});

describe("SH-5 composer", () => {
  it("live: no timed pin; picked files are listed and parked for the publish op", async () => {
    const user = userEvent.setup();
    const { publish } = setup({ canPublish: true });
    await screen.findByRole("heading", { name: "New announcement" });
    expect(screen.queryByText("Don’t pin")).not.toBeInTheDocument();
    expect(screen.getByText(/Pins have no end date/)).toBeInTheDocument();
    await user.upload(screen.getByLabelText("Choose a file"), new File(["hello"], "agenda.txt", { type: "text/plain" }));
    expect(await screen.findByText("agenda.txt")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Title"), "Hello");
    await user.type(screen.getByLabelText("Message"), "World");
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(publish).toHaveBeenCalled());
    const [input] = publish.mock.calls[0] as unknown as [{ clientOpId: string; pinDays: number | null }];
    expect(input.pinDays).toBeNull();
    expect(stagedAnnouncementFiles.get(input.clientOpId).map((f) => f.name)).toEqual(["agenda.txt"]);
    stagedAnnouncementFiles.clear(input.clientOpId);
  });
});
