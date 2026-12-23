import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { CorrectiveAction, EmployeeFileAccess } from "@/data/company-domain";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import { APP_TIME_ZONE } from "@/lib/dates/zone";
import { clientMessages } from "@/messages/client";
import enPrivacy from "@/messages/en/companyStaffPrivacy.json";
import faPrivacy from "@/messages/fa/companyStaffPrivacy.json";
import { asDesktop, renderCompanyScreen } from "../test-utils";
import { EmployeeFileScreen } from "./employee-file-screen";

/* P06-D: employee-file document Download / Remove and case erase, against a contract-shaped fake repository. */

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => resetToasts());

const withPrivacy = (ui: ReactElement, locale: "en" | "fa" = "en") => (
  <NextIntlClientProvider locale={locale} messages={{ ...clientMessages[locale], CompanyStaffPrivacy: locale === "en" ? enPrivacy : faPrivacy }} timeZone={APP_TIME_ZONE}>
    {ui}
  </NextIntlClientProvider>
);

const corrective = (over: Partial<CorrectiveAction> = {}): CorrectiveAction => ({
  id: "case1", reason: "Missed security training", evidence: "log.csv", visibleTo: "Navid E.", openedBy: "Mehran R.", openedAt: "2026-11-01T00:00:00.000Z", status: "open", response: null, appeal: null, outcome: null, ...over,
});

function access(over: { own?: boolean; kind?: "hr" | "self"; documents?: EmployeeFileAccess extends infer A ? (A extends { documents: infer D } ? D : never) : never; corrective?: CorrectiveAction[] } = {}): EmployeeFileAccess {
  return {
    status: "open",
    person: { id: "p-katy", name: "Katy F.", initials: "KF" },
    own: over.own ?? false,
    grant: { kind: over.kind ?? "hr", until: null },
    canAddDocument: false,
    canOpenCorrective: false,
    documents: over.documents ?? [
      { id: "d1", name: "Contract", kind: "contract", addedAt: "2026-10-01T00:00:00.000Z", grantedTo: [], readable: true },
      { id: "d2", name: "Scan pending", kind: "other", addedAt: "2026-10-02T00:00:00.000Z", grantedTo: [], readable: false },
    ],
    log: [],
    corrective: over.corrective ?? [],
  };
}

function open(file: EmployeeFileAccess, privacy: object | null = {}) {
  const methods = privacy
    ? {
        ownStaffProfiles: vi.fn(async () => []),
        downloadEmployeeDocument: vi.fn(async () => ({ file: new Blob(["abc"]), name: "contract.pdf" })),
        removeEmployeeDocument: vi.fn(async () => undefined),
        eraseEmployeeCase: vi.fn(async () => undefined),
        ...privacy,
      }
    : {};
  const repository = { ...createMockCompanies(), employeeFile: async () => file, ...methods } as ReturnType<typeof createMockCompanies> & typeof methods;
  renderCompanyScreen(withPrivacy(<EmployeeFileScreen />), { path: "/companies/euroly/people/p-katy/file", repository });
  return repository as unknown as Record<string, ReturnType<typeof vi.fn>>;
}

describe("P06-D · employee file documents", () => {
  it("demo mode (no repository method) offers neither Download nor Remove", async () => {
    const restore = asDesktop();
    open(access(), null);
    await screen.findByRole("region", { name: "Katy F." });
    expect(screen.queryByRole("button", { name: /Download Contract/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove Contract/ })).not.toBeInTheDocument();
    restore();
  });

  it("Download is offered for a READY document only and saves the server's bytes under the server's name", async () => {
    const user = userEvent.setup();
    const repo = open(access());
    await screen.findByRole("region", { name: "Katy F." });
    expect(screen.queryByRole("button", { name: "Download Scan pending" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Download Contract" }));
    await waitFor(() => expect(repo.downloadEmployeeDocument).toHaveBeenCalledWith("euroly", "p-katy", { id: "d1", name: "Contract" }));
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
    expect(await screen.findByText("contract.pdf")).toBeInTheDocument();
  });

  it("a refused download is said as a refusal and nothing is saved", async () => {
    const user = userEvent.setup();
    vi.mocked(URL.createObjectURL).mockClear();
    open(access(), { downloadEmployeeDocument: vi.fn(async () => Promise.reject(new RepositoryError("forbidden", "download-refused"))) });
    await user.click(await screen.findByRole("button", { name: "Download Contract" }));
    expect(await screen.findByText(/The server refused this download/)).toBeInTheDocument();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("a scanning-unavailable refusal is worded as scanning, not as a lost grant", async () => {
    const user = userEvent.setup();
    open(access(), { downloadEmployeeDocument: vi.fn(async () => Promise.reject(new RepositoryError("forbidden", "scan-unavailable"))) });
    await user.click(await screen.findByRole("button", { name: "Download Contract" }));
    expect(await screen.findByText(/blocked while file scanning is unavailable/)).toBeInTheDocument();
  });

  it("Remove needs a confirmation, is for an HR grant only and removes only after the server answers", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const repo = open(access());
    await screen.findByRole("region", { name: "Katy F." });
    await user.click(screen.getByRole("button", { name: "Remove Contract" }));
    const dialog = await screen.findByRole("alertdialog", { name: /Remove "Contract"/ });
    expect(dialog).toHaveTextContent("cannot be undone");
    expect(repo.removeEmployeeDocument).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(repo.removeEmployeeDocument).toHaveBeenCalledWith("euroly", "p-katy", "d1"));
    restore();
  });

  it("a retention-hold refusal on removal says the document stays", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    open(access(), { removeEmployeeDocument: vi.fn(async () => Promise.reject(new RepositoryError("conflict", "remove-held"))) });
    await user.click(await screen.findByRole("button", { name: "Remove Contract" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await within(dialog).findByText(/retention hold or preservation obligation blocks permanent removal/)).toBeInTheDocument();
    restore();
  });

  it("a refused removal stays in the dialog with the reason", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    open(access(), { removeEmployeeDocument: vi.fn(async () => Promise.reject(new RepositoryError("forbidden", "remove-hr-only"))) });
    await user.click(await screen.findByRole("button", { name: "Remove Contract" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await within(dialog).findByText(/Only the holder of an active HR grant/)).toBeInTheDocument();
    restore();
  });

  it("the employee on their own file (SELF) can download but is never offered Remove", async () => {
    const restore = asDesktop();
    open(access({ own: true, kind: "self" }));
    await screen.findByRole("region", { name: "Katy F." });
    expect(screen.getByRole("button", { name: "Download Contract" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Contract" })).not.toBeInTheDocument();
    restore();
  });
});

describe("P06-D · erase a corrective case", () => {
  it("the subject gets a note, never an Erase button", async () => {
    const restore = asDesktop();
    const repo = open(access({ own: true, kind: "self", corrective: [corrective()] }));
    await screen.findByRole("region", { name: "Corrective actions" });
    expect(screen.queryByRole("button", { name: "Erase this case" })).not.toBeInTheDocument();
    expect(screen.getByText("Only the manager who issued the case or its reviewer can erase it.")).toBeInTheDocument();
    expect(repo.eraseEmployeeCase).not.toHaveBeenCalled();
    restore();
  });

  it("a non-subject viewer sees Erase; it states the consequences and calls the server once confirmed", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const repo = open(access({ corrective: [corrective()] }));
    await screen.findByRole("region", { name: "Corrective actions" });
    expect(screen.queryByText(/Only the manager who issued the case/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Erase this case" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Erase this corrective case?" });
    expect(dialog).toHaveTextContent("permanently clears the reason, the evidence");
    expect(dialog).toHaveTextContent("cannot be undone");
    expect(repo.eraseEmployeeCase).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Erase case" }));
    await waitFor(() => expect(repo.eraseEmployeeCase).toHaveBeenCalledWith("euroly", "case1"));
    restore();
  });

  it("a retention refusal is shown inside the dialog and nothing is claimed erased", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    open(access({ corrective: [corrective()] }), { eraseEmployeeCase: vi.fn(async () => Promise.reject(new RepositoryError("conflict", "erasure-held"))) });
    await user.click(await screen.findByRole("button", { name: "Erase this case" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Erase case" }));
    expect(await within(dialog).findByText(/retention rules do not allow erasure/)).toBeInTheDocument();
    restore();
  });

  it("a 403 is said precisely", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    open(access({ corrective: [corrective()] }), { eraseEmployeeCase: vi.fn(async () => Promise.reject(new RepositoryError("forbidden", "case-erase-forbidden"))) });
    await user.click(await screen.findByRole("button", { name: "Erase this case" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Erase case" }));
    expect(await within(dialog).findByText(/Only the manager who issued it or its reviewer can/)).toBeInTheDocument();
    restore();
  });

  it("Persian copy exists for the control and the subject note", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const repository = { ...createMockCompanies(), employeeFile: async () => access({ corrective: [corrective()] }), eraseEmployeeCase: vi.fn(), ownStaffProfiles: vi.fn(), downloadEmployeeDocument: vi.fn(), removeEmployeeDocument: vi.fn() } as ReturnType<typeof createMockCompanies>;
    renderCompanyScreen(withPrivacy(<EmployeeFileScreen />, "fa"), { path: "/companies/euroly/people/p-katy/file", repository, preferences: { locale: "fa", direction: "rtl" } });
    await user.click(await screen.findByRole("button", { name: "پاک کردن این پرونده" }));
    expect(await screen.findByRole("alertdialog", { name: "این اقدام اصلاحی پاک شود؟" })).toBeInTheDocument();
    restore();
  });
});
