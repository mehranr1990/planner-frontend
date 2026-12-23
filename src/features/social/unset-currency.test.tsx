import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SocialDataProvider } from "@/data/social-provider";
import type { ScopeBalance, Settlement } from "@/data/social-domain";
import type { SocialRepository } from "@/data/social-repositories";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { MyBalancesScreen } from "./balances/my-balances-screen";
import { financeRecordOffer } from "./expenses/record-in-personal-finance";
import { useSocialFormat } from "./format";

/*
 * Owner decision (P09-close): an unset Social ledger shows "Currency not chosen"; Rial is only ever a
 * suggestion in a picker. Amounts without a known currency carry no symbol or code, and a settlement
 * without a known currency offers no Personal Finance prefill.
 */

const balance = (over: Partial<ScopeBalance> = {}): ScopeBalance => ({
  scope: { kind: "group", id: "g1" },
  name: "Hikers",
  currency: null,
  left: false,
  members: [],
  mine: { paid: 0, share: 0, settled: 0, net: 0 },
  transfers: [],
  everyone: null,
  counted: 0,
  proposedCount: 0,
  pendingEditCount: 0,
  approvedTotal: 0,
  ...over,
});

function Probe() {
  const f = useSocialFormat();
  return (
    <ul>
      <li data-testid="name">{f.name(null)}</li>
      <li data-testid="unit">{f.unit(null)}</li>
      <li data-testid="money">{f.money(1234500, null)}</li>
      <li data-testid="signed">{f.signed(-5000, null)}</li>
      <li data-testid="irr">{f.money(100, "irr")}</li>
    </ul>
  );
}

describe("unset ledger currency", () => {
  it("formats amounts without a symbol or code and labels the unit (en)", () => {
    renderWithProviders(<Probe />);
    expect(screen.getByTestId("name")).toHaveTextContent("Currency not chosen");
    expect(screen.getByTestId("unit")).toHaveTextContent("Currency not chosen");
    expect(screen.getByTestId("money").textContent).toBe("1,234,500");
    expect(screen.getByTestId("signed").textContent).not.toMatch(/IRR|T$|TL|€/);
    expect(screen.getByTestId("irr").textContent).toContain("IRR");
  });

  it("has a Persian label", () => {
    renderWithProviders(<Probe />, { preferences: preferencesForLocale("fa") });
    expect(screen.getByTestId("name")).toHaveTextContent("ارز انتخاب نشده");
    expect(screen.getByTestId("money").textContent).not.toMatch(/ریال|IRR/);
  });

  it("the balances list row shows the label, not Rial, and no money total", async () => {
    const repository = {
      balances: { mineAll: vi.fn().mockResolvedValue([balance()]), former: vi.fn().mockResolvedValue(null) },
      settlements: { list: vi.fn().mockResolvedValue([]) },
    } as unknown as SocialRepository;
    renderWithProviders(<SocialDataProvider repository={repository}><MyBalancesScreen /></SocialDataProvider>);
    expect(await screen.findByText(/Currency not chosen/)).toBeInTheDocument();
    expect(screen.queryByText(/Iranian rial|IRR/)).not.toBeInTheDocument();
  });

  it("a settlement without a known currency offers no Personal Finance prefill", () => {
    const s = { status: "confirmed", currency: null, amount: 1_000_000, from: { id: "me" }, scopeName: "Hikers" } as unknown as Pick<Settlement, "status" | "currency" | "amount" | "from" | "scopeName">;
    expect(financeRecordOffer(s, "rial", "Payment")).toEqual({ kind: "none", reason: "currency" });
    expect(financeRecordOffer({ ...s, currency: "eur" }, "rial", "Payment")).toEqual({ kind: "none", reason: "currency" });
  });
});
