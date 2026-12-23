import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { ConversationDetail } from "@/data/messaging-domain";
import { MessagingDataProvider } from "@/data/messaging-provider";
import type { MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { Sh6Error, type Sh6Repository } from "@/data/shared/sh6";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { Sh6ChannelNew, Sh6AddPeople } from "./sh6-mounts";

afterEach(() => resetToasts());

const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";
const source = { kind: "team", workspaceId: "t1", name: "Design Team" } as const;

function fake(over: Partial<Sh6Repository> = {}): Sh6Repository {
  return {
    workspace: vi.fn(async (s) => ({ source: s, canCreate: true, roster: [{ actorId: A1, name: "Ada" }, { actorId: A2, name: "Bo" }] })),
    createChannel: vi.fn(async (input) => ({ id: "c1", invited: input.actorIds.length })),
    invitable: vi.fn(async () => ({ candidates: [{ actorId: A2, name: "Bo" }], pending: 2 })),
    invite: vi.fn(async () => ({ id: "i1", state: "PENDING" })),
    ...over,
  };
}

function render(ui: React.ReactElement, sh6?: Sh6Repository) {
  setMockPathname("/teams/t1/channels");
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  const repository = (sh6 ? { ...base, shared: { sh6 } } : base) as unknown as MessagingRepository;
  renderWithProviders(<MessagingDataProvider repository={repository}>{ui}</MessagingDataProvider>);
}

describe("SH-6 channel creation", () => {
  it("creates with the chosen roster actor ids and keeps one operation id", async () => {
    const user = userEvent.setup();
    const sh6 = fake();
    render(<Sh6ChannelNew source={source} onDone={() => undefined} fallback={<p>legacy</p>} />, sh6);
    await user.type(await screen.findByLabelText("Channel name"), "launch");
    await user.click(screen.getByRole("checkbox", { name: "Bo" }));
    await user.click(screen.getByRole("button", { name: "Create channel" }));
    await waitFor(() => expect(sh6.createChannel).toHaveBeenCalledTimes(1));
    expect(sh6.createChannel).toHaveBeenCalledWith(expect.objectContaining({ title: "launch", actorIds: [A2], source: { kind: "team", workspaceId: "t1" } }));
  });

  it("offers no form when the server hint says the member cannot create", async () => {
    render(<Sh6ChannelNew source={source} onDone={() => undefined} fallback={<p>legacy</p>} />, fake({ workspace: vi.fn(async (s) => ({ source: s, canCreate: false, roster: [] })) }));
    expect(await screen.findByText("Only workspace owners and admins can create channels here.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create channel" })).not.toBeInTheDocument();
  });

  it("shows a server refusal and does not report success", async () => {
    const user = userEvent.setup();
    render(<Sh6ChannelNew source={source} onDone={() => undefined} fallback={<p>legacy</p>} />, fake({ createChannel: vi.fn(async () => Promise.reject(new Sh6Error("forbidden"))) }));
    await user.type(await screen.findByLabelText("Channel name"), "launch");
    await user.click(screen.getByRole("button", { name: "Create channel" }));
    expect(await screen.findByText(/You are not allowed to do this/)).toBeInTheDocument();
  });

  it("a roster read refusal is shown with a retry, never an empty form", async () => {
    render(<Sh6ChannelNew source={source} onDone={() => undefined} fallback={<p>legacy</p>} />, fake({ workspace: vi.fn(async () => Promise.reject(new Sh6Error("not-found"))) }));
    expect(await screen.findByText(/no longer available to you/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("uses the existing sheet in Mock Mode (no shared repository)", () => {
    render(<Sh6ChannelNew source={source} onDone={() => undefined} fallback={<p>legacy</p>} />);
    expect(screen.getByText("legacy")).toBeInTheDocument();
  });
});

describe("SH-6 roster invitations", () => {
  const channel = { id: "c1", kind: "channel", title: "launch", source } as unknown as ConversationDetail;

  it("lists only people not in the channel, shows pending count, invites by actor id", async () => {
    const user = userEvent.setup();
    const sh6 = fake();
    render(<Sh6AddPeople conversation={channel} onClose={() => undefined} fallback={<p>legacy</p>} />, sh6);
    expect(await screen.findByText("2 invitations are still waiting for an answer.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Ada" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Bo" }));
    await user.click(screen.getByRole("button", { name: "Send invitations" }));
    await waitFor(() => expect(sh6.invite).toHaveBeenCalledWith("c1", A2));
  });

  it("a refused invitation stays selected for retry and is reported", async () => {
    const user = userEvent.setup();
    const sh6 = fake({ invite: vi.fn(async () => Promise.reject(new Sh6Error("conflict"))) });
    render(<Sh6AddPeople conversation={channel} onClose={() => undefined} fallback={<p>legacy</p>} />, sh6);
    await user.click(await screen.findByRole("checkbox", { name: "Bo" }));
    await user.click(screen.getByRole("button", { name: "Send invitations" }));
    expect(await screen.findByText(/already invited/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Bo" })).toBeChecked();
  });

  it("falls back to the existing dialog without a shared repository", () => {
    render(<Sh6AddPeople conversation={channel} onClose={() => undefined} fallback={<p>legacy</p>} />);
    expect(screen.getByText("legacy")).toBeInTheDocument();
  });
});
