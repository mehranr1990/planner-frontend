import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ConversationDetail } from "@/data/messaging-domain";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { InfoPanel } from "./info-panel";

/*
 * SEC-6 in Mock Mode: a member reports → the conversation admin sees it under
 * Reports → resolves it → it reads Resolved; non-admins get no Reports tab.
 * The reporter's identity is never shown.
 */

async function setup() {
  setMockPathname("/messages");
  const server = createMessagingServer({ simulate: false, uploadStepMs: 0 });
  const me = server.as("me");
  const cid = await me.conversations.create({ personIds: ["kian", "harry"], name: "Trip crew", clientOpId: "trip-crew" });
  await server.as("kian").conversations.report(cid, "harassment");
  return { server, me, cid };
}

const render = async (repository: ReturnType<ReturnType<typeof createMessagingServer>["as"]>, cid: string) => {
  const detail = (await repository.conversations.get(cid)) as ConversationDetail;
  return renderWithProviders(
    <MessagingDataProvider repository={repository}>
      <InfoPanel conversation={detail} closeHref={`/messages/${cid}`} backHref="/messages" />
    </MessagingDataProvider>,
  );
};

describe("SEC-6 report review", () => {
  it("the conversation admin reviews and resolves a member's report; the reporter stays anonymous", async () => {
    const { me, cid } = await setup();
    await render(me, cid);
    await userEvent.click(screen.getByRole("tab", { name: "Reports" }));
    const row = (await screen.findByText("About the conversation")).closest("li")!;
    expect(within(row).getByText("Open")).toBeInTheDocument();
    expect(within(row).getByText("Harassment")).toBeInTheDocument();
    expect(within(row).queryByText(/Kian/i)).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "Resolve" }));
    await userEvent.type(within(row).getByRole("textbox"), "Talked to everyone");
    await userEvent.click(within(row).getByRole("button", { name: "Resolve" }));
    await waitFor(async () => expect((await me.conversations.reports(cid))[0]).toMatchObject({ state: "resolved", resolution: "Talked to everyone" }));
    expect(await screen.findByText("Resolved")).toBeInTheDocument();
  });

  it("a member who is not an admin has no Reports tab and the server refuses the list", async () => {
    const { server, cid } = await setup();
    const kian = server.as("kian");
    await render(kian, cid);
    expect(screen.getByRole("tab", { name: "Members" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Reports" })).not.toBeInTheDocument();
    await expect(kian.conversations.reports(cid)).rejects.toMatchObject({ code: "forbidden" });
  });
});
