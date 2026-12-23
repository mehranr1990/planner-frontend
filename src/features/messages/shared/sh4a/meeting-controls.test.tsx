import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { MeetingDetail } from "@/data/messaging-domain";
import { MessagingDataProvider } from "@/data/messaging-provider";
import type { MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { Sh4aError, type MeetingControl, type Sh4aRepository } from "@/data/shared/sh4a";
import type { SharedRepository } from "@/data/shared/shared-repository";
import { renderWithProviders } from "@/test/render";
import { Sh4aMeetingControls } from "./meeting-controls";
import { Sh4aFilesPanel } from "./meeting-files";

afterEach(() => resetToasts());

const control = (over: Partial<MeetingControl> = {}): MeetingControl => ({
  id: "m1",
  title: "T",
  description: null,
  state: "ACTIVE",
  revision: 4,
  kind: "PROJECT",
  source: { kind: "project", workspaceId: "p1", name: "P" },
  externalUrl: null,
  myRole: "ORGANIZER",
  myMemberId: "mm1",
  canManage: true,
  busy: { visibility: "NONE" as const, revision: 1 },
  schedule: { kind: "TIMED", timezone: "Asia/Tehran", date: "2026-12-24", start: "09:00", end: "10:00", endDate: "2026-12-24" },
  ...over,
});
const members = [
  { memberId: "mm1", actorId: "a1", name: "Org Person", role: "ORGANIZER" as const, revision: 1, isMe: true },
  { memberId: "mm2", actorId: "a2", name: "Sara Karimi", role: "PARTICIPANT" as const, revision: 5, isMe: false },
];
const detail = { id: "m1", source: { kind: "project", workspaceId: "p1", name: "P" }, myRole: "organizer", canEdit: true } as unknown as MeetingDetail;

function mount(ui: React.ReactElement, sh4a: Partial<Sh4aRepository>) {
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  const repository: MessagingRepository = { ...base, shared: { sh4a: sh4a as Sh4aRepository } as unknown as SharedRepository };
  renderWithProviders(<MessagingDataProvider repository={repository}>{ui}</MessagingDataProvider>);
}
const base = (over: Partial<Sh4aRepository> = {}): Partial<Sh4aRepository> => ({
  control: async () => control(),
  members: async () => members,
  invitations: async () => [],
  files: async () => [],
  ...over,
});

describe("Sh4aMeetingControls", () => {
  it("organiser: removal needs a confirmation, offers no Remove for the organiser row, and uses the member revision", async () => {
    const user = userEvent.setup();
    const removeMember = vi.fn(async () => undefined);
    mount(<Sh4aMeetingControls meeting={detail} />, base({ removeMember }));
    expect(await screen.findByText("Sara Karimi")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(removeMember).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Remove from meeting" }));
    await waitFor(() => expect(removeMember).toHaveBeenCalledWith("m1", { memberId: "mm2", revision: 5 }));
  });

  it("a refusal that still arrives is worded honestly inside the dialog", async () => {
    const user = userEvent.setup();
    mount(<Sh4aMeetingControls meeting={detail} />, base({ removeMember: async () => Promise.reject(new Sh4aError(403, undefined)) }));
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove from meeting" }));
    expect(await screen.findByText(/Only its organiser can/)).toBeInTheDocument();
  });

  it("participant: no organiser controls, only the explanation", async () => {
    mount(<Sh4aMeetingControls meeting={detail} />, base({ control: async () => control({ myRole: "PARTICIPANT", canManage: false }) }));
    expect(await screen.findByText(/Only the organiser can reschedule/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reschedule" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Invite people" })).not.toBeInTheDocument();
    expect(screen.queryByText("Show as busy to others")).not.toBeInTheDocument();
  });

  it("canceled meeting: banner, no write controls", async () => {
    mount(<Sh4aMeetingControls meeting={detail} />, base({ control: async () => control({ state: "CANCELED", canManage: false }) }));
    expect(await screen.findByText("This meeting was canceled")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reschedule" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel meeting" })).not.toBeInTheDocument();
  });

  it("personal meeting: no busy-visibility section", async () => {
    mount(<Sh4aMeetingControls meeting={detail} />, base({ control: async () => control({ kind: "INDEPENDENT", source: null }) }));
    await screen.findByText("People in this meeting");
    expect(screen.queryByText("Show as busy to others")).not.toBeInTheDocument();
  });

  it("busy visibility: sharing asks for consent first, then PUTs with the SERVED revision and shows the answered state", async () => {
    const user = userEvent.setup();
    let served = { visibility: "NONE" as "NONE" | "SOURCE", revision: 1 };
    const setBusyVisibility = vi.fn(async () => (served = { visibility: "SOURCE" as const, revision: 2 }));
    mount(<Sh4aMeetingControls meeting={detail} />, base({ setBusyVisibility, control: async () => control({ busy: served }) }));
    await user.click(await screen.findByRole("button", { name: "Show as busy" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(setBusyVisibility).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Show as busy" }));
    await waitFor(() => expect(setBusyVisibility).toHaveBeenCalledWith("m1", "SOURCE", 1));
    expect(await screen.findByText("Shown as busy time to other members.")).toBeInTheDocument();
  });

  it("reschedule: end before start is blocked locally", async () => {
    const user = userEvent.setup();
    const reschedule = vi.fn(async () => undefined);
    mount(<Sh4aMeetingControls meeting={detail} />, base({ reschedule }));
    await user.click(await screen.findByRole("button", { name: "Reschedule" }));
    const dialog = await screen.findByRole("dialog");
    const end = within(dialog).getByLabelText("Ends");
    await user.clear(end);
    await user.type(end, "08:00");
    expect(within(dialog).getByText("The end time must be after the start time.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save new time" })).toBeDisabled();
    expect(reschedule).not.toHaveBeenCalled();
  });

  it("revoking an accepted invitation warns that the person is removed too", async () => {
    const user = userEvent.setup();
    const revokeInvitation = vi.fn(async () => undefined);
    mount(
      <Sh4aMeetingControls meeting={detail} />,
      base({
        revokeInvitation,
        invitations: async () => [{ id: "i1", recipientActorId: "a2", recipientName: "Sara Karimi", state: "ACCEPTED", revision: 3, expiresAt: "2027-01-01T00:00:00.000Z", acceptedMemberId: "mm2" }],
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/also removes them from the meeting/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Revoke invitation" }));
    await waitFor(() => expect(revokeInvitation).toHaveBeenCalledWith("m1", { id: "i1", revision: 3 }));
  });
});

describe("Sh4aFilesPanel", () => {
  it("an upload refused by the scanner policy is shown as blocked, never as ready", async () => {
    const user = userEvent.setup();
    const upload = vi.fn(async () => Promise.reject(new Sh4aError(403, "UNSCANNED_FILES_BLOCKED")));
    mount(<Sh4aFilesPanel meeting={detail} />, base({ upload }));
    await screen.findByText("No files yet.");
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(input, new File(["abc"], "a.txt", { type: "text/plain" }));
    expect(await screen.findByText(/File checking is unavailable on this server, so files can/)).toBeInTheDocument();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
  });

  it("INITIATED files read 'Awaiting scan' with no share/download; READY own file offers Share", async () => {
    mount(
      <Sh4aFilesPanel meeting={detail} />,
      base({
        files: async () => [
          { id: "f1", name: "wait.txt", mimeType: "text/plain", status: "INITIATED", bytes: 3, revision: 1, shared: false },
          { id: "f2", name: "ok.txt", mimeType: "text/plain", status: "READY", bytes: 3, revision: 2, shared: false },
        ],
      }),
    );
    expect(await screen.findByText("Awaiting scan")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Share with meeting" })).toHaveLength(1);
  });

  it("unsupported type is refused before any request", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const upload = vi.fn();
    mount(<Sh4aFilesPanel meeting={detail} />, base({ upload }));
    await screen.findByText("No files yet.");
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["x"], "a.exe", { type: "application/x-msdownload" }));
    expect(await screen.findByText("Only text, PDF, PNG and JPEG files can be attached.")).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
  });
});
