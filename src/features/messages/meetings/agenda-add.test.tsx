import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { MessagingError, type MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { MeetingPage } from "./meeting-page";

vi.mock("@/components/shell/invitations-notice-section", () => ({ useHasUnreadInvitations: () => false, InvitationsNoticeSection: () => null }));

/* P08 correction 6 (UI): agenda add with locked minutes, error reporting and retry identity. */

afterEach(() => resetToasts());

function render(ui: ReactElement, addAgenda: MessagingRepository["meetings"]["addAgenda"], minutesStatus: "draft" | "final") {
  setMockPathname("/messages/meetings/mt-retro");
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  const repository: MessagingRepository = {
    ...base,
    meetings: { ...base.meetings, addAgenda, get: async (id) => ({ ...(await base.meetings.get(id))!, minutesStatus, canEditAgenda: true, agenda: [] }) },
  };
  renderWithProviders(<MessagingDataProvider repository={repository}>{ui}</MessagingDataProvider>);
}

describe("meeting agenda add", () => {
  it("FINAL minutes: the minutes field is locked with a hint, the item is added without minutes and the outcome is reported", async () => {
    const user = userEvent.setup();
    const addAgenda = vi.fn(async () => ({ minutes: "locked" as const }));
    render(<MeetingPage id="mt-retro" />, addAgenda, "final");
    expect(await screen.findByText(/Planned minutes are locked while the minutes are under review or final/)).toBeInTheDocument();
    expect(screen.getByLabelText("Minutes")).toBeDisabled();
    await user.type(screen.getByLabelText("Agenda item"), "Budget");
    await user.click(screen.getByRole("button", { name: "Add agenda item" }));
    await waitFor(() => expect(addAgenda).toHaveBeenCalledWith("mt-retro", "Budget", 0, expect.any(String)));
    expect(await screen.findByText(/Its planned minutes were not saved/)).toBeInTheDocument();
  });

  it("a failed add is reported (never silent) and the retry of the same entry reuses the same operation id", async () => {
    const user = userEvent.setup();
    const addAgenda = vi.fn().mockRejectedValueOnce(new MessagingError("unavailable")).mockResolvedValueOnce({ minutes: "applied" });
    render(<MeetingPage id="mt-retro" />, addAgenda, "draft");
    await user.type(await screen.findByLabelText("Agenda item"), "Budget");
    await user.click(screen.getByRole("button", { name: "Add agenda item" }));
    expect(await screen.findByText("Not available yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add agenda item" }));
    await waitFor(() => expect(addAgenda).toHaveBeenCalledTimes(2));
    expect(addAgenda.mock.calls[1]![3]).toBe(addAgenda.mock.calls[0]![3]);
    await waitFor(() => expect(screen.getByLabelText("Agenda item")).toHaveValue(""));
  });

  it("editing the entry after a failure is a new operation (new id)", async () => {
    const user = userEvent.setup();
    const addAgenda = vi.fn().mockRejectedValueOnce(new MessagingError("unavailable")).mockResolvedValueOnce({ minutes: "applied" });
    render(<MeetingPage id="mt-retro" />, addAgenda, "draft");
    await user.type(await screen.findByLabelText("Agenda item"), "Budget");
    await user.click(screen.getByRole("button", { name: "Add agenda item" }));
    await waitFor(() => expect(addAgenda).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText("Agenda item"), " v2");
    await user.click(screen.getByRole("button", { name: "Add agenda item" }));
    await waitFor(() => expect(addAgenda).toHaveBeenCalledTimes(2));
    expect(addAgenda.mock.calls[1]![3]).not.toBe(addAgenda.mock.calls[0]![3]);
  });
});
