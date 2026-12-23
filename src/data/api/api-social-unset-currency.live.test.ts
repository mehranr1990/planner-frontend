import { createElement } from "react";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { useSocialFormat } from "@/features/social/format";
import { renderWithProviders } from "@/test/render";
import { preferencesForLocale } from "@/features/preferences/preferences-store";
import { createApiSocial } from "./api-social-repository";
import { liveConfigured, liveSession } from "./live-support";

/*
 * Env-gated LIVE check (local scratch Backend only): a Social ledger whose currency is NOT chosen is mapped by the
 * Client adapters to currency null (never "irr"), and the format helpers render the "Currency not chosen" label for it.
 *   API_LIVE_ORIGIN API_LIVE_TRUSTED_ORIGIN API_LIVE_EMAIL API_LIVE_PASSWORD
 */

type Raw = { request: (m: string, p: string, init?: object) => Promise<{ data: { ledgerCurrency?: string | null; ledgerLocked?: boolean } }> };

function Probe() {
  const f = useSocialFormat();
  return createElement(
    "ul",
    null,
    createElement("li", { "data-testid": "name" }, f.name(null)),
    createElement("li", { "data-testid": "unit" }, f.unit(null)),
    createElement("li", { "data-testid": "money" }, f.money(1234500, null)),
    createElement("li", { "data-testid": "signed" }, f.signed(-5000, null)),
    createElement("li", { "data-testid": "eur" }, f.money(1250, "eur")),
  );
}

describe.skipIf(!liveConfigured)("live: unset Social ledger currency maps to null", () => {
  it("group + standalone activity without a currency -> null; EUR group -> 'eur'", { timeout: 120_000 }, async () => {
    const session = await liveSession();
    try {
      const me = (await (session.client as unknown as { request: (m: string, p: string) => Promise<{ data: { user: { id: string; name: string } } }> }).request("get", "/api/v1/auth/get-session")).data.user;
      const repo = createApiSocial(session.client, { id: me.id, name: me.name });
      const raw = session.client as unknown as Raw;
      const suffix = Date.now().toString(36).slice(-6);
      const base = { description: "", publicSummary: "", topic: "other" as const, currency: "irr" as const, visibility: "private" as const, inviteIds: [] };

      // 1) group created WITHOUT choosing a currency
      const unsetId = await repo.groups.create({ ...base, name: `UnsetCur ${suffix}`, clientOpId: `unset-g-${suffix}` });
      const rawGroup = (await raw.request("get", "/api/v1/social-groups/{id}", { path: { id: unsetId } })).data;
      console.log("RAW unset group ledgerCurrency =", JSON.stringify(rawGroup.ledgerCurrency), "ledgerLocked =", rawGroup.ledgerLocked);
      expect(rawGroup.ledgerCurrency ?? null).toBeNull();

      const directory = await repo.groups.directory();
      const summary = directory.groups.find((g) => g.id === unsetId);
      expect(summary).toBeDefined();
      expect(summary!.currency).toBeNull();
      expect(summary!.currency).not.toBe("irr");

      const access = await repo.groups.access(unsetId);
      expect(access.kind).toBe("member");
      if (access.kind === "member") {
        expect(access.group.currency).toBeNull();
        expect(access.group.ledgerCurrency).toBeNull();
        expect(access.group.currencyLocked).toBe(false);
      }

      const scope = { kind: "group" as const, id: unsetId };
      const balance = await repo.balances.forScope(scope);
      console.log("scope balance currency (group) =", balance.currency, "counted =", balance.counted);
      expect(balance.currency).toBeNull();
      const ledger = await repo.balances.ledger!(scope);
      console.log("balances.ledger (group) =", JSON.stringify(ledger));
      expect(ledger).toEqual({ code: null, currency: null });
      expect((await repo.balances.mine(unsetId)).currency).toBeNull();

      // 2) standalone activity (no money) without a currency
      const day = addDaysToDay(session.today, 3);
      const activityId = await repo.activities.create({ title: `UnsetCur act ${suffix}`, template: "blank", groupId: null, startDay: day, endDay: day, startTime: "10:00", place: "", capacity: null, recurringWeekly: false, currency: "irr", guestIds: [], withPoll: false, clientOpId: `unset-a-${suffix}` });
      const rawActivity = (await raw.request("get", "/api/v1/social-activities/{id}", { path: { id: activityId } })).data;
      console.log("RAW unset activity ledgerCurrency =", JSON.stringify(rawActivity.ledgerCurrency));
      expect(rawActivity.ledgerCurrency ?? null).toBeNull();
      const activity = await repo.activities.get(activityId);
      expect(activity.currency).toBeNull();
      const activityBalance = await repo.balances.forScope({ kind: "activity", id: activityId });
      expect(activityBalance.currency).toBeNull();

      // 3) group created WITH EUR
      const eurId = await repo.groups.create({ ...base, name: `EurCur ${suffix}`, ledgerCurrency: "EUR", clientOpId: `eur-g-${suffix}` });
      const rawEur = (await raw.request("get", "/api/v1/social-groups/{id}", { path: { id: eurId } })).data;
      console.log("RAW EUR group ledgerCurrency =", JSON.stringify(rawEur.ledgerCurrency));
      expect(rawEur.ledgerCurrency).toBe("EUR");
      const eurSummary = (await repo.groups.directory()).groups.find((g) => g.id === eurId);
      expect(eurSummary!.currency).toBe("eur");
      const eurBalance = await repo.balances.forScope({ kind: "group", id: eurId });
      expect(eurBalance.currency).toBe("eur");
      expect(await repo.balances.ledger!({ kind: "group", id: eurId })).toEqual({ code: "EUR", currency: "eur" });

      // 4) format helpers: label key for null, never IRR/Rial
      renderWithProviders(createElement(Probe));
      expect(screen.getByTestId("name")).toHaveTextContent("Currency not chosen");
      expect(screen.getByTestId("unit")).toHaveTextContent("Currency not chosen");
      expect(screen.getByTestId("money").textContent).toBe("1,234,500");
      expect(screen.getByTestId("signed").textContent).not.toMatch(/IRR|Rial|T$|TL|€/);
      expect(screen.getByTestId("eur").textContent).toContain("€");
    } finally {
      session.end();
    }
  });

  it("Persian label for the unset currency", () => {
    renderWithProviders(createElement(Probe), { preferences: preferencesForLocale("fa") });
    expect(screen.getByTestId("name")).toHaveTextContent("ارز انتخاب نشده");
    expect(screen.getByTestId("money").textContent).not.toMatch(/ریال|IRR/);
  });
});
