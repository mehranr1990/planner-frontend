import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPlannerNow } from "@/data/clock";
import { RecoveryError, type RecoverableItem } from "@/data/personal-services";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { RecentlyDeletedScreen, recoveredHref } from "./recovery-screen";

const state = vi.hoisted(() => ({
  items: [] as RecoverableItem[],
  pending: false,
  error: false,
  recover: vi.fn(),
}));

vi.mock("@/data/personal-services-queries", () => ({
  useRecoverableItems: () => ({ data: state.error ? undefined : state.items, isPending: state.pending, isError: state.error, refetch: vi.fn() }),
  useRecoverItem: () => ({ mutate: state.recover, isPending: false }),
}));

// The planner clock is the app's "now" (fixed in tests), exactly what the screen compares deadlines with.
const hours = (h: number) => new Date(Date.parse(getPlannerNow()) + h * 3_600_000).toISOString();
const item = (over: Partial<RecoverableItem> = {}): RecoverableItem => ({ kind: "PROJECT", id: "p1", title: "Atlas", state: "CLOSING_GRACE", recoveryDeadline: hours(60), revision: 4, ...over });

beforeEach(() => {
  state.items = [];
  state.pending = false;
  state.error = false;
  state.recover.mockReset();
});

describe("FND-1 · Recently deleted", () => {
  it("lists the server directory with kind, title and the exact deadline; an item past its deadline is not offered", async () => {
    state.items = [item(), item({ kind: "TEAM", id: "t1", title: "Platform", recoveryDeadline: hours(5) }), item({ kind: "MEETING", id: "m1", title: "Old", recoveryDeadline: hours(-1) })];
    renderWithProviders(<RecentlyDeletedScreen />);
    const rows = (await screen.findAllByRole("listitem")).filter((row) => /Recoverable until/.test(row.textContent ?? ""));
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Project")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("Atlas")).toBeInTheDocument();
    expect(within(rows[0]!).getByText(/Recoverable until .*·/)).toBeInTheDocument();
    expect(within(rows[0]!).getByText(/2 d 12 h left/)).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/5 h left|4 h left/)).toBeInTheDocument();
    expect(screen.queryByText("Old")).not.toBeInTheDocument();
    expect(screen.getByText(/Deleted files are not listed here/)).toBeInTheDocument();
  });

  it("shows loading, error with retry and the empty state", async () => {
    state.pending = true;
    const { rerender } = renderWithProviders(<RecentlyDeletedScreen />);
    expect(screen.getByText("Loading recently deleted items")).toBeInTheDocument();
    state.pending = false;
    state.error = true;
    rerender(<RecentlyDeletedScreen />);
    expect(await screen.findByText("Recently deleted items could not be loaded.")).toBeInTheDocument();
    state.error = false;
    rerender(<RecentlyDeletedScreen />);
    expect(await screen.findByText("Nothing to recover")).toBeInTheDocument();
  });

  it("recovers with the password only: the button stays off until one is typed, a refused password is reported inline and cleared", async () => {
    const user = userEvent.setup();
    state.items = [item()];
    state.recover.mockImplementation((_input, options: { onError?: (error: unknown) => void; onSettled?: () => void }) => {
      options.onError?.(new RecoveryError("password"));
      options.onSettled?.();
    });
    renderWithProviders(<RecentlyDeletedScreen />);
    await user.click(await screen.findByRole("button", { name: "Recover" }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Recover" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Your password"), "wrong");
    await user.click(submit);
    expect(state.recover).toHaveBeenCalledWith({ item: expect.objectContaining({ kind: "PROJECT", id: "p1" }), password: "wrong" }, expect.any(Object));
    expect(await within(dialog).findByText("That password was not accepted.")).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByLabelText("Your password")).toHaveValue(""));
  });

  it("an Activity is restored without asking for a password", async () => {
    const user = userEvent.setup();
    state.items = [item({ kind: "SOCIAL_ACTIVITY", id: "a1", title: "Hike" })];
    renderWithProviders(<RecentlyDeletedScreen />);
    await user.click(await screen.findByRole("button", { name: "Recover" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText("Your password")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Recover" }));
    expect(state.recover).toHaveBeenCalledWith({ item: expect.objectContaining({ kind: "SOCIAL_ACTIVITY", id: "a1" }), password: "" }, expect.any(Object));
  });

  it("renders Persian copy and digits (RTL)", async () => {
    state.items = [item()];
    renderWithProviders(<RecentlyDeletedScreen />, { preferences: preferencesForLocale("fa") });
    expect(await screen.findByRole("heading", { name: "حذف‌شده‌های اخیر" })).toBeInTheDocument();
    expect(screen.getByText(/قابل بازیابی تا/)).toBeInTheDocument();
    expect(screen.getByText(/[۰-۹]+ روز و [۰-۹]+ ساعت مانده/)).toBeInTheDocument();
  });

  it("links every restored kind to its own workspace route", () => {
    expect(recoveredHref({ kind: "PROJECT", id: "p" })).toBe("/projects/p");
    expect(recoveredHref({ kind: "TEAM", id: "t" })).toBe("/teams/t");
    expect(recoveredHref({ kind: "COMPANY", id: "c" })).toBe("/companies/c");
    expect(recoveredHref({ kind: "MEETING", id: "m" })).toBe("/messages/meetings/m");
    expect(recoveredHref({ kind: "CONVERSATION", id: "v" })).toBe("/messages/v");
    expect(recoveredHref({ kind: "SOCIAL_ACTIVITY", id: "a" })).toBe("/social/activities/a");
  });
});
