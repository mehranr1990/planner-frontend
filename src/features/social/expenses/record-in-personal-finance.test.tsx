import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { createMockRepositories } from "@/data/mock";
import type { Settlement } from "@/data/social-domain";
import { DataProvider } from "@/data/provider";
import { readPrivateDraft } from "@/features/personal-runtime/private-drafts";
import { SheetHost } from "@/features/sheets/sheet-host";
import { renderWithProviders } from "@/test/render";
import { routerPush, setMockPathname, setMockSearch } from "@/test/setup";
import { RecordInPersonalFinance } from "./record-in-personal-finance";

const me = { id: "me", name: "Me", initials: "M" };
const ana = { id: "ana", name: "Ana", initials: "A" };
const settlement = (over: Partial<Settlement> = {}): Settlement => ({
  id: "s1", scope: { kind: "group", id: "g1" }, scopeName: "Trip", currency: "irr", from: me, to: ana, amount: 1_200_000, note: "", recordedBy: me,
  status: "confirmed", disputeNote: null, at: "2026-10-13T10:00:00Z", confirmedAt: "2026-10-13T11:00:00Z", awaitingMe: false, postedToFinance: false, ...over,
});

const noControl = () => expect(screen.queryByRole("button", { name: "Record in Personal Finance" })).not.toBeInTheDocument();

function openSheet(repositories = createMockRepositories()) {
  setMockPathname("/personal/finance");
  setMockSearch("sheet=expense");
  window.history.replaceState(null, "", "/personal/finance?sheet=expense");
  return renderWithProviders(
    <DataProvider repositories={repositories}>
      <SheetHost />
    </DataProvider>,
  );
}

describe("Social settlement -> Personal Finance staged draft (explicit, nothing posted until the sheet submits)", () => {
  it("stages in memory on the explicit click, prefills the sheet exactly, posts once only on submit, then clears the draft", async () => {
    resetToasts();
    const user = userEvent.setup();
    const repositories = createMockRepositories();
    const add = vi.spyOn(repositories.finance, "addTransaction");

    const first = renderWithProviders(<RecordInPersonalFinance settlement={settlement()} />);
    expect(readPrivateDraft("sheet:expense")).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "Record in Personal Finance" }));
    expect(readPrivateDraft("sheet:expense")?.data).toEqual({ text: "1200 Settle up Trip #other" });
    expect(routerPush).toHaveBeenCalledWith("/personal/finance?sheet=expense");
    expect(add).not.toHaveBeenCalled();
    first.unmount();

    const sheet = openSheet(repositories);
    const dialog = await screen.findByRole("dialog", { name: "Add expense" });
    expect(within(dialog).getByRole("textbox", { name: /Amount/ })).toHaveValue("1,200");
    expect(within(dialog).getByRole("radio", { name: "Other" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByRole("textbox", { name: "Note" })).toHaveValue("Settle up Trip");
    expect(add).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Save expense" }));
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add.mock.calls[0]![0]).toMatchObject({ kind: "expense", amountToman: 1200, category: "other", title: "Settle up Trip" });

    // The draft is consumed with the sheet: reopening does not re-prefill.
    sheet.unmount();
    expect(readPrivateDraft("sheet:expense")).toBeUndefined();
    openSheet(repositories);
    const again = await screen.findByRole("dialog", { name: "Add expense" });
    expect(within(again).getByRole("textbox", { name: /Amount/ })).toHaveValue("");
    expect(add).toHaveBeenCalledTimes(1);
    resetToasts();
  });

  it("cancelling the prefilled sheet creates nothing and still clears the draft", async () => {
    const user = userEvent.setup();
    const repositories = createMockRepositories();
    const add = vi.spyOn(repositories.finance, "addTransaction");
    const first = renderWithProviders(<RecordInPersonalFinance settlement={settlement()} />);
    await user.click(screen.getByRole("button", { name: "Record in Personal Finance" }));
    first.unmount();
    const sheet = openSheet(repositories);
    const dialog = await screen.findByRole("dialog", { name: "Add expense" });
    expect(within(dialog).getByRole("textbox", { name: /Amount/ })).toHaveValue("1,200");
    await user.keyboard("{Escape}");
    sheet.unmount();
    expect(add).not.toHaveBeenCalled();
    expect(readPrivateDraft("sheet:expense")).toBeUndefined();
  });

  it("offers no control and stages nothing for non-IRR, unset-currency, received and unconfirmed settlements", () => {
    const cases: Partial<Settlement>[] = [
      { currency: "usd" },
      { currency: "eur" },
      { currency: undefined as unknown as Settlement["currency"] },
      { currency: null as unknown as Settlement["currency"] },
      { from: ana, to: me },
      { status: "recorded" },
    ];
    for (const over of cases) {
      const view = renderWithProviders(<RecordInPersonalFinance settlement={settlement(over)} />);
      noControl();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(readPrivateDraft("sheet:expense")).toBeUndefined();
      expect(routerPush).not.toHaveBeenCalled();
      view.unmount();
    }
  });
});
