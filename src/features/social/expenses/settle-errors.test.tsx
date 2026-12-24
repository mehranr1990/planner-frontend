import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ApiHttpError, ApiNetworkError } from "@/api/errors";
import { toSocialError } from "@/data/api/api-social-shared";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { renderWithProviders } from "@/test/render";
import { useLedgerErrorText } from "./use-ledger-error";

/* P11B: a transient 5xx / network failure on a settlement shows the generic retryable text; PARTICIPANT_INELIGIBLE has its own copy (en/fa). */

function Message({ error }: { error: unknown }) {
  return <p role="alert">{useLedgerErrorText()(error)}</p>;
}
const http = (status: number, code: string, details: unknown[] = []) => new ApiHttpError(status, { error: { code, message: "x", details } } as never, undefined);

describe("settlement error copy", () => {
  it.each([[503, "SERVICE_UNAVAILABLE"], [500, "INTERNAL_ERROR"], [502, "SERVICE_UNAVAILABLE"]])("a %s is the generic message, never 'Not available yet'", (status, code) => {
    renderWithProviders(<Message error={toSocialError(http(status, code))} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong. Nothing was changed.");
    expect(screen.getByRole("alert")).not.toHaveTextContent(/Not available yet|doesn’t offer/);
  });
  it("a network failure is the generic message", () => {
    renderWithProviders(<Message error={toSocialError(new ApiNetworkError(new Error("offline")))} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong. Nothing was changed.");
  });
  it("PARTICIPANT_INELIGIBLE has clear en and fa copy", () => {
    const error = toSocialError(http(422, "VALIDATION_ERROR", [{ code: "PARTICIPANT_INELIGIBLE" }]));
    renderWithProviders(<Message error={error} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/can’t be used here/);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/Something went wrong/);
  });
  it("PARTICIPANT_INELIGIBLE in Persian", () => {
    const error = toSocialError(http(422, "VALIDATION_ERROR", [{ code: "PARTICIPANT_INELIGIBLE" }]));
    renderWithProviders(<Message error={error} />, { preferences: preferencesForLocale("fa") });
    expect(screen.getByRole("alert")).toHaveTextContent(/نمی‌توان اینجا/);
  });
});
