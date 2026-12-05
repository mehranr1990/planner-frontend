import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import type { TimeBlock } from "@/data/domain";
import { useCreateTask, useMoveBlock, useScheduleTask, useUpdateTask } from "@/data/queries";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { routerReplace, setMockPathname, setMockSearch } from "@/test/setup";
import { CalendarScreen } from "./calendar-screen";

const DAY = "2026-10-13";
const TITLE = "Personal calendar regression";
const ITEM: TimeBlock = {
  id: "personal-regression", title: TITLE, kind: "event", scope: "personal",
  start: `${DAY}T18:00:00+03:30`, end: `${DAY}T19:00:00+03:30`,
};

function viewport(width: number) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("min-width") && width >= 1024,
    media: query, onchange: null, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }));
}

function renderCalendar({ view = "month", locale = "en", blocks = [ITEM], children }: {
  view?: string; locale?: "en" | "fa"; blocks?: TimeBlock[]; children?: ReactNode;
} = {}) {
  setMockPathname("/personal/calendar");
  setMockSearch(`view=${view}&date=1405-07-21`);
  const repositories = createMockRepositories({ fixtures: { tasks: [], blocks, today: DAY } });
  return {
    repositories,
    ...renderWithProviders(<DataProvider repositories={repositories}>{children}<CalendarScreen /></DataProvider>, {
      preferences: preferencesForLocale(locale),
    }),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("U14 all-day events share the responsive Calendar collection",()=>{
  it.each([320,375,390,430,768].flatMap(width=>["day","week","month","agenda"].map(view=>({width,view}))))("keeps all-day records visible at $width px in $view",async({width,view})=>{
    viewport(width);
    renderCalendar({view,blocks:[{...ITEM,id:"all-day",title:"Personal all-day record",allDay:true,start:`${DAY}T00:00:00+03:30`,end:"2026-10-14T00:00:00+03:30",calendarKind:"EVENT",calendarResourceId:"event"}]});
    await screen.findByRole("button",{name:"Personal, 1"});
    await waitFor(()=>expect(screen.getAllByText("Personal all-day record").some(node=>!node.closest('[data-slot="calendar-side"]'))).toBe(true));
    expect(screen.getAllByText("All day").length).toBeGreaterThan(0);
  });
});

function MutationControls() {
  const create = useCreateTask();
  const schedule = useScheduleTask();
  const edit = useUpdateTask();
  const move = useMoveBlock();
  const [saved, setSaved] = useState<{ taskId: string; blockId: string } | null>(null);
  return <>
    <button onClick={async () => {
      const task = await create.mutateAsync({ title: "Created scheduled task", date: DAY });
      const block = await schedule.mutateAsync({ taskId: task.id, day: DAY, start: "18:00", durationMinutes: 60 });
      setSaved({ taskId: task.id, blockId: block.id });
    }}>Create and schedule</button>
    <button disabled={!saved} onClick={() => edit.mutate({ id: saved!.taskId, patch: { title: "Edited scheduled task" } })}>Edit task</button>
    <button disabled={!saved} onClick={() => move.mutate({ blockId: saved!.blockId, day: "2026-10-14", start: "19:00" })}>Move task</button>
  </>;
}

describe("U14 · Personal Calendar mobile visibility", () => {
  it.each([320, 375, 390, 430, 768].flatMap(width => ["day", "week", "agenda"].map(view => ({ width, view }))))(
    "uses the same eligible item in $view at $width px", async ({ width, view }) => {
      viewport(width);
      const { container } = renderCalendar({ view });
      await screen.findByRole("button", { name: "Personal, 1" });
      if (view === "agenda") expect(await screen.findByRole("button", { name: new RegExp(TITLE) })).toBeInTheDocument();
      else await waitFor(() => expect(container.querySelector(`[data-block-id="${ITEM.id}"]`)).toHaveTextContent(TITLE));
    },
  );

  it("retains the desktop month agenda in the side column", async () => {
    viewport(1440);
    const { container } = renderCalendar();
    const side = container.querySelector('[data-slot="calendar-side"]') as HTMLElement;
    expect(await within(side).findByRole("button", { name: new RegExp(TITLE) })).toBeInTheDocument();
  });

  it("refreshes the mobile agenda after create, edit and move, and retains repository state after remount", async () => {
    viewport(390);
    const first = renderCalendar({ blocks: [], children: <MutationControls /> });
    const grid = await screen.findByRole("grid");
    const main = grid.closest("section")!.parentElement!;
    const agenda = within(main).getByRole("region", { name: /^Agenda ·/ });
    await userEvent.click(screen.getByRole("button", { name: "Create and schedule" }));
    expect(await within(agenda).findByText("Created scheduled task")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Personal, 1" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit task" }));
    expect(await within(agenda).findByText("Edited scheduled task")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Move task" }));
    await waitFor(() => expect(within(agenda).queryByText("Edited scheduled task")).not.toBeInTheDocument());
    await userEvent.click(grid.querySelector('[data-day="2026-10-14"]')!);
    expect(await within(agenda).findByText("Edited scheduled task")).toBeInTheDocument();
    expect(agenda).toHaveTextContent("19:00");
    const url = routerReplace.mock.calls.at(-1)![0] as string;
    first.unmount();
    setMockSearch(url.split("?")[1]!);
    renderWithProviders(<DataProvider repositories={first.repositories}><CalendarScreen /></DataProvider>);
    const nextGrid = await screen.findByRole("grid");
    const nextMain = nextGrid.closest("section")!.parentElement!;
    expect(await within(within(nextMain).getByRole("region", { name: /^Agenda ·/ })).findByText("Edited scheduled task")).toBeInTheDocument();
  });

  it("keeps workspace filters working without hiding Personal", async () => {
    viewport(390);
    renderCalendar({ blocks: [ITEM, { ...ITEM, id: "project-overlay", title: "Project overlay", scope: "project" }] });
    const grid = await screen.findByRole("grid");
    const main = grid.closest("section")!.parentElement!;
    const agenda = within(main).getByRole("region", { name: /^Agenda ·/ });
    expect(await within(agenda).findByText("Project overlay")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Projects, 1" }));
    expect(within(agenda).queryByText("Project overlay")).not.toBeInTheDocument();
    expect(within(agenda).getByText(TITLE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Personal, 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Projects, 1" })).toHaveAttribute("aria-pressed", "false");
  });
  it.each([320, 375, 390, 430, 768])("exposes the selected month's day agenda in the main column at %ipx", async (width) => {
    viewport(width);
    const { container } = renderCalendar();
    const grid = await screen.findByRole("grid");
    await waitFor(() => expect(within(grid).getByRole("gridcell", { selected: true })).toHaveAccessibleName(/1 item/));
    // At mobile widths chips become dots and the desktop side column is hidden.
    // The readable list must be in the main column, outside that sidebar.
    const main = grid.closest("section")!.parentElement!;
    const agenda = within(main).getByRole("region", { name: /^Agenda ·/ });
    expect(within(agenda).getByRole("button", { name: new RegExp(TITLE) })).toBeInTheDocument();
    expect(agenda.closest('[data-slot="calendar-side"]')).toBeNull();
    expect(container.querySelector('[data-slot="calendar-side"]')).toHaveClass("hidden");
    await userEvent.click(within(agenda).getByRole("button", { name: new RegExp(TITLE) }));
    expect(screen.getAllByRole("heading", { name: TITLE }).length).toBeGreaterThan(0);
  });

  it("follows date selection, then reloads the same Gregorian day from the Jalali URL", async () => {
    viewport(390);
    const other: TimeBlock = { ...ITEM, id: "next-day", title: "Tomorrow's event", start: "2026-10-14T09:00:00+03:30", end: "2026-10-14T10:00:00+03:30" };
    const first = renderCalendar({ blocks: [ITEM, other] });
    const grid = await screen.findByRole("grid");
    await waitFor(() => expect(within(grid).getByRole("gridcell", { selected: true })).toHaveAccessibleName(/1 item/));
    await userEvent.click(grid.querySelector('[data-day="2026-10-14"]')!);
    const main = grid.closest("section")!.parentElement!;
    expect(within(within(main).getByRole("region", { name: /^Agenda ·/ })).getByText("Tomorrow's event")).toBeInTheDocument();
    const url = routerReplace.mock.calls.at(-1)![0] as string;
    expect(new URL(url, "http://planner.test").searchParams.get("date")).toBe("1405-07-22");
    first.unmount();
    setMockSearch(url.split("?")[1]!);
    renderWithProviders(<DataProvider repositories={first.repositories}><CalendarScreen /></DataProvider>);
    const reloadedGrid = await screen.findByRole("grid");
    await waitFor(() => expect(within(reloadedGrid).getByRole("gridcell", { selected: true })).toHaveAttribute("data-day", "2026-10-14"));
    const reloadedMain = reloadedGrid.closest("section")!.parentElement!;
    expect(await within(within(reloadedMain).getByRole("region", { name: /^Agenda ·/ })).findByText("Tomorrow's event")).toBeInTheDocument();
  });

  it("keeps Persian RTL month items readable outside the desktop sidebar", async () => {
    viewport(320);
    renderCalendar({ locale: "fa" });
    const grid = await screen.findByRole("grid");
    const main = grid.closest("section")!.parentElement!;
    const agenda = await within(main).findByRole("region", { name: /^برنامهٔ روز ·/ });
    expect(await within(agenda).findByText(TITLE)).toHaveAttribute("dir", "auto");
    expect(document.documentElement).toHaveAttribute("dir", "rtl");
    expect(agenda).toHaveTextContent("۱۸:۰۰");
  });
});
