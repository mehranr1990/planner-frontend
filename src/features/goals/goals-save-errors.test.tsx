import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { setMockSearch } from "@/test/setup";
import { GoalsScreen } from "./goals-screen";

/*
 * P09 correction: a failed Goal PATCH (notes save, lifecycle move) must say so,
 * never fail silently.
 */
function renderFailing() {
  const repositories = createMockRepositories();
  const reject = vi.fn().mockRejectedValue(new Error("server said no"));
  repositories.goals.update = reject;
  repositories.goals.setLifecycle = reject;
  renderWithProviders(
    <DataProvider repositories={repositories}>
      <GoalsScreen goalId="g-launch-planner-v1" />
    </DataProvider>,
  );
  return reject;
}

describe("Goal PATCH failures are reported", () => {
  it("shows an error when saving notes fails", async () => {
    setMockSearch("tab=notes");
    const user = userEvent.setup();
    const reject = renderFailing();
    const box = await screen.findByRole("textbox", { name: "Notes" });
    await user.type(box, " more");
    await user.click(screen.getByRole("button", { name: "Save notes" }));
    expect(await screen.findByText("Couldn't save the goal. Try again.")).toBeInTheDocument();
    expect(reject).toHaveBeenCalled();
  });

  it("shows an error when archiving a goal fails", async () => {
    setMockSearch("");
    const user = userEvent.setup();
    const reject = renderFailing();
    await user.click(await screen.findByRole("button", { name: "More goal actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Archive goal" }));
    expect(await screen.findByText("Couldn't save the goal. Try again.")).toBeInTheDocument();
    expect(reject).toHaveBeenCalled();
  });
});
