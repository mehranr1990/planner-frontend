import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { MessagingError, type MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { MessageSettingsScreen } from "./message-settings-screen";

/* FND-8 / BL-14: when the API has no global messaging settings, only the supported blocked list is offered. */

describe("FND-8 · /messages/settings without global settings in the API", () => {
  it("shows the blocked list only: no privacy, last seen, typing, who-can-DM or quiet-hours controls", async () => {
    setMockPathname("/messages/settings");
    const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
    const repository: MessagingRepository = {
      ...base,
      settings: { ...base.settings, get: () => Promise.reject(new MessagingError("unavailable", "Messaging API: no global settings")), blocked: async () => [] },
    };
    renderWithProviders(
      <MessagingDataProvider repository={repository}>
        <MessageSettingsScreen />
      </MessagingDataProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Blocked people" })).toBeInTheDocument();
    expect(await screen.findByText("Notifications and link previews are set in each conversation’s info.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Privacy" })).not.toBeInTheDocument();
  });
});
