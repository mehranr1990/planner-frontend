import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { TaskDetailView } from "./task-detail-view";

/* P06 Task category: an optional Personal-only property row (design / admin / writing / errands, or None). */

afterEach(() => resetToasts());

function renderDetail(id: string) {
  const repositories = createMockRepositories();
  renderWithProviders(
    <DataProvider repositories={repositories}>
      <TaskDetailView id={id} variant="page" closeControl={null} onDismiss={() => {}} />
    </DataProvider>,
  );
  return repositories;
}

describe("TaskDetailView · category", () => {
  it("sets, shows and clears the category of a Personal task", async () => {
    const user = userEvent.setup();
    const repositories = renderDetail("t-read-30-pages");
    const row = await screen.findByRole("button", { name: /Category\s*None/ });
    await user.click(row);
    await user.click(await screen.findByRole("menuitem", { name: "Writing" }));
    await waitFor(async () => expect((await repositories.tasks.get("t-read-30-pages"))?.category).toBe("writing"));
    expect(await screen.findByRole("button", { name: /Category\s*Writing/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Category\s*Writing/ }));
    await user.click(await screen.findByRole("menuitem", { name: "None" }));
    await waitFor(async () => expect((await repositories.tasks.get("t-read-30-pages"))?.category).toBeNull());
  });

  it("has no category control on a Project or Team task", async () => {
    renderDetail("t-reply-katy-brief");
    await screen.findByRole("region", { name: "Properties" });
    expect(screen.queryByRole("button", { name: /Category/ })).not.toBeInTheDocument();
  });
});

describe("TaskDetailView · repeating series", () => {
  it.each([
    ["the series task", undefined, 0],
    ["an occurrence", "s1@2026-10-01", 1],
  ])("offers Reschedule only where it can work: %s", async (_name, recurrenceOccurrenceId, buttons) => {
    const repositories = createMockRepositories();
    const get = repositories.tasks.get.bind(repositories.tasks);
    repositories.tasks.get = async (id) => {
      const task = await get(id);
      return task && { ...task, recurrenceSeriesId: "s1", recurrenceOccurrenceId };
    };
    renderWithProviders(
      <DataProvider repositories={repositories}>
        <TaskDetailView id="t-read-30-pages" variant="page" closeControl={null} onDismiss={() => {}} />
      </DataProvider>,
    );
    await screen.findByRole("region", { name: "Properties" });
    expect(screen.queryAllByRole("button", { name: "Reschedule" })).toHaveLength(buttons);
    expect(screen.queryAllByRole("button", { name: /^Schedule/ })).toHaveLength(buttons);
  });

  it("changes the series task's own date where the repository can", async () => {
    const user = userEvent.setup();
    const repositories = createMockRepositories();
    const get = repositories.tasks.get.bind(repositories.tasks);
    repositories.tasks = Object.assign(Object.create(repositories.tasks), {
      seriesDates: true,
      get: async (id: string) => {
        const task = await get(id);
        return task && { ...task, recurrenceSeriesId: "s1", recurrenceOccurrenceId: undefined };
      },
    });
    const update = vi.spyOn(repositories.tasks, "update");
    renderWithProviders(
      <DataProvider repositories={repositories}>
        <TaskDetailView id="t-read-30-pages" variant="page" closeControl={null} onDismiss={() => {}} />
      </DataProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Reschedule" }));
    const dialog = await screen.findByRole("dialog", { name: "Date of the series task" });
    await user.click(within(dialog).getByRole("button", { name: "Remove the date" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("t-read-30-pages", expect.objectContaining({ date: null, time: null })));
  });
});
