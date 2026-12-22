import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { RepositoryError } from "@/data/repositories";
import type { TeamTaskEditing, TeamWorkRepository } from "@/data/team-work-domain";
import { renderWithProviders } from "@/test/render";
import { setMockPathname, setMockSearch } from "@/test/setup";
import { TeamTaskDetailView } from "../task-detail/team-task-detail-view";
import { TeamGate } from "../team-gate";
import { TeamWorkScreen } from "./team-work-screen";

vi.mock("@/api/runtime", async (original) => ({ ...(await original<typeof import("@/api/runtime")>()), isLiveApi: () => true }));

const editing: TeamTaskEditing = {
  unit: "hours",
  schedule: { start: null, due: null },
  points: null,
  checklist: { items: [], done: 0, total: 0 },
  needs: [],
  can: { edit: true, dependencies: false },
};

describe("live Team surfaces", () => {
  it("Work keeps the team's own tasks when the Project-task read fails, warns, and Retry reads it again", async () => {
    const user = userEvent.setup();
    setMockPathname("/teams/design/work");
    setMockSearch("");
    const base = createMockRepositories();
    const projectRefs = vi.fn().mockRejectedValue(new RepositoryError("partial", "boom"));
    const repositories = { ...base, teamTasks: { ...base.teamTasks, projectRefs } };
    renderWithProviders(
      <DataProvider repositories={repositories}>
        <TeamGate>
          <TeamWorkScreen />
        </TeamGate>
      </DataProvider>,
    );
    expect(await screen.findByText("Some Project tasks could not be loaded. Your team's own tasks are shown.")).toBeInTheDocument();
    expect(screen.getByText("Critique notes W42")).toBeInTheDocument();
    const calls = projectRefs.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(projectRefs.mock.calls.length).toBeGreaterThan(calls));
  });

  it("the task drawer has no Comments tab or composer (Team task comments are not supported)", async () => {
    setMockPathname("/teams/design/work/t-critique");
    setMockSearch("");
    const base = createMockRepositories();
    const teamWork = { editing: vi.fn(async () => editing) } as unknown as TeamWorkRepository;
    renderWithProviders(
      <DataProvider repositories={{ ...base, teamWork }}>
        <TeamGate>
          <TeamTaskDetailView taskId="t-critique" variant="page" />
        </TeamGate>
      </DataProvider>,
    );
    await screen.findByRole("heading", { level: 1, name: "Critique notes W42" });
    expect(await screen.findByRole("tab", { name: /Checklist/ })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Comments/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Comment" })).not.toBeInTheDocument();
  });
});
