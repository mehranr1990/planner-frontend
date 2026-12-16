import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockSocial } from "@/data/mock/mock-social";
import type { EvidenceNote, LostFoundPost } from "@/data/social-domain";
import { SocialDataProvider } from "@/data/social-provider";
import { SocialError, type SocialRepository } from "@/data/social-repositories";
import { renderWithProviders } from "@/test/render";
import { ClaimPanel } from "./activity-live";

/*
 * SEC-5 (ADR 0064): private Lost & Found evidence and the authorised history.
 * The server decides access; the panel offers it only to the reporter, the
 * claimant or a group moderator and shows a refusal as "not shared".
 */

const ME = { id: "me", name: "Mehran R.", initials: "MR" };
const post = (over: Partial<LostFoundPost> = {}): LostFoundPost => ({
  id: "r1",
  group: { id: "g1", name: "Hikers" },
  kind: "found",
  title: "Blue water bottle",
  note: "",
  by: ME,
  at: "2026-11-10T10:00:00.000Z",
  claim: null,
  confirmedByPoster: false,
  confirmedByClaimer: false,
  resolved: false,
  mine: true,
  contested: false,
  openClaims: 0,
  myClaimId: null,
  serverState: "open",
  ...over,
});
const NOTE: EvidenceNote = { id: "ev1", kind: "IDENTIFYING", label: "Sticker on the lid", note: "", by: ME, at: "2026-11-10T10:00:00.000Z" };

function setup(p: LostFoundPost, refused = false, moderator = false) {
  const base = createMockSocial();
  const refuse = () => Promise.reject(new SocialError("not-found"));
  const lendingServer = {
    ...base.lendingServer,
    claims: vi.fn(async () => []),
    postEvidence: vi.fn(async () => (refused ? refuse() : [NOTE])),
    addPostEvidence: vi.fn(async () => undefined),
    postHistory: vi.fn(async () => (refused ? refuse() : [{ id: "h1", action: "lost-found.reported", by: ME, at: NOTE.at, note: "" }])),
  };
  const repository = { ...base, lendingServer } as unknown as SocialRepository;
  renderWithProviders(
    <SocialDataProvider repository={repository}>
      <ClaimPanel post={p} moderator={moderator} />
    </SocialDataProvider>,
  );
  return lendingServer;
}

describe("SEC-5 Lost & Found private evidence and history", () => {
  it("the reporter reads and adds private evidence and sees the history", async () => {
    const server = setup(post());
    await userEvent.click(screen.getByRole("button", { name: "Private evidence" }));
    expect(await screen.findByText("Sticker on the lid")).toBeInTheDocument();
    expect(screen.getByText(/visible only to the reporter and the claimant/)).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "What identifies it" }), "Dent near the cap");
    await userEvent.click(screen.getByRole("button", { name: "Add evidence" }));
    await waitFor(() => expect(server.addPostEvidence).toHaveBeenCalledWith("r1", { kind: "IDENTIFYING", label: "Dent near the cap", note: "" }));
    await userEvent.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("Reported")).toBeInTheDocument();
  });

  it("someone else's post offers no evidence or history at all", () => {
    const server = setup(post({ mine: false, by: { id: "u2", name: "Ana", initials: "A" } }));
    expect(screen.queryByRole("button", { name: "Private evidence" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "History" })).not.toBeInTheDocument();
    expect(server.postEvidence).not.toHaveBeenCalled();
  });

  it("a claimant whose claim is not agreed yet sees 'not shared', never an empty list, and cannot add", async () => {
    setup(post({ mine: false, myClaimId: "c1", by: { id: "u2", name: "Ana", initials: "A" } }), true);
    await userEvent.click(screen.getByRole("button", { name: "Private evidence" }));
    expect(await screen.findByText("Not shared with you.")).toBeInTheDocument();
    expect(screen.queryByText("No evidence yet.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add evidence" })).not.toBeInTheDocument();
  });

  it("a group moderator gets only the history entry point", async () => {
    setup(post({ mine: false, by: { id: "u2", name: "Ana", initials: "A" } }), false, true);
    expect(screen.queryByRole("button", { name: "Private evidence" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "History" }));
    const row = await screen.findByText("Reported");
    expect(within(row.closest("li")!).getByText("Mehran R.")).toBeInTheDocument();
  });
});
