import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { LocalShell } from "./local-shell";

// The shell only reads the open profile for the saved name; no database is needed to render the chrome.
vi.mock("./adapters", () => ({ useLocalProfile: () => ({ db: null, mode: "no-account" }) }));

describe("LocalShell", () => {
  it("renders the online shell chrome: top bar, rail and content", async () => {
    setMockPathname("/personal");
    renderWithProviders(
      <LocalShell>
        <p>page body</p>
      </LocalShell>,
    );
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(await screen.findAllByRole("navigation")).not.toHaveLength(0);
    expect(screen.getAllByRole("link", { name: /.+/ }).length).toBeGreaterThan(3);
  });

  it("lists Teams, Companies and Social in the switcher but keeps them disabled", async () => {
    setMockPathname("/personal");
    renderWithProviders(
      <LocalShell>
        <p>page body</p>
      </LocalShell>,
    );
    await userEvent.click(screen.getAllByRole("button", { name: /Switch context/i })[0]!);
    const panel = await screen.findByRole("dialog", { name: /Switch context/i });
    for (const label of ["Teams", "Companies", "Social"]) {
      const row = within(panel).getByText(label).closest("button")!;
      expect(row).toHaveAttribute("aria-disabled", "true");
    }
    expect(within(panel).getByText("Projects").closest("button")).not.toHaveAttribute("aria-disabled");
  });
});
