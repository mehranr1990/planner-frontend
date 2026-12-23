import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { OwnStaffProfile } from "@/data/company-staff-privacy-repo";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import { APP_TIME_ZONE } from "@/lib/dates/zone";
import { clientMessages } from "@/messages/client";
import enPrivacy from "@/messages/en/companyStaffPrivacy.json";
import faPrivacy from "@/messages/fa/companyStaffPrivacy.json";
import { renderCompanyScreen } from "../test-utils";
import { CompanyPeopleScreen } from "./people-screen";

/* P06-D: staff profile creation, work-contact publication and profile erasure on the work-profile card. */

beforeAll(() => {
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => resetToasts());

const withPrivacy = (ui: ReactElement, locale: "en" | "fa" = "en") => (
  <NextIntlClientProvider locale={locale} messages={{ ...clientMessages[locale], CompanyStaffPrivacy: locale === "en" ? enPrivacy : faPrivacy }} timeZone={APP_TIME_ZONE}>
    {ui}
  </NextIntlClientProvider>
);

const own = (over: Partial<OwnStaffProfile> = {}): OwnStaffProfile => ({ profileId: "pr1", departmentId: null, contextName: "Euroly", published: false, redacted: false, ...over });

function setup(privacy: object | null, { noProfile = false }: { noProfile?: boolean } = {}) {
  const base = createMockCompanies();
  const methods = privacy
    ? {
        ownStaffProfiles: vi.fn(async () => [own()]),
        staffProfileTargets: vi.fn(async () => [{ departmentId: null, contextName: "Euroly" }]),
        createStaffProfile: vi.fn(async () => undefined),
        setWorkContactPublished: vi.fn(async () => undefined),
        eraseStaffProfile: vi.fn(async () => undefined),
        ...privacy,
      }
    : {};
  const repository = {
    ...base,
    staff: async (...args: Parameters<typeof base.staff>) => (await base.staff(...args)).map((person) => (noProfile && person.id === "p-katy" ? { ...person, hasProfile: false } : person)),
    ...methods,
  } as typeof base & typeof methods;
  renderCompanyScreen(withPrivacy(<CompanyPeopleScreen />), { path: "/companies/euroly/people", repository });
  return repository as unknown as Record<string, ReturnType<typeof vi.fn>>;
}

async function openOwnCard(user: ReturnType<typeof userEvent.setup>) {
  const pills = await screen.findByRole("radiogroup", { name: "Departments" });
  await user.click(within(pills).getByRole("radio", { name: /^Operations/ }));
  await user.click(await screen.findByRole("button", { name: "Actions for Mehran R." }));
  await user.click(await screen.findByRole("menuitem", { name: "View work profile" }));
  return screen.findByRole("region", { name: "Mehran R." });
}

describe("P06-D · work-contact and erase my profile", () => {
  it("demo mode (no repository method) shows none of the privacy controls", async () => {
    const user = userEvent.setup();
    setup(null);
    const card = await openOwnCard(user);
    expect(within(card).queryByRole("button", { name: "Erase my work profile" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /my e-mail/ })).not.toBeInTheDocument();
  });

  it("shows the person's own work e-mail state and publishes it with the profile the server named", async () => {
    const user = userEvent.setup();
    const repo = setup({});
    const card = await openOwnCard(user);
    expect(await within(card).findByText("Your work e-mail is hidden")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Show my e-mail" }));
    await waitFor(() => expect(repo.setWorkContactPublished).toHaveBeenCalledWith("euroly", own(), true));
  });

  it("a refusal to publish (no verified e-mail) is said on the card", async () => {
    const user = userEvent.setup();
    setup({ setWorkContactPublished: vi.fn(async () => Promise.reject(new RepositoryError("forbidden", "no-work-email"))) });
    const card = await openOwnCard(user);
    await user.click(await within(card).findByRole("button", { name: "Show my e-mail" }));
    expect(await within(card).findByText(/no verified work e-mail/)).toBeInTheDocument();
  });

  it("Erase my work profile states the consequences, sends nothing until confirmed, then calls the server", async () => {
    const user = userEvent.setup();
    const repo = setup({});
    const card = await openOwnCard(user);
    await user.click(await within(card).findByRole("button", { name: "Erase my work profile" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Erase your work profile?" });
    expect(dialog).toHaveTextContent("Position, supervisor, work e-mail, work phone, location and working hours are removed.");
    expect(dialog).toHaveTextContent("cannot be undone");
    expect(repo.eraseStaffProfile).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Erase profile" }));
    await waitFor(() => expect(repo.eraseStaffProfile).toHaveBeenCalledWith("euroly", own()));
  });

  it("a retention refusal stays in the dialog; the profile is not reported erased", async () => {
    const user = userEvent.setup();
    setup({ eraseStaffProfile: vi.fn(async () => Promise.reject(new RepositoryError("conflict", "erasure-held"))) });
    const card = await openOwnCard(user);
    await user.click(await within(card).findByRole("button", { name: "Erase my work profile" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Erase profile" }));
    expect(await within(dialog).findByText(/legal hold or an outstanding retention obligation/)).toBeInTheDocument();
    expect(screen.queryByText("Work profile erased")).not.toBeInTheDocument();
  });

  it("an erased profile offers nothing further", async () => {
    const user = userEvent.setup();
    setup({ ownStaffProfiles: vi.fn(async () => [own({ redacted: true })]) });
    const card = await openOwnCard(user);
    expect(await within(card).findByText("Your work profile has been erased")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Erase my work profile" })).not.toBeInTheDocument();
  });

  it("another person's card never offers contact or erase (those are the subject's own rights)", async () => {
    setup({});
    const card = await screen.findByRole("region", { name: "Katy F." });
    expect(within(card).queryByRole("button", { name: "Erase my work profile" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /my e-mail/ })).not.toBeInTheDocument();
  });
});

describe("P06-D · create a work profile", () => {
  it("is offered for a person without a profile where the server says the caller may, with one id per request", async () => {
    const user = userEvent.setup();
    const repo = setup({}, { noProfile: true });
    const card = await screen.findByRole("region", { name: "Katy F." });
    await user.click(await within(card).findByRole("button", { name: "Create work profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Create work profile for Katy F." });
    await user.type(within(dialog).getByRole("textbox", { name: "Position (optional)" }), "Designer");
    await user.click(within(dialog).getByRole("button", { name: "Create profile" }));
    await waitFor(() => expect(repo.createStaffProfile).toHaveBeenCalledTimes(1));
    expect(repo.createStaffProfile).toHaveBeenCalledWith("euroly", expect.objectContaining({ personId: "p-katy", departmentId: null, position: "Designer", workStatus: "ACTIVE", actionId: expect.any(String) }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a person who already has a profile, or a context the caller cannot manage, offers no Create", async () => {
    setup({}, { noProfile: false });
    const card = await screen.findByRole("region", { name: "Katy F." });
    expect(within(card).queryByRole("button", { name: "Create work profile" })).not.toBeInTheDocument();
  });

  it("nothing is offered while no context accepts a profile", async () => {
    setup({ staffProfileTargets: vi.fn(async () => []) }, { noProfile: true });
    const card = await screen.findByRole("region", { name: "Katy F." });
    await waitFor(() => expect(card).toBeInTheDocument());
    expect(within(card).queryByRole("button", { name: "Create work profile" })).not.toBeInTheDocument();
  });

  it("a refusal (profile exists) is shown in the dialog, which stays open", async () => {
    const user = userEvent.setup();
    setup({ createStaffProfile: vi.fn(async () => Promise.reject(new RepositoryError("conflict", "profile-exists"))) }, { noProfile: true });
    const card = await screen.findByRole("region", { name: "Katy F." });
    await user.click(await within(card).findByRole("button", { name: "Create work profile" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Create profile" }));
    expect(await within(dialog).findByText(/already has a work profile in that area/)).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
