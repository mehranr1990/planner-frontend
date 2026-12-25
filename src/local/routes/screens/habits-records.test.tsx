import "fake-indexeddb/auto";
import { getPlannerToday } from "@/data/clock";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockRepositories } from "@/data/mock";
import { DataProvider } from "@/data/provider";
import { HabitRecords } from "@/features/habits/habit-records";
import { renderWithProviders } from "@/test/render";
import { openLocalDb, type LocalDb } from "../../db";
import { createLocalHabitsRepository } from "../../repos/habits/habits-repo";
import { makeRepoContext } from "../../repos/shared/context";
import { createLocalHabitsPersonalGap } from "./habits-personal-gap";

// The REAL HabitRecords panel on the local gap: statistics, entry history and a void correction, no network.
let db: LocalDb;
let counter = 0;

beforeEach(async () => {
  counter += 1;
  db = await openLocalDb(`acct-habit-panel-${counter}`);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});
afterEach(() => vi.restoreAllMocks());

it("shows local statistics and entries, and voids an entry through the real panel", async () => {
  const ctx = makeRepoContext({ today: () => getPlannerToday(), now: () => `${getPlannerToday()}T10:00:00+03:30`, clock: () => Date.now() });
  const repo = createLocalHabitsRepository(db, ctx);
  const habit = await repo.create({ title: "Run" });
  await db.table("habits").update(habit.id, { startDay: addDaysToDay(getPlannerToday(), -20) });
  await repo.setDone(habit.id, addDaysToDay(getPlannerToday(), -2), true);
  await repo.setDayMark(habit.id, addDaysToDay(getPlannerToday(), -3), "rest");
  const gap = createLocalHabitsPersonalGap(db, ctx, repo);
  renderWithProviders(
    <DataProvider repositories={{ ...createMockRepositories(), personalGap: gap }}>
      <HabitRecords id={habit.id} />
    </DataProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Habit statistics and records" }));
  expect(await screen.findByText(/Every day|Daily/i)).toBeInTheDocument();
  await userEvent.click(await screen.findByRole("button", { name: /Rest/ }));
  expect(await screen.findByText(/REST is neutral/)).toBeInTheDocument();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await userEvent.click(screen.getByRole("button", { name: "Void entry" }));
  await waitFor(async () => expect((await repo.list())[0]!.restDays ?? []).toEqual([]));
  expect(fetch).not.toHaveBeenCalled();
});
