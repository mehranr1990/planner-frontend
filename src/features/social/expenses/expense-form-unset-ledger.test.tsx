import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockSocial } from "@/data/mock/mock-social";
import { SocialDataProvider } from "@/data/social-provider";
import type { SocialRepository } from "@/data/social-repositories";
import { renderWithProviders } from "@/test/render";
import { ExpenseForm } from "./expense-form";

vi.mock("@/api/runtime", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/api/runtime")>()), isLiveApi: () => true }));

/* P07 final: an unset ledger is never locked silently; the first expense asks, then confirms, before sending. */

const people = [
  { id: "me", name: "Mehran", initials: "M" },
  { id: "ana", name: "Ana", initials: "A" },
];

function setup(ledger: { code: string | null; currency: string | null }) {
  const propose = vi.fn(async (...args: [Record<string, unknown>]) => (void args, "e1"));
  const base = createMockSocial();
  const repository = {
    ...base,
    balances: { ...base.balances, ledger: async () => ledger },
    expenses: { ...base.expenses, participants: async () => people, propose },
  } as unknown as SocialRepository;
  renderWithProviders(
    <SocialDataProvider repository={repository}>
      <ExpenseForm mode={{ kind: "propose", scope: { kind: "group", id: "g1" }, activities: [], defaultActivityId: null }} currency="irr" onDone={() => undefined} />
    </SocialDataProvider>,
  );
  return { propose };
}

async function fill() {
  await userEvent.type(screen.getByLabelText(/What for/i), "Fuel");
  await userEvent.type(screen.getAllByRole("textbox").find((el) => (el as HTMLInputElement).inputMode === "decimal")!, "10");
}

describe("first expense of an unset ledger", () => {
  it("suggests Rial, asks for confirmation before sending, then sends the confirmed currency", async () => {
    const { propose } = setup({ code: null, currency: null });
    expect(await screen.findByText(/This ledger has no currency yet/)).toBeInTheDocument();
    await fill();
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    expect(await screen.findByText(/Confirm the ledger currency/)).toBeInTheDocument();
    expect(propose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Record in/ }));
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(1));
    expect(propose.mock.calls[0]![0]).toMatchObject({ ledgerCurrency: "IRR", amount: 1000 });
  });

  it("a fixed ledger shows its currency and sends without a confirmation or an explicit currency", async () => {
    const { propose } = setup({ code: "EUR", currency: "eur" });
    await screen.findByText(/Ledger currency:/);
    expect(screen.queryByText(/This ledger has no currency yet/)).not.toBeInTheDocument();
    await fill();
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(1));
    expect(propose.mock.calls[0]![0]).not.toHaveProperty("ledgerCurrency");
  });
});
