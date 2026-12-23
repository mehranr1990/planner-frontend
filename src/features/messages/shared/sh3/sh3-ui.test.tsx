import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { MessagingError, type MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import type { Sh3Repository } from "@/data/shared/sh3";
import type { SharedRepository } from "@/data/shared/shared-repository";
import { renderWithProviders } from "@/test/render";
import { GlobalNotifications } from "./global-notifications";
import { ConversationNotifications } from "./conversation-notifications";
import { MemberRoleControl } from "./member-role-control";
import { NoticeDeliveries } from "./notice-deliveries";
import { ReceiptDetails } from "./receipt-details";
import { ReceiptSetting } from "./receipt-setting";

/* SH-3 controls: loading / empty / refusal states over a fake Sh3Repository (the adapter's request shape is tested next to it). */

vi.mock("@/components/ui/toast", async (original) => ({ ...(await original<typeof import("@/components/ui/toast")>()), toast: vi.fn() }));
Element.prototype.scrollIntoView ??= () => {};

const CV = "c1";
const NOTIFY = { mode: "all" as const, quietStart: null, quietEnd: null, mentionQuiet: false, revision: 7 };

function fakeSh3(over: { [K in keyof Sh3Repository]?: Partial<Sh3Repository[K]> } = {}): Sh3Repository {
  const unused = () => Promise.reject(new Error("not expected"));
  return {
    members: { list: unused, setRole: unused, ...over.members },
    receipts: { preference: async () => ({ shareReceipts: false, revision: 1 }), setSharing: unused, detail: unused, ...over.receipts },
    notifications: {
      conversation: async () => NOTIFY,
      setConversation: unused,
      global: async () => ({ enabled: false, revision: 3, serverAvailable: false, globalWebPush: false }),
      setGlobal: unused,
      deliveries: unused,
      ...over.notifications,
    },
  };
}

function mount(sh3: Sh3Repository, ui: React.ReactElement) {
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  // The other workstreams' repositories are irrelevant here: only `shared.sh3` is read by these controls.
  const shared = { sh3 } as unknown as SharedRepository;
  const repository: MessagingRepository = { ...base, shared };
  return renderWithProviders(<MessagingDataProvider repository={repository}>{ui}</MessagingDataProvider>);
}

describe("GlobalNotifications (message settings)", () => {
  it("shows the real push state: unavailable on the server, off, switch disabled; no email / quiet-hours / privacy controls", async () => {
    mount(fakeSh3(), <GlobalNotifications />);
    expect(await screen.findByText(/Push is switched off on this server/)).toBeInTheDocument();
    const push = screen.getByRole("switch", { name: "Push alerts for messages" });
    expect(push).not.toBeChecked();
    expect(push).toBeDisabled();
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.queryByText(/last seen/i)).not.toBeInTheDocument();
  });

  it("turning it off sends the change and shows the server's readback, never the requested value", async () => {
    const setGlobal = vi.fn(async () => ({ enabled: true, revision: 5, serverAvailable: true, globalWebPush: true }));
    mount(fakeSh3({ notifications: { global: async () => ({ enabled: true, revision: 4, serverAvailable: true, globalWebPush: true }), setGlobal } }), <GlobalNotifications />);
    const push = await screen.findByRole("switch", { name: "Push alerts for messages" });
    expect(push).toBeChecked();
    await userEvent.click(push);
    await waitFor(() => expect(setGlobal).toHaveBeenCalledWith(false));
    // The (fake) server kept it on: the control still says on.
    await waitFor(() => expect(screen.getByRole("switch", { name: "Push alerts for messages" })).toBeChecked());
  });

  it("a failed load is an error with Try again", async () => {
    mount(fakeSh3({ notifications: { global: () => Promise.reject(new MessagingError("forbidden")) } }), <GlobalNotifications />);
    expect(await screen.findByText("Message notification settings could not be loaded.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("ConversationNotifications", () => {
  it("saves mode and quiet hours as one conditional write and says push is off on this server", async () => {
    const setConversation = vi.fn(async () => ({ ...NOTIFY, mode: "mentions" as const, revision: 8 }));
    mount(fakeSh3({ notifications: { setConversation } }), <ConversationNotifications conversationId={CV} />);
    expect(await screen.findByText(/Push alerts are switched off on this server/)).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save notification settings" });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole("combobox", { name: "Notify me about" }));
    await userEvent.click(await screen.findByRole("option", { name: "Mentions only" }));
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await userEvent.click(save);
    await waitFor(() => expect(setConversation).toHaveBeenCalledWith(CV, { mode: "mentions", quietStart: null, quietEnd: null, mentionQuiet: false }));
  });

  it("a quiet interval needs two different times: the save stays disabled", async () => {
    mount(fakeSh3(), <ConversationNotifications conversationId={CV} />);
    await userEvent.click(await screen.findByRole("switch", { name: /Quiet hours/ }));
    const from = screen.getByLabelText("From");
    const to = screen.getByLabelText("To");
    expect(from).toHaveValue("22:00");
    expect(to).toHaveValue("07:00");
    await userEvent.clear(to);
    expect(screen.getByRole("alert")).toHaveTextContent("Choose two different times.");
    expect(screen.getByRole("button", { name: "Save notification settings" })).toBeDisabled();
  });

  it("a refused load (removed member) is an error state", async () => {
    mount(fakeSh3({ notifications: { conversation: () => Promise.reject(new MessagingError("not-found")) } }), <ConversationNotifications conversationId={CV} />);
    expect(await screen.findByText("Notification settings could not be loaded.")).toBeInTheDocument();
  });
});

describe("ReceiptSetting and ReceiptDetails", () => {
  it("the receipt setting is my own switch and follows the server's readback", async () => {
    const setSharing = vi.fn(async () => ({ shareReceipts: false, revision: 3 }));
    mount(fakeSh3({ receipts: { preference: async () => ({ shareReceipts: true, revision: 2 }), setSharing } }), <ReceiptSetting conversationId={CV} />);
    const toggle = await screen.findByRole("switch", { name: "Share read receipts in this conversation" });
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(setSharing).toHaveBeenCalledWith(CV, false));
  });

  it("details show only the served counts (no names) and the sharing-off state asks me to share", async () => {
    const detail = vi.fn(async () => ({ sharing: true, deliveredCount: 3, readCount: 1 }));
    const first = mount(fakeSh3({ receipts: { detail } }), <ReceiptDetails conversationId={CV} messageId="m1" />);
    await userEvent.click(screen.getByRole("button", { name: "Receipt details" }));
    expect(await screen.findByText("Delivered to 3 people")).toBeInTheDocument();
    expect(screen.getByText("Read by 1 person")).toBeInTheDocument();
    expect(screen.getByText(/Nobody is named/)).toBeInTheDocument();
    first.unmount();

    const setSharing = vi.fn(async () => ({ shareReceipts: true, revision: 2 }));
    mount(fakeSh3({ receipts: { detail: async () => ({ sharing: false, deliveredCount: null, readCount: null }), setSharing } }), <ReceiptDetails conversationId={CV} messageId="m1" />);
    await userEvent.click(screen.getByRole("button", { name: "Receipt details" }));
    expect(await screen.findByText(/aren’t sharing read receipts/)).toBeInTheDocument();
    expect(screen.queryByText(/Delivered to/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Share read receipts" }));
    await waitFor(() => expect(setSharing).toHaveBeenCalledWith(CV, true));
  });

  it("a non-sender is refused by the server and told so", async () => {
    mount(fakeSh3({ receipts: { detail: () => Promise.reject(new MessagingError("forbidden")) } }), <ReceiptDetails conversationId={CV} messageId="m1" />);
    await userEvent.click(screen.getByRole("button", { name: "Receipt details" }));
    expect(await screen.findByText("Only the sender can see receipt details of a message.")).toBeInTheDocument();
  });

  it("is not offered without the live adapter", () => {
    const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
    renderWithProviders(
      <MessagingDataProvider repository={base}>
        <ReceiptDetails conversationId={CV} messageId="m1" />
      </MessagingDataProvider>,
    );
    expect(screen.queryByRole("button", { name: "Receipt details" })).not.toBeInTheDocument();
  });
});

describe("NoticeDeliveries", () => {
  it("opens on demand and shows exactly the served rows", async () => {
    const deliveries = vi.fn(async () => [{ id: "d1", state: "FAILED" as const, attempts: 2, notBefore: "2026-01-02T10:00:00.000Z", code: "PUSH_DISABLED" }]);
    mount(fakeSh3({ notifications: { deliveries } }), <NoticeDeliveries noticeId="n1" />);
    expect(deliveries).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delivery details of this notice" }));
    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(screen.getByText(/2 attempts/)).toBeInTheDocument();
    expect(screen.getByText(/Code: PUSH_DISABLED/)).toBeInTheDocument();
    expect(screen.queryByText("Delivered")).not.toBeInTheDocument();
  });

  it("an empty list is an honest empty state that implies nothing", async () => {
    mount(fakeSh3({ notifications: { deliveries: async () => [] } }), <NoticeDeliveries noticeId="n1" />);
    await userEvent.click(screen.getByRole("button", { name: "Delivery details of this notice" }));
    expect(await screen.findByText(/no delivery records for this notice/)).toBeInTheDocument();
    expect(screen.queryByText("Delivered")).not.toBeInTheDocument();
  });

  it("another person's notice (404) is a refusal, not an empty success", async () => {
    mount(fakeSh3({ notifications: { deliveries: () => Promise.reject(new MessagingError("not-found")) } }), <NoticeDeliveries noticeId="n1" />);
    await userEvent.click(screen.getByRole("button", { name: "Delivery details of this notice" }));
    expect(await screen.findByText("Delivery records are only available for your own notices.")).toBeInTheDocument();
  });
});

describe("MemberRoleControl", () => {
  const roster = [
    { memberId: "mb1", actorId: "a1", name: "Mehran", role: "admin" as const, revision: 4, you: true },
    { memberId: "mb2", actorId: "a2", name: "Sara", role: "member" as const, revision: 2, you: false },
  ];

  it("offers 'make admin' on another member only, sends the change and reports the server's role", async () => {
    const setRole = vi.fn(async () => ({ ...roster[1]!, role: "admin" as const, revision: 3 }));
    mount(fakeSh3({ members: { list: async () => roster, setRole } }), (
      <>
        <MemberRoleControl conversationId={CV} actorId="a1" name="Mehran" />
        <MemberRoleControl conversationId={CV} actorId="a2" name="Sara" />
      </>
    ));
    const button = await screen.findByRole("button", { name: "Make Sara an admin" });
    expect(screen.queryByRole("button", { name: /Mehran/ })).not.toBeInTheDocument();
    await userEvent.click(button);
    await waitFor(() => expect(setRole).toHaveBeenCalledWith(CV, "mb2", "admin"));
  });

  it("a refusal from the server is reported", async () => {
    const setRole = vi.fn(() => Promise.reject(new MessagingError("forbidden")));
    mount(fakeSh3({ members: { list: async () => roster, setRole } }), <MemberRoleControl conversationId={CV} actorId="a2" name="Sara" />);
    await userEvent.click(await screen.findByRole("button", { name: "Make Sara an admin" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "You aren’t allowed to do that.", tone: "danger" }));
  });
});
