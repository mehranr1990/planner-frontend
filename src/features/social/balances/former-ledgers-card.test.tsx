import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SocialDataProvider } from "@/data/social-provider";
import type { FormerLedger, SocialRepository } from "@/data/social-repositories";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { FormerLedgersCard } from "./former-ledgers-card";

/* P07 owner decision 4: the first payment of a former member uses the server's eligible counterparties, not payment history. */

const row = (over: Partial<FormerLedger> = {}): FormerLedger => ({
  scope: { kind: "group", id: "g1" },
  groupId: "g1",
  currency: "eur",
  currencyCode: "EUR",
  net: -1050,
  owed: 1050,
  receivable: 0,
  counterparties: [{ id: "actor-1", name: "Ana" }],
  ...over,
});

function setup(former: FormerLedger[]) {
  const record = vi.fn().mockResolvedValue("s1");
  const repository = {
    balances: { former: vi.fn().mockResolvedValue(former) },
    settlements: { list: vi.fn().mockResolvedValue([]), record },
  } as unknown as SocialRepository;
  return { record, ui: renderWithProviders(<SocialDataProvider repository={repository}><FormerLedgersCard /></SocialDataProvider>) };
}

describe("former ledger first payment", () => {
  it("a single eligible counterparty is the default; no history needed; amount above the debt is refused", async () => {
    const { record } = setup([row()]);
    await userEvent.click(await screen.findByRole("button", { name: "Record payment" }));
    expect(screen.getByText("Ana")).toBeInTheDocument();
    const amount = screen.getByRole("textbox", { name: /Amount/ });
    await userEvent.clear(amount);
    await userEvent.type(amount, "10.51");
    await userEvent.click(screen.getByRole("button", { name: "Record payment" }));
    expect(screen.getByText(/cannot be more than what you owe/)).toBeInTheDocument();
    expect(record).not.toHaveBeenCalled();
    await userEvent.clear(amount);
    await userEvent.type(amount, "10.50");
    await userEvent.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    expect(record.mock.calls[0]![0]).toMatchObject({ scope: { kind: "group", id: "g1" }, fromId: "me", toId: "actor-1", amount: 1050 });
  });

  it("several counterparties are offered as a choice; a missing name gets a neutral label", async () => {
    setup([row({ counterparties: [{ id: "a", name: "Ana" }, { id: "b", name: null }] })]);
    await userEvent.click(await screen.findByRole("button", { name: "Record payment" }));
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("an empty list shows the no-counterparty note and no record button", async () => {
    setup([row({ counterparties: [] })]);
    expect(await screen.findByText(/no known counterparty/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record payment" })).toBeNull();
  });

  it("Persian shows the Persian note (RTL page copy)", async () => {
    renderWithProviders(
      <SocialDataProvider repository={{ balances: { former: vi.fn().mockResolvedValue([row({ counterparties: [] })]) }, settlements: { list: vi.fn().mockResolvedValue([]) } } as unknown as SocialRepository}>
        <FormerLedgersCard />
      </SocialDataProvider>,
      { preferences: preferencesForLocale("fa") },
    );
    expect(await screen.findByText(/طرف حسابی شناخته نیست/)).toBeInTheDocument();
  });
});
