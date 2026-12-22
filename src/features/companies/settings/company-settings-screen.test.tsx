import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { renderCompanyScreen } from "../test-utils";
import { CompanySettingsScreen } from "./company-settings-screen";

afterEach(() => resetToasts());

describe("CO-14 · Company settings", () => {
  it("General: currency is locked after the first approved expense", async () => {
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings" });
    expect(await screen.findByRole("tablist", { name: "Settings sections" })).toBeInTheDocument();
    expect(screen.getByText("Locked after the first approved expense (one currency per company).")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Currency" })).toBeDisabled();
  });

  it("Lifecycle is Owner-only; Org Admin sees why", async () => {
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=lifecycle" });
    expect(await screen.findByText("Only the Owner can transfer, archive or delete")).toBeInTheDocument();
  });

  it("Owner: archive and delete only — no ownership transfer (GD-03 / FND-8)", async () => {
    renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: "tab=lifecycle&state=as-owner" });
    expect(await screen.findByRole("button", { name: "Delete company" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Transfer administrative ownership" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /transfer/i })).not.toBeInTheDocument();
    expect(screen.getByText(/retention holds are kept/)).toBeInTheDocument();
  });
});
