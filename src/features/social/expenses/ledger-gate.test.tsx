import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import { toSocialError } from "@/data/api/api-social-shared";
import { createMockSocial } from "@/data/mock/mock-social";
import { SocialDataProvider } from "@/data/social-provider";
import type { SocialRepository } from "@/data/social-repositories";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { LedgerConfirmDialog } from "./ledger-gate";
import { ledgerErrorKey } from "./ledger-currency";
import { useLedgerErrorText } from "./use-ledger-error";

/* P07 final: the confirmation before the first record, and the path from a server reason to precise copy. */

function Message({ error }: { error: unknown }) {
  return <p role="alert">{useLedgerErrorText()(error)}</p>;
}

describe("ledger refusal copy", () => {
  it.each([
    ["LEDGER_CURRENCY_MISMATCH", "mismatch", /does not match the ledger/],
    ["LEDGER_CURRENCY_LOCKED", "locked", /can no longer be changed/],
    ["LEDGER_CURRENCY_REQUIRED", "required", /Choose the ledger currency/],
  ])("%s reaches precise English copy from a raw API error and from the adapter's reason", (reason, key, copy) => {
    const status = reason === "LEDGER_CURRENCY_LOCKED" ? 409 : 422;
    // Both wire shapes: the reason as the envelope code, or as the first detail code under a generic code.
    const asCode = toSocialError(new ApiHttpError(status, { error: { code: reason, message: "x", details: [] } } as never, undefined));
    const asDetail = toSocialError(new ApiHttpError(status, { error: { code: "VALIDATION_ERROR", message: "x", details: [{ code: reason }] } } as never, undefined));
    for (const adapterError of [asCode, asDetail]) {
      expect(adapterError).toMatchObject({ reason });
      expect(ledgerErrorKey(adapterError)).toBe(key);
    }
    renderWithProviders(<Message error={asDetail} />);
    expect(screen.getByRole("alert")).toHaveTextContent(copy);
  });

  it("Persian copy is precise too", () => {
    renderWithProviders(<Message error={{ reason: "LEDGER_CURRENCY_MISMATCH" }} />, { preferences: preferencesForLocale("fa") });
    expect(screen.getByRole("alert")).toHaveTextContent("هم‌خوانی ندارد");
  });
});

describe("first-record confirmation dialog", () => {
  it("names the chosen currency, says it becomes permanent, and only the confirm button proceeds", async () => {
    const onConfirm = vi.fn();
    const onBack = vi.fn();
    const repository = createMockSocial() as unknown as SocialRepository;
    renderWithProviders(
      <SocialDataProvider repository={repository}>
        <LedgerConfirmDialog open code="USD" kind="expense" onConfirm={onConfirm} onBack={onBack} />
      </SocialDataProvider>,
    );
    expect(screen.getByText(/ledger currency is permanent/)).toHaveTextContent("US Dollar");
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Change currency/ }));
    expect(onBack).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Record in/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });
});
