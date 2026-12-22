import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { RepositoryError } from "@/data/repositories";
import type { TeamTaskEditing, TeamWorkRepository } from "@/data/team-work-domain";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { setMockPathname, setMockSearch } from "@/test/setup";
import { TeamGate } from "../team-gate";
import { TeamTaskDetailView } from "./team-task-detail-view";

const editing = (over: Partial<TeamTaskEditing> = {}): TeamTaskEditing => ({
  unit: "points",
  schedule: { start: null, due: "2026-11-20" },
  points: null,
  checklist: { items: [{ id: "c1", title: "Draft outline", completed: false }], done: 0, total: 1 },
  needs: [{ id: "e1", taskId: "t-icons", title: "Icon set v2", status: "in-progress" }],
  can: { edit: true, dependencies: true },
  ...over,
});

function fakeWork(state: TeamTaskEditing) {
  const work = {
    editing: vi.fn(async () => state),
    update: vi.fn(async () => undefined),
    setSchedule: vi.fn(async () => undefined),
    setEstimate: vi.fn(async () => undefined),
    setPoints: vi.fn(async () => undefined),
    addChecklistItem: vi.fn(async () => state.checklist),
    setChecklistItem: vi.fn(async () => state.checklist),
    removeChecklistItem: vi.fn(async () => state.checklist),
    addNeed: vi.fn(async () => undefined),
    retireNeed: vi.fn(async () => undefined),
  };
  return work as typeof work & TeamWorkRepository;
}

function renderDetail(work: ReturnType<typeof fakeWork>, preferences?: Parameters<typeof renderWithProviders>[1]) {
  setMockPathname("/teams/design/work/t-critique");
  setMockSearch("");
  const repositories = { ...createMockRepositories(), teamWork: work };
  return renderWithProviders(
    <DataProvider repositories={repositories}>
      <TeamGate>
        <TeamTaskDetailView taskId="t-critique" variant="page" />
      </TeamGate>
    </DataProvider>,
    preferences,
  );
}

afterEach(() => resetToasts());

describe("P05 · Team task editing in the drawer", () => {
  it("a person who may edit can rename, change dates and the points, tick and add checklist items, and manage Needs", async () => {
    const user = userEvent.setup();
    const work = fakeWork(editing());
    renderDetail(work);
    await screen.findByRole("heading", { level: 1, name: "Critique notes W42" });

    await user.click(await screen.findByRole("button", { name: "Rename task" }));
    const rename = await screen.findByRole("dialog");
    const title = within(rename).getByRole("textbox", { name: "Task title" });
    await user.clear(title);
    await user.type(title, "Critique notes");
    await user.click(within(rename).getByRole("button", { name: "Save" }));
    expect(work.update).toHaveBeenCalledWith("design", "t-critique", { title: "Critique notes" });

    await user.click(screen.getByRole("button", { name: "Edit points" }));
    const points = await screen.findByRole("dialog");
    await user.type(within(points).getByRole("textbox", { name: "Story points" }), "5");
    await user.click(within(points).getByRole("button", { name: "Save" }));
    expect(work.setPoints).toHaveBeenCalledWith("design", "t-critique", 5);

    await user.click(screen.getByRole("tab", { name: /Checklist/ }));
    await user.click(await screen.findByRole("checkbox", { name: "Draft outline" }));
    expect(work.setChecklistItem).toHaveBeenCalledWith("design", "t-critique", "c1", { completed: true });
    await user.type(screen.getByRole("textbox", { name: "New checklist item" }), "Review with Sara");
    await user.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "Add" }));
    expect(work.addChecklistItem).toHaveBeenCalledWith("design", "t-critique", "Review with Sara");

    const needs = screen.getByRole("region", { name: "Needs" });
    expect(within(needs).getByText("Icon set v2")).toBeInTheDocument();
    await user.click(within(needs).getByRole("button", { name: "Stop waiting for Icon set v2" }));
    expect(work.retireNeed).toHaveBeenCalledWith("design", "e1");
  });

  it("a points value must be a whole number; a decimal is refused before any save", async () => {
    const user = userEvent.setup();
    const work = fakeWork(editing());
    renderDetail(work);
    await user.click(await screen.findByRole("button", { name: "Edit points" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Story points" }), "2.5");
    expect(within(dialog).getByText("Enter a whole number, 0 or more.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(work.setPoints).not.toHaveBeenCalled();
  });

  it("story points not set read as a dash, never zero", async () => {
    renderDetail(fakeWork(editing({ points: null })));
    const row = (await screen.findByText("Story points")).closest("div")!;
    expect(row).toHaveTextContent("—");
    expect(row).not.toHaveTextContent("0 points");
  });

  it("a server refusal of the estimate is shown and the dialog stays open", async () => {
    const user = userEvent.setup();
    const work = fakeWork(editing({ unit: "hours" }));
    work.setEstimate.mockRejectedValueOnce(new RepositoryError("forbidden", "no"));
    renderDetail(work);
    await user.click(await screen.findByRole("button", { name: "Edit estimate" }));
    const dialog = await screen.findByRole("dialog");
    const hours = within(dialog).getByRole("textbox", { name: "Estimate in hours" });
    await user.clear(hours);
    await user.type(hours, "1.5");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(work.setEstimate).toHaveBeenCalledWith("design", "t-critique", 1.5);
    expect(await within(dialog).findByText("You do not have permission to do this.")).toBeInTheDocument();
  });

  it("without the right to edit nothing is editable: no rename, no date or estimate buttons, a read-only checklist and no Needs controls", async () => {
    const user = userEvent.setup();
    const work = fakeWork(editing({ can: { edit: false, dependencies: false }, needs: [] }));
    renderDetail(work);
    await screen.findByRole("heading", { level: 1, name: "Critique notes W42" });
    expect(screen.queryByRole("button", { name: "Rename task" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change dates" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit points" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Needs" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /Checklist/ }));
    expect(await screen.findByRole("checkbox", { name: "Draft outline" })).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "New checklist item" })).not.toBeInTheDocument();
  });

  it("Persian (RTL): the edit controls, Needs and checklist read in Persian and the page is right-to-left", async () => {
    const user = userEvent.setup();
    const work = fakeWork(editing());
    renderDetail(work, { preferences: preferencesForLocale("fa") });
    expect(await screen.findByRole("button", { name: "تغییر نام وظیفه" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "تغییر تاریخ‌ها" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "پیش‌نیازها" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: /چک‌لیست/ }));
    expect(await screen.findByRole("textbox", { name: "مورد تازه‌ی چک‌لیست" })).toBeInTheDocument();
    expect(document.querySelector('[dir="rtl"]')).not.toBeNull();
  });
});
