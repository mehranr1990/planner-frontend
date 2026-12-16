import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createMockSocial } from "@/data/mock/mock-social";
import { SocialDataProvider } from "@/data/social-provider";
import { SocialError, type SocialRepository } from "@/data/social-repositories";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders, type ProvidersRenderOptions } from "@/test/render";
import { setMockParams, setMockPathname, setMockSearch } from "@/test/setup";
import { ActivityScreen } from "./activity/activity-screen";
import { ChallengesScreen } from "./challenges/challenges-screen";
import { ConnectionsScreen } from "./connections/connections-screen";
import { ExpenseDetailScreen } from "./expenses/expense-detail-screen";
import { ActivityExpensesScreen } from "./expenses/expenses-screen";
import { GroupsScreen } from "./groups/groups-screen";
import { MyBalancesScreen } from "./balances/my-balances-screen";
import { SocialHomeScreen } from "./home/social-home-screen";
import { SocialGroupGate } from "./social-gate";

/*
 * Social UI in Mock Mode (focused): the mock server decides access, money
 * and privacy; these check that the screens show exactly that — approved
 * balances only, per-currency totals, discover without private groups,
 * access states, the non-revealing connect copy and Persian RTL money.
 */
function renderSocial(ui: ReactElement, { path = "/social", search = "", params = {}, ...options }: ProvidersRenderOptions & { path?: string; search?: string; params?: Record<string, string> } = {}) {
  setMockPathname(path);
  setMockSearch(search);
  setMockParams(params);
  const repository = createMockSocial();
  return { repository, ...renderWithProviders(<SocialDataProvider repository={repository}>{ui}</SocialDataProvider>, options) };
}

describe("SO-15 home", () => {
  it("shows the next activity card, needs-you items and per-currency balances", async () => {
    renderSocial(<SocialHomeScreen />);
    // The earliest activity I'm going to (weekly climbing, Mon 19 Oct) leads.
    expect(await screen.findByRole("heading", { name: "Climbing gym" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open activity" })).toBeInTheDocument();
    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(within(needs).getByText("Darya N. wants to connect")).toBeInTheDocument();
    const balances = screen.getByRole("region", { name: "Balances" });
    // Never summed across currencies: one total per currency.
    expect(within(balances).getByText("Toman")).toBeInTheDocument();
    expect(within(balances).getByText("Turkish lira")).toBeInTheDocument();
    expect(within(balances).getByText("Euro")).toBeInTheDocument();
  });
});

describe("SO-02 / SO-03 privacy", () => {
  it("connect lookup never reveals whether an account exists", async () => {
    renderSocial(<ConnectionsScreen />, { path: "/social/connections" });
    expect(await screen.findByRole("heading", { name: "Requests" })).toBeInTheDocument();
    expect(screen.getByText(/silent/i, { selector: "p" })).toBeInTheDocument();
  });

  it("discover lists discoverable groups only, as previews", async () => {
    renderSocial(<GroupsScreen />, { path: "/social/groups", search: "tab=discover" });
    expect(await screen.findByRole("heading", { name: "Tehran Runners" })).toBeInTheDocument();
    expect(screen.queryByText("Secret Supper")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Mountain Friends" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Preview only — member names and content stay private.").length).toBeGreaterThan(0);
  });

  it("gate: private groups are not available, requested groups show the preview only", async () => {
    renderSocial(<SocialGroupGate><p>inside</p></SocialGroupGate>, { path: "/social/groups/supper" });
    expect(await screen.findByRole("heading", { name: "This group isn’t available" })).toBeInTheDocument();
    expect(screen.queryByText("inside")).not.toBeInTheDocument();
  });

  it("gate: a join request sees the public preview, never the inside", async () => {
    renderSocial(<SocialGroupGate><p>inside</p></SocialGroupGate>, { path: "/social/groups/darband" });
    expect(await screen.findByRole("heading", { name: "Join requested" })).toBeInTheDocument();
    expect(screen.queryByText("inside")).not.toBeInTheDocument();
  });
});

describe("SO-05 / SO-07 / SO-08 money and RSVP", () => {
  it("activity expenses: proposed is not counted; balance shows approved shares only", async () => {
    renderSocial(<ActivityExpensesScreen />, { path: "/social/activities/alborz/expenses", params: { id: "alborz" } });
    expect((await screen.findAllByText(/^\+9,610,000\s+T$/)).length).toBeGreaterThan(0);
    expect(screen.getByText("Proposed · not counted")).toBeInTheDocument();
    expect(screen.getByText(/approved items only \(19,450,000\s+T\)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settle up" })).toBeInTheDocument();
  });

  it("expense detail: approver can approve a proposal; it then counts", async () => {
    const { repository } = renderSocial(<ExpenseDetailScreen />, { path: "/social/groups/mountain/expenses/x-fuel", params: { id: "mountain", eid: "x-fuel" } });
    await userEvent.click(await screen.findByRole("button", { name: "Approve expense" }));
    expect((await repository.expenses.get("x-fuel")).status).toBe("approved");
    expect((await repository.balances.forScope({ kind: "activity", id: "alborz" })).approvedTotal).toBe(21_250_000);
  });

  it("full activity offers the waitlist instead of a spot", async () => {
    renderSocial(<ActivityScreen />, { path: "/social/activities/futsal", params: { id: "futsal" } });
    expect(await screen.findByText("Full · waitlist")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Join waitlist" }));
    expect(await screen.findByRole("heading", { name: "You’re #1 on the waitlist" })).toBeInTheDocument();
  });
});

describe("SO-17 Persian RTL", () => {
  it("shows Toman with Persian digits and the sign after the number, never a cross-currency total", async () => {
    renderSocial(<MyBalancesScreen />, { path: "/social/balances", preferences: preferencesForLocale("fa") });
    const totals = await screen.findByRole("region", { name: "خالص به تفکیک ارز" });
    expect(within(totals).getByText(/^۱۰٬۰۶۰٬۰۰۰\s+\+\s+تومان$/)).toBeInTheDocument();
    expect(within(totals).getAllByText(/لیر/).length).toBeGreaterThan(0);
  });
});

describe("Social stabilization SO-01 / SO-03", () => {
  function renderWith(ui: ReactElement, tweak: (repo: SocialRepository) => void, { path, params }: { path: string; params: Record<string, string> }) {
    setMockPathname(path);
    setMockSearch("");
    setMockParams(params);
    const repository = createMockSocial();
    tweak(repository);
    return { repository, ...renderWithProviders(<SocialDataProvider repository={repository}>{ui}</SocialDataProvider>) };
  }
  // The public API strips 403 reason codes: the screen sees only "forbidden".
  const notParticipating = () => Promise.reject(new SocialError("forbidden", "FORBIDDEN", "FORBIDDEN"));

  it("SO-01: a Group member who does not take part yet joins explicitly; no RSVP is sent first", async () => {
    const join = vi.fn(async () => {});
    const rsvp = vi.fn();
    renderWith(<ActivityScreen />, (repo) => {
      const mine = repo.activities.mine.bind(repo.activities);
      repo.activities.get = notParticipating;
      repo.activities.mine = async (filter, groupId) => (groupId ? (await mine(filter)).slice(0, 1).map((a) => ({ ...a, id: "ga1", joinable: true })) : []);
      repo.activities.rsvp = rsvp;
      repo.activityAdmin = { ...repo.activityAdmin, join };
    }, { path: "/social/activities/ga1", params: { id: "ga1" } });
    expect(await screen.findByRole("heading", { name: "You’re not in this activity yet" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Join activity" }));
    expect(join).toHaveBeenCalledWith("ga1");
    expect(rsvp).not.toHaveBeenCalled();
  });

  it("SO-01: an invitee answers by RSVP (no join); a 403 not confirmed by my lists offers nothing", async () => {
    const join = vi.fn(async () => {});
    const { unmount } = renderWith(<ActivityScreen />, (repo) => {
      const mine = repo.activities.mine.bind(repo.activities);
      repo.activities.mine = async (filter) => (await mine(filter)).slice(0, 1).map((a) => ({ ...a, id: "inv1", joinable: false, myRsvp: "pending" as const }));
      repo.activities.get = notParticipating;
      repo.activityAdmin = { ...repo.activityAdmin, join };
    }, { path: "/social/activities/inv1", params: { id: "inv1" } });
    expect(await screen.findByRole("heading", { name: "You’re invited" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Going" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Join activity" })).not.toBeInTheDocument();
    unmount();
    renderWith(<ActivityScreen />, (repo) => {
      repo.activities.get = notParticipating;
    }, { path: "/social/activities/x", params: { id: "x" } });
    expect(await screen.findByRole("heading", { name: "This group isn’t available" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Join activity" })).not.toBeInTheDocument();
    expect(join).not.toHaveBeenCalled();
  });

  it("SO-03: New challenge is offered only with settings.manage (Owner / Admin)", async () => {
    const asRole = (editSettings: boolean) => (repo: SocialRepository) => {
      const access = repo.groups.access.bind(repo.groups);
      repo.groups.access = async (id) => {
        const a = await access(id);
        return a.kind === "member" ? { ...a, group: { ...a.group, capabilities: { ...a.group.capabilities, editSettings } } } : a;
      };
    };
    const member = renderWith(<SocialGroupGate><ChallengesScreen /></SocialGroupGate>, asRole(false), { path: "/social/groups/mountain/challenges", params: { id: "mountain" } });
    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New challenge" })).not.toBeInTheDocument();
    member.unmount();
    renderWith(<SocialGroupGate><ChallengesScreen /></SocialGroupGate>, asRole(true), { path: "/social/groups/mountain/challenges", params: { id: "mountain" } });
    expect(await screen.findByRole("button", { name: "New challenge" })).toBeInTheDocument();
  });
});

describe("Social stabilization SO-05", () => {
  it("find-by-email starts off (persisted value) and is enabled / disabled only by an explicit toggle", async () => {
    const { repository } = renderSocial(<ConnectionsScreen />, { path: "/social/connections" });
    const toggle = await screen.findByRole("switch", { name: "Allow others to find me by email" });
    expect(toggle).not.toBeChecked();
    expect(await repository.connections.discoverable()).toBe(false);
    await userEvent.click(toggle);
    expect(await screen.findByRole("switch", { name: "Allow others to find me by email", checked: true })).toBeInTheDocument();
    expect(await repository.connections.discoverable()).toBe(true);
    await userEvent.click(screen.getByRole("switch", { name: "Allow others to find me by email" }));
    expect(await screen.findByRole("switch", { name: "Allow others to find me by email", checked: false })).toBeInTheDocument();
    expect(await repository.connections.discoverable()).toBe(false);
  });
});

describe("SEC-4 block a non-connected requester", () => {
  it("Block on an incoming request confirms, blocks silently and removes the request", async () => {
    const { repository } = renderSocial(<ConnectionsScreen />, { path: "/social/connections" });
    const requests = await screen.findByRole("region", { name: "Requests" });
    const row = within(requests).getByText("Darya N.").closest("li")!;
    await userEvent.click(within(row).getByRole("button", { name: "Block" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Block Darya N.?" });
    expect(within(dialog).getByText("They won’t be able to send you requests. They aren’t told.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    await waitFor(() => expect(within(requests).queryByText("Darya N.")).not.toBeInTheDocument());
    expect((await repository.connections.requests()).map((r) => r.person.name)).not.toContain("Darya N.");
    // Outgoing requests offer no Block (only incoming requesters can be blocked from the request).
    const outgoing = within(requests).getAllByText("Sent").map((label) => label.closest("li")!);
    expect(outgoing.length).toBeGreaterThan(0);
    for (const item of outgoing) expect(within(item).queryByRole("button", { name: "Block" })).not.toBeInTheDocument();
  });
});
