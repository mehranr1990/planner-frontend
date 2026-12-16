import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockSocial } from "@/data/mock/mock-social";
import type { ActivityDetail, ActivityServerState } from "@/data/social-domain";
import { SocialDataProvider } from "@/data/social-provider";
import type { SocialRepository } from "@/data/social-repositories";
import { renderWithProviders } from "@/test/render";
import { routerPush } from "@/test/setup";
import { ActivityChatButton } from "./activity-live";

/*
 * SEC-2 (ADR 0062): the live activity Chat uses only the managed activity
 * conversation — join when it exists and I am admitted, open (organiser) when
 * it does not, nothing otherwise — and never creates a private group.
 */

const SERVER: ActivityServerState = {
  state: "planned",
  timezone: "Asia/Tehran",
  manage: false,
  myParticipantId: "p1",
  myRole: "participant",
  reminderMinutes: null,
  offerExpiresAt: null,
  orphaned: false,
  recoverUntil: null,
  successor: null,
  successorIsMe: false,
  conversation: { id: null, managed: false },
  description: "",
};

async function setup(server: Partial<ActivityServerState>) {
  const base = createMockSocial();
  const activity = (await base.activities.get("climbing")) as ActivityDetail;
  const openConversation = vi.fn(async () => undefined);
  const joinConversation = vi.fn(async () => "conv-1");
  const repository = { ...base, activityAdmin: { ...base.activityAdmin, openConversation, joinConversation } } as SocialRepository;
  renderWithProviders(
    <SocialDataProvider repository={repository}>
      <ActivityChatButton activity={{ ...activity, server: { ...SERVER, ...server } }} />
    </SocialDataProvider>,
  );
  return { openConversation, joinConversation };
}

describe("SEC-2 managed activity chat", () => {
  it("an admitted participant joins the managed conversation", async () => {
    const calls = await setup({ conversation: { id: "conv-1", managed: true } });
    await userEvent.click(screen.getByRole("button", { name: "Chat" }));
    await waitFor(() => expect(calls.joinConversation).toHaveBeenCalledWith("climbing"));
    expect(calls.openConversation).not.toHaveBeenCalled();
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/messages/conv-1"));
  });

  it("an organiser opens the managed conversation once, then joins it", async () => {
    const calls = await setup({ manage: true, myRole: "organiser" });
    await userEvent.click(screen.getByRole("button", { name: "Chat" }));
    await waitFor(() => expect(calls.joinConversation).toHaveBeenCalledWith("climbing"));
    expect(calls.openConversation).toHaveBeenCalledWith("climbing");
  });

  it("no managed conversation and not an organiser, or not admitted: no Chat at all", async () => {
    await setup({});
    expect(screen.queryByRole("button", { name: "Chat" })).not.toBeInTheDocument();
  });

  it("a removed or pending person (no admitted role) is never offered the managed chat", async () => {
    await setup({ myRole: null, myParticipantId: null, conversation: { id: "conv-1", managed: true } });
    expect(screen.queryByRole("button", { name: "Chat" })).not.toBeInTheDocument();
  });

  it("a cancelled activity cannot open a new chat", async () => {
    await setup({ state: "cancelled", manage: true, myRole: "organiser" });
    expect(screen.queryByRole("button", { name: "Chat" })).not.toBeInTheDocument();
  });
});
