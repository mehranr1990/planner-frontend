import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";

/*
 * SEC-8 / FND-8 (GD-24): Settings › Data & account offers no full account
 * export, no import and no auto-archive placeholder; the live account keeps
 * the Finance export entry point (Finance › Reports).
 */

const account = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/features/auth/account-provider", () => ({ useAccount: () => account.value }));
vi.mock("@/features/auth/account-settings-panel", () => ({ AccountSettingsPanel: () => <p>account panel</p> }));
vi.mock("@/features/personal-services/account-data", () => ({ AccountDeletionRow: () => <p>account deletion</p> }));
vi.mock("@/features/personal-services/runtime-settings", async (importOriginal) => ({ ...(await importOriginal<object>()), RetentionSettings: () => null }));

const { SettingsScreen } = await import("./settings-screen");

const dataGroup = () => screen.getByRole("heading", { name: "Data & account" }).closest("section")!;

afterEach(() => {
  account.value = null;
});

describe("SEC-8 / FND-8 · Data & account", () => {
  it("live account: no account export, import or auto-archive; Finance export stays", () => {
    account.value = { user: { id: "u1" } };
    setMockPathname("/personal/settings");
    renderWithProviders(<SettingsScreen />);
    const group = within(dataGroup());
    expect(group.getByText("Finance export")).toBeInTheDocument();
    expect(group.getByRole("link", { name: "Open reports" })).toHaveAttribute("href", "/personal/finance?tab=reports");
    expect(group.queryByText(/Export all|Account export|Import|Auto-archive/i)).not.toBeInTheDocument();
    expect(group.queryByText("Coming soon")).not.toBeInTheDocument();
  });

  it("mock mode: no import / export / archive placeholders, and the delete dialog no longer offers “Export first”", async () => {
    setMockPathname("/personal/settings");
    renderWithProviders(<SettingsScreen />);
    const group = within(dataGroup());
    expect(group.queryByText(/^(Import|Export|Auto-archive)$/)).not.toBeInTheDocument();
    await userEvent.click(group.getByRole("button", { name: "Delete…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).queryByRole("button", { name: /Export/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });
});
