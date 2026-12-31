import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createMockRepositories } from "@/data/mock";
import type { Reminder } from "@/data/personal-services";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { ReminderDialog } from "./reminder-dialog";

/** A task the open list leaves out (a repeat's series task) is named; only one that is really gone is called deleted. */
async function renderFor(exists: boolean) {
  const repositories = createMockRepositories();
  const [any] = await repositories.tasks.list({ view: "all" });
  const unlisted = { ...any!, id: "series-task", title: "Water the plants" };
  const get = repositories.tasks.get.bind(repositories.tasks);
  repositories.tasks.get = async (id) => (id === unlisted.id ? (exists ? unlisted : null) : get(id));
  repositories.reminders = { ...repositories.reminders, moveTask: true };
  const reminder: Reminder = { id: "r1", revision: 1, title: "Call", body: null, taskId: unlisted.id, schedule: { kind: "local", day: "2027-01-01", time: "09:00", repeat: null }, channels: ["inApp"], urgent: false, state: "active", nextAt: null, exhausted: false };
  renderWithProviders(
    <DataProvider repositories={repositories}>
      <ReminderDialog open onOpenChange={() => undefined} taskId={null} reminder={reminder} />
    </DataProvider>,
  );
}

describe("reminder task picker", () => {
  it("names a task the list leaves out", async () => {
    await renderFor(true);
    expect((await screen.findAllByText("Water the plants")).length).toBeGreaterThan(0);
  });

  it("says a task that no longer exists is deleted", async () => {
    await renderFor(false);
    expect((await screen.findAllByText(/حذف شده|deleted/i)).length).toBeGreaterThan(0);
  });
});
