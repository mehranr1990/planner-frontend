import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { archivedCapabilities } from "@/data/team-domain";
import { teamCapabilities } from "@/data/mock/mock-teams";
import { renderWithProviders } from "@/test/render";
import { setMockPathname, setMockSearch } from "@/test/setup";
import { TeamCalendarScreen } from "./calendar/team-calendar-screen";
import { CheckinsScreen } from "./checkins/checkins-screen";
import { TeamFilesScreen } from "./files/team-files-screen";
import { TeamGoalsScreen } from "./goals/team-goals-screen";
import { PeopleScreen } from "./people/people-screen";
import { PlanningScreen } from "./planning/planning-screen";
import { RecognitionScreen } from "./recognition/recognition-screen";
import { TeamGate } from "./team-gate";
import { TeamWorkScreen } from "./work/team-work-screen";

/*
 * P11: an archived Team is read-only on every screen. Each control that opens a write is absent or disabled
 * (with the reason) when the Team is archived, and unchanged when it is active. The demo state `?state=archived`
 * answers the same lifecycle the Backend serves (state ARCHIVED).
 */

afterEach(() => resetToasts());

function renderAt(module: string, team: string, screen: React.ReactNode, search: string) {
  setMockPathname(`/teams/${team}/${module}`);
  setMockSearch(search);
  return renderWithProviders(<TeamGate>{screen}</TeamGate>);
}

describe("archivedCapabilities", () => {
  it("turns every write off, keeps reads and restore; identity of intent for an active Team", () => {
    const admin = teamCapabilities("admin", "active");
    const archived = archivedCapabilities(admin);
    const writes = Object.entries(archived).filter(([key, value]) => key !== "modules" && key !== "seeBooking" && key !== "restore" && key !== "ownTeam" && value === true);
    expect(writes).toEqual([]);
    expect(archived.modules).toBe(admin.modules);
    expect(archived.seeBooking).toBe(admin.seeBooking);
    expect(archivedCapabilities(teamCapabilities("admin", "archived")).restore).toBe(true);
    expect(archivedCapabilities(teamCapabilities("member", "archived")).restore).toBe(false);
  });
});

describe("Planning · Start from last week", () => {
  const goNextWeek = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "W43" }));
    return screen.findByText("Nothing planned yet");
  };

  it("active: Start from W42 is enabled and opens the review", { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    renderAt("planning", "mobile", <PlanningScreen />, "");
    await goNextWeek(user);
    const start = screen.getByRole("button", { name: "Start from W42" });
    expect(start).toBeEnabled();
    await user.click(start);
    // Shown week W43 -> the review is for W42, not the week before the current one.
    // (the mock only has a review fixture for the week before the current one, so W42 answers "no review").
    expect(await screen.findByText("No review for this week.", {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Review last week" })).toHaveAttribute("aria-checked", "true");
  });

  it("archived: Start from W42 is disabled with an accurate reason; no plan write is offered", { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    renderAt("planning", "mobile", <PlanningScreen />, "state=archived");
    await goNextWeek(user);
    const start = screen.getByRole("button", { name: "Start from W42" });
    expect(start).toBeDisabled();
    expect(start).toHaveAccessibleDescription("Unavailable: this Team is archived.");
    expect(screen.getByText(/This Team is archived, so its plan is read-only/)).toBeInTheDocument();
    expect(screen.queryByText(/Drag tasks from/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit week focus" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Plan for…/ })).not.toBeInTheDocument();
    // Reading last week stays possible; deciding does not.
    await user.click(screen.getByRole("radio", { name: "Review last week" }));
    expect(await screen.findByText("No review for this week.", {}, { timeout: 20_000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Decide for/ })).not.toBeInTheDocument();
  });
});

describe("Work · tasks", () => {
  it("active: quick add and status controls; archived: neither", async () => {
    const active = renderAt("work", "design", <TeamWorkScreen />, "");
    expect(await screen.findByRole("textbox", { name: "Add a team task" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Change status of Critique notes W42" })).toBeInTheDocument();
    active.unmount();

    renderAt("work", "design", <TeamWorkScreen />, "state=archived");
    await screen.findByRole("region", { name: "In this week’s plan" });
    expect(screen.queryByRole("textbox", { name: "Add a team task" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Change status of/ })).not.toBeInTheDocument();
  });
});

describe("Goals", () => {
  it("active: New goal and Update progress; archived: neither", async () => {
    const active = renderAt("goals", "mobile", <TeamGoalsScreen />, "");
    expect(await screen.findByRole("button", { name: "New goal" })).toBeInTheDocument();
    active.unmount();
    renderAt("goals", "mobile", <TeamGoalsScreen />, "state=archived");
    await screen.findByRole("list", { name: "Goals" });
    expect(screen.queryByRole("button", { name: "New goal" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update progress" })).not.toBeInTheDocument();
  });
});

describe("Calendar", () => {
  it("active: New event and RSVP; archived: neither", async () => {
    const active = renderAt("calendar", "design", <TeamCalendarScreen />, "view=week");
    expect(await screen.findByRole("button", { name: "Team event" })).toBeInTheDocument();
    expect(await screen.findByRole("group", { name: "Your answer" })).toBeInTheDocument();
    // P11: the meetings section of the same calendar offers New meeting only while the Team is writable.
    expect(await screen.findByRole("button", { name: /New meeting/ })).toBeInTheDocument();
    active.unmount();
    renderAt("calendar", "design", <TeamCalendarScreen />, "view=week&state=archived");
    await screen.findByRole("heading", { name: "Critique" });
    expect(screen.queryByRole("button", { name: "Team event" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Your answer" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit event" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New meeting/ })).not.toBeInTheDocument();
  });
});

describe("People", () => {
  it("active: Invite and the Invitations tab; archived: neither, and no member menus", async () => {
    const active = renderAt("people", "mobile", <PeopleScreen />, "");
    expect(await screen.findAllByRole("button", { name: "Invite" })).toHaveLength(1);
    expect(screen.getByRole("radiogroup", { name: "People view" })).toBeInTheDocument();
    active.unmount();
    renderAt("people", "mobile", <PeopleScreen />, "state=archived");
    await screen.findByRole("heading", { level: 1, name: "People" });
    expect(screen.queryAllByRole("button", { name: "Invite" })).toHaveLength(0);
    expect(screen.queryByRole("radiogroup", { name: "People view" })).not.toBeInTheDocument();
  });
});

describe("Check-ins", () => {
  it("active: the reply form; archived: none", async () => {
    const active = renderAt("check-ins", "design", <CheckinsScreen />, "");
    expect(await screen.findByLabelText("What did you do?")).toBeInTheDocument();
    active.unmount();
    renderAt("check-ins", "design", <CheckinsScreen />, "state=archived");
    await waitFor(() => expect(screen.getAllByRole("heading").length).toBeGreaterThan(0));
    expect(screen.queryByLabelText("What did you do?")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Make task from blocker" })).not.toBeInTheDocument();
  });
});

describe("Recognition", () => {
  it("active: thanks composer; archived: none", async () => {
    const active = renderAt("recognition", "design", <RecognitionScreen />, "");
    expect(await screen.findByRole("button", { name: "Add a teammate" })).toBeInTheDocument();
    active.unmount();
    renderAt("recognition", "design", <RecognitionScreen />, "state=archived");
    await screen.findByRole("region", { name: "Thanks feed" });
    expect(screen.queryByRole("button", { name: "Add a teammate" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send thanks" })).not.toBeInTheDocument();
  });
});

describe("Files", () => {
  it("active: Upload; archived: none", async () => {
    const active = renderAt("files", "design", <TeamFilesScreen />, "");
    expect(await screen.findByRole("button", { name: "Upload" })).toBeInTheDocument();
    active.unmount();
    renderAt("files", "design", <TeamFilesScreen />, "state=archived");
    await screen.findByRole("navigation", { name: "Folders" });
    expect(screen.queryByRole("button", { name: "Upload" })).not.toBeInTheDocument();
    within(screen.getByRole("navigation", { name: "Folders" }));
  });
});
