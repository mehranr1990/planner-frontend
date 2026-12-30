import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { useCreateHabit, useHabits } from "@/data/queries";
import { useEffect } from "react";
import { markLocalTree } from "@/api/local-tree";
import { HabitSheet } from "./habit-sheet";

describe("HabitSheet in live API mode", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("offers every field the habit API keeps: icon ids, category, unit label, time of day, reminder", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    const user = userEvent.setup();
    renderWithProviders(<HabitSheet onClose={() => {}} />);
    const icons = screen.getByRole("radiogroup", { name: "Icon" });
    expect(icons.querySelectorAll('[role="radio"]')).toHaveLength(10);
    expect(screen.getByRole("radio", { name: "Water" })).toBeInTheDocument();
    expect(screen.getByText("Category")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Unit" })).toHaveAttribute("placeholder", "COUNT");
    expect(screen.getByRole("textbox", { name: "Display label" })).toHaveAttribute("maxlength", "100");
    expect(screen.getByText("Describes when you usually do it. It doesn’t turn a reminder on.")).toBeInTheDocument();
    const reminder = screen.getByRole("switch", { name: "Reminder" });
    expect(reminder).not.toBeChecked();
    await user.click(reminder);
    expect(screen.getByLabelText("Reminder time")).toHaveValue("20:00");
  });

  it("asks for a Latin unit code and points to the display label", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithProviders(<HabitSheet initialTitle="Read" onClose={onClose} />);
    await user.type(screen.getByRole("textbox", { name: "Target amount" }), "20");
    await user.type(screen.getByRole("textbox", { name: "Unit" }), "صفحه");
    await user.click(screen.getByRole("button", { name: "Create habit" }));
    expect(screen.getByText(/Put the word you want to see, in any language, in Display label/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Unit" })).toHaveAttribute("aria-invalid", "true");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps every field in mock mode", () => {
    renderWithProviders(<HabitSheet onClose={() => {}} />);
    expect(screen.getByRole("radiogroup", { name: "Icon" })).toBeInTheDocument();
    expect(screen.getByText("Category")).toBeInTheDocument();
  });
});

function EditNewWithTarget() {
  const create = useCreateHabit();
  const made = useHabits().data?.find((item) => item.title === "Water measured");
  useEffect(() => {
    create.mutate({ title: "Water measured", icon: "water", restWeekdays: [], timeOfDay: "anytime", preferredTime: null, reminder: null, target: { amount: 8, unit: "glasses", label: null } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!made) return null;
  // Live only for the form: the data behind it stays the in-memory one.
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
  return <HabitSheet habitId={made.id} onClose={() => {}} />;
}

// Last in this file: the local-tree mark cannot be undone.
describe("HabitSheet in the on-device tree of a live build", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("lets the unit of an existing habit change", async () => {
    markLocalTree();
    const user = userEvent.setup();
    renderWithProviders(<EditNewWithTarget />);
    const unit = await screen.findByRole("textbox", { name: "Unit" });
    expect(unit).not.toHaveAttribute("readonly");
    await user.clear(unit);
    await user.type(unit, "صفحه");
    expect(unit).toHaveValue("صفحه");
  });
});
