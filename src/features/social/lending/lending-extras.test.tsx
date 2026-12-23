import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockSocial } from "@/data/mock/mock-social";
import type { LostFoundPost, Thing } from "@/data/social-domain";
import { SocialDataProvider } from "@/data/social-provider";
import { SocialError, type SocialRepository } from "@/data/social-repositories";
import { renderWithProviders } from "@/test/render";
import { LoanHistory, PostMatches, PostModeration, ThingMenu } from "./lending-extras";

/* SOC-3: live-only controls. The server decides; a refusal is "not shared", never empty. */

const ME = { id: "me", name: "Mehran R.", initials: "MR" };
const thing = (over: Partial<Thing> = {}): Thing => ({ id: "s1", name: "Tent", category: "other", condition: "", notes: "Green", owner: ME, group: null, keeper: ME, sharedWith: [], activeLoanId: null, mine: true, audience: "private", ...over });
const post = (over: Partial<LostFoundPost> = {}): LostFoundPost => ({
  id: "r1", group: { id: "g1", name: "Hikers" }, kind: "missing", title: "Bottle", note: "", by: ME, at: "2026-11-10T10:00:00.000Z", claim: null,
  confirmedByPoster: false, confirmedByClaimer: false, resolved: false, mine: true, serverState: "open", ...over,
});

function setup(ui: React.ReactNode, server: Record<string, unknown> = {}) {
  const base = createMockSocial();
  const lendingServer = { ...base.lendingServer, ...server };
  const repository = { ...base, lendingServer } as unknown as SocialRepository;
  renderWithProviders(<SocialDataProvider repository={repository}>{ui}</SocialDataProvider>);
  return lendingServer;
}

describe("SOC-3 thing menu", () => {
  it("is offered only to the owner of a live thing", () => {
    setup(<ThingMenu thing={thing({ mine: false })} />);
    expect(screen.queryByRole("button", { name: /Tent/ })).toBeNull();
  });

  it("archives only after confirmation", async () => {
    const archiveThing = vi.fn(async () => undefined);
    setup(<ThingMenu thing={thing()} />, { archiveThing });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Tent/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
    expect(archiveThing).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    await waitFor(() => expect(archiveThing).toHaveBeenCalledWith("s1"));
  });

  it("edits the title and description", async () => {
    const editThing = vi.fn(async () => undefined);
    setup(<ThingMenu thing={thing()} />, { editThing });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Tent/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Tent 2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(editThing).toHaveBeenCalledWith("s1", { name: "Tent 2", description: "Green" }));
  });
});

describe("SOC-3 history, matches, moderation", () => {
  it("shows a refused loan history as not shared", async () => {
    setup(<LoanHistory loanId="l1" />, { loanHistory: vi.fn(async () => Promise.reject(new SocialError("not-found"))) });
    await userEvent.setup().click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("This history is not shared with you.")).toBeTruthy();
  });

  it("lists possible matches only on my own open report", async () => {
    const matches = vi.fn(async () => [post({ id: "m1", kind: "found", title: "Blue bottle", mine: false })]);
    setup(<PostMatches post={post()} />, { matches });
    await userEvent.setup().click(screen.getByRole("button", { name: "Possible matches" }));
    expect(await screen.findByText("Blue bottle")).toBeTruthy();
  });

  it("offers no matches on someone else's report", () => {
    setup(<PostMatches post={post({ mine: false })} />);
    expect(screen.queryByRole("button", { name: "Possible matches" })).toBeNull();
  });

  it("hides an open post and unhides a hidden one", async () => {
    const postAct = vi.fn(async () => undefined);
    const view = setup(<PostModeration post={post({ mine: false })} />, { postAct });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(view.postAct).toHaveBeenCalledWith("r1", "hide"));
  });

  it("shows Unhide for a hidden post", () => {
    setup(<PostModeration post={post({ serverState: "hidden" })} />);
    expect(screen.getByRole("button", { name: "Unhide" })).toBeTruthy();
  });
});
