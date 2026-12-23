import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockSocial } from "@/data/mock/mock-social";
import type { ActivityDetail } from "@/data/social-domain";
import { SocialDataProvider } from "@/data/social-provider";
import { SocialError, type SocialRepository } from "@/data/social-repositories";
import { renderWithProviders } from "@/test/render";
import { CircleDelete } from "../connections/circle-delete";
import { ItemControls, ParticipantControls, parseCapacity } from "./activity-flow";

/* P07: organiser controls (items with Undo, participants, circle delete) call the repository and show the server's refusal. */

const detail = (manage: boolean) => ({ id: "a1", title: "Trip", server: { manage, state: "planned" } }) as unknown as ActivityDetail;
const ANA = { id: "u-ana", name: "Ana", initials: "A" };

function render(ui: React.ReactNode, patch: Partial<SocialRepository["activityAdmin"]> = {}, circles: Partial<SocialRepository["circles"]> = {}) {
  const base = createMockSocial();
  const repository = { ...base, activityAdmin: { ...base.activityAdmin, ...patch }, circles: { ...base.circles, ...circles } } as unknown as SocialRepository;
  renderWithProviders(<SocialDataProvider repository={repository}>{ui}</SocialDataProvider>);
}

describe("P07 organiser controls", () => {
  it("parseCapacity: empty is no limit; whole numbers from 1; anything else is invalid", () => {
    expect(parseCapacity("")).toBeNull();
    expect(parseCapacity(" 12 ")).toBe(12);
    expect(parseCapacity("0")).toBeUndefined();
    expect(parseCapacity("1.5")).toBeUndefined();
    expect(parseCapacity("-2")).toBeUndefined();
  });

  it("removing an item calls deleteItem; non-organisers see no item controls", async () => {
    const deleteItem = vi.fn(async () => undefined);
    render(<ItemControls activity={detail(true)} itemId="i1" title="Chains" />, { deleteItem });
    await userEvent.click(screen.getByRole("button", { name: "Remove Chains" }));
    await waitFor(() => expect(deleteItem).toHaveBeenCalledWith("a1", "i1"));
  });

  it("a non-organiser gets no controls at all", () => {
    render(<ItemControls activity={detail(false)} itemId="i1" title="Chains" />);
    expect(screen.queryByRole("button", { name: "Remove Chains" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Chains" })).not.toBeInTheDocument();
  });

  it("a checklist author who is not a manager gets exactly the capabilities the server grants", async () => {
    const deleteItem = vi.fn(async () => undefined);
    render(<ItemControls activity={detail(false)} itemId="c1" title="Ropes" canEdit canDelete />, { deleteItem });
    expect(screen.getByRole("button", { name: "Edit Ropes" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove Ropes" }));
    await waitFor(() => expect(deleteItem).toHaveBeenCalledWith("a1", "c1"));
  });

  it("capabilities are independent and an item without any shows nothing, even for a manager-less viewer", () => {
    render(<ItemControls activity={detail(false)} itemId="c2" title="Snacks" canEdit canDelete={false} />);
    expect(screen.getByRole("button", { name: "Edit Snacks" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Snacks" })).not.toBeInTheDocument();
  });

  it("removing a participant confirms, then calls removeParticipant; a refusal shows the server's reason in the dialog", async () => {
    const removeParticipant = vi.fn().mockRejectedValueOnce(new SocialError("conflict", "PARTICIPANT_NOT_CURRENT", "PARTICIPANT_NOT_CURRENT")).mockResolvedValueOnce(undefined);
    render(<ParticipantControls activity={detail(true)} person={ANA} organiser={false} />, { removeParticipant });
    await userEvent.click(screen.getByRole("button", { name: "Remove Ana" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("This person is no longer taking part in the activity.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeParticipant).toHaveBeenCalledTimes(2));
  });

  it("making someone an organiser calls setOrganiser", async () => {
    const setOrganiser = vi.fn(async () => undefined);
    render(<ParticipantControls activity={detail(true)} person={ANA} organiser={false} />, { setOrganiser });
    await userEvent.click(screen.getByRole("button", { name: "Make organiser" }));
    await waitFor(() => expect(setOrganiser).toHaveBeenCalledWith("a1", "u-ana", true));
  });

  it("delete circle confirms first, then calls circles.remove", async () => {
    const remove = vi.fn(async () => undefined);
    render(<CircleDelete circle={{ id: "k1", name: "Close" }} />, {}, { remove });
    await userEvent.click(screen.getByRole("button", { name: "Delete circle Close" }));
    expect(remove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete circle" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("k1"));
  });
});
