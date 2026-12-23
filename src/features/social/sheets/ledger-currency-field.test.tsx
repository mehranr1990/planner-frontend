import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { renderWithProviders } from "@/test/render";
import { LedgerCurrencyField } from "./ledger-currency-field";

function Harness({ initial = "", locked = false }: { initial?: string; locked?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <LedgerCurrencyField scope="group" value={value} onChange={setValue} locked={locked} />
      <output data-testid="value">{value || "unset"}</output>
    </>
  );
}

describe("LedgerCurrencyField", () => {
  beforeAll(() => {
    // jsdom has no scrollIntoView (Radix Select calls it on open).
    Element.prototype.scrollIntoView = () => undefined;
  });

  it("starts unset (optional at create) and offers supported currencies", async () => {
    renderWithProviders(<Harness />);
    expect(screen.getByTestId("value")).toHaveTextContent("unset");
    expect(screen.getByText(/Not chosen yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("combobox"));
    expect(await screen.findByRole("option", { name: /EUR/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: /EUR/ }));
    expect(screen.getByTestId("value")).toHaveTextContent("EUR");
  });

  it("shows the locked state and disables the control", () => {
    renderWithProviders(<Harness initial="IRR" locked />);
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByText(/Locked: an expense or settlement/)).toBeInTheDocument();
  });
});
