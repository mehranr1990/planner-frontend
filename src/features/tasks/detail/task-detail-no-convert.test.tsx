import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { renderWithProviders } from "@/test/render";
import { TaskDetailView } from "./task-detail-view";

vi.mock("@/api/runtime", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/api/runtime")>()), isLiveApi: () => true }));

afterEach(() => resetToasts());

describe("TaskDetailView · live mode More actions", () => {
  it("offers Duplicate and Delete but no Convert to event / Coming soon item", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <DataProvider repositories={createMockRepositories()}>
        <TaskDetailView id="t-read-30-pages" variant="page" closeControl={null} onDismiss={() => {}} />
      </DataProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    expect(await screen.findByRole("menuitem", { name: /Duplicate/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Delete/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Convert to event/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Coming soon/i)).not.toBeInTheDocument();
  });
});
