import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { setMockPathname, setMockSearch } from "@/test/setup";
import { TaskDraftPersistenceProvider, type TaskDraftPersistence } from "./draft-persistence";
import type { TaskDraft } from "./create-draft";
import { TaskCreateScreen } from "./task-create-screen";

function open(persistence: TaskDraftPersistence) {
  setMockPathname("/personal/tasks/create");
  setMockSearch("");
  return renderWithProviders(
    <TaskDraftPersistenceProvider value={persistence}>
      <TaskCreateScreen />
    </TaskDraftPersistenceProvider>,
  );
}

describe("Task create — durable draft seam (P13 condition 2)", () => {
  it("restores a stored draft, mirrors every change, and clears it after a successful create", async () => {
    const user = userEvent.setup();
    const update = vi.fn<(d: TaskDraft | null) => void>();
    const clear = vi.fn();
    const saved = { title: "restored title" } as TaskDraft;
    open({ load: async () => saved, update, clear });
    expect(await screen.findByDisplayValue("restored title")).toBeInTheDocument();
    // The empty initial form must not have cleared the stored draft before it was restored.
    expect(update.mock.calls.every(([d]) => d !== null)).toBe(true);

    await user.type(screen.getByRole("textbox", { name: "Title" }), "!");
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ title: "restored title!" })));

    await user.click(screen.getByRole("button", { name: /Create task/ }));
    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
  });

  it("clears the stored draft when the form is emptied", async () => {
    const user = userEvent.setup();
    const update = vi.fn<(d: TaskDraft | null) => void>();
    const clear = vi.fn();
    open({ load: async () => undefined, update, clear });
    const title = screen.getByRole("textbox", { name: "Title" });
    await user.type(title, "x");
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ title: "x" })));
    await user.clear(title);
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(null));
  });
});
