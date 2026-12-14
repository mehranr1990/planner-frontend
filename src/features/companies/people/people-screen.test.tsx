import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { routerPush } from "@/test/setup";
import { renderCompanyScreen } from "../test-utils";
import { CompanyPeopleScreen } from "./people-screen";

afterEach(() => resetToasts());

// jsdom lacks the pointer-capture and scrolling APIs Radix Select calls.
beforeAll(() => {
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

describe("CO-03 · People", () => {
  it("All lists departments as rows; a department pill shows the workload card with bars for Org Admin", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people" });
    const pills = await screen.findByRole("radiogroup", { name: "Departments" });
    expect(within(pills).getByRole("radio", { name: "All 82" })).toBeChecked();
    expect(screen.getByRole("region", { name: "Departments · people & workload" })).toBeInTheDocument();
    await user.click(within(pills).getByRole("radio", { name: "Design 9" }));
    expect(await screen.findByText("Design · people & workload")).toBeInTheDocument();
    expect(screen.getByText(/Workload = booked estimates/)).toBeInTheDocument();
  });

  it("shows the work profile card (not the file) and requests sealed-file access", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people" });
    const card = await screen.findByRole("region", { name: "Katy F." });
    expect(card).toHaveTextContent("Design Engineer · Design · Engineering");
    expect(card).toHaveTextContent("MacBook Pro 14 · Monitor 27″");
    expect(card).toHaveTextContent("Employee file · sealed");
    expect(within(card).getByRole("button", { name: "Edit work profile" })).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Request access" }));
    await waitFor(() => expect(within(card).getByRole("link", { name: "Access requested" })).toHaveAttribute("href", "/companies/euroly/people/p-katy/file"));
  });

  it("dept-scoped Member: status only, other departments as names only, no invite", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people", search: "state=as-member" });
    const pills = await screen.findByRole("radiogroup", { name: "Departments" });
    await user.click(within(pills).getByRole("radio", { name: "Design 9" }));
    expect(await screen.findByText(/Status only/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Invite" })).not.toBeInTheDocument();
    const katy = screen.getByRole("region", { name: "Katy F." });
    expect(within(katy).getByText("Outside your department")).toBeInTheDocument();
    expect(within(katy).queryByRole("button", { name: "Request access" })).not.toBeInTheDocument();
  });

  it("moves an employee's department seat after a server preview", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people" });
    const card = await screen.findByRole("region", { name: "Katy F." });
    expect(card).toHaveTextContent("DepartmentDesign · Engineering");
    await user.click(within(card).getByRole("button", { name: "Move" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Katy F. to another department" });
    const confirm = within(dialog).getByRole("button", { name: "Move" });
    expect(confirm).toBeDisabled();
    const pick = async (field: string, name: string) => {
      within(dialog).getByRole("combobox", { name: field }).focus();
      await user.keyboard("{Enter}");
      const option = await screen.findByRole("option", { name });
      act(() => option.focus());
      await user.keyboard("{Enter}");
    };
    await pick("From", "Design");
    await pick("To", "Marketing");
    expect(await within(dialog).findByText("Ready to move")).toBeInTheDocument();
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("region", { name: "Katy F." })).toHaveTextContent("DepartmentMarketing · Engineering"));
  });

  it("never offers a move for your own seat or to a member", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people", search: "state=as-member" });
    const pills = await screen.findByRole("radiogroup", { name: "Departments" });
    await user.click(within(pills).getByRole("radio", { name: "Design 9" }));
    await screen.findByRole("region", { name: "Katy F." });
    expect(screen.queryByRole("button", { name: "Move" })).not.toBeInTheDocument();
  });

  it("Org Admin changes a person's role from the profile; the server call carries the seat and role", async () => {
    const user = userEvent.setup();
    const { repository } = renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people" });
    const setRole = vi.spyOn(repository, "setRole");
    const card = await screen.findByRole("region", { name: "Katy F." });
    await user.click(within(card).getByRole("button", { name: "Change role" }));
    const dialog = await screen.findByRole("dialog", { name: "Change role · Katy F." });
    within(dialog).getByRole("combobox", { name: "Role" }).focus();
    await user.keyboard("{Enter}");
    const option = await screen.findByRole("option", { name: "Viewer" });
    act(() => option.focus());
    await user.keyboard("{Enter}");
    await user.click(within(dialog).getByRole("button", { name: "Save role" }));
    await waitFor(() => expect(setRole).toHaveBeenCalledWith("euroly", expect.any(String), null, "viewer"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("Add to department opens the invitation prefilled with a department the person is not in yet", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people" });
    const card = await screen.findByRole("region", { name: "Katy F." });
    await user.click(await within(card).findByRole("button", { name: "Add to department" }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/sheet=company-invite.*department=/), expect.anything()));
  });

  it("Leave company: only on my own row, not for the Owner; confirm leaves and returns to all companies", async () => {
    const user = userEvent.setup();
    const view = renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people" });
    const pills = await screen.findByRole("radiogroup", { name: "Departments" });
    await user.click(within(pills).getByRole("radio", { name: /^Operations/ }));
    await user.click(await screen.findByRole("button", { name: "Actions for Navid E." }));
    expect(screen.queryByRole("menuitem", { name: "Leave company" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Actions for Mehran R." }));
    await user.click(await screen.findByRole("menuitem", { name: "Leave company" }));
    const dialog = await screen.findByRole("alertdialog", { name: /Leave Euroly/ });
    await user.click(within(dialog).getByRole("button", { name: "Leave company" }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/companies"));
    view.unmount();
  });

  it("the Owner is never offered Leave (ownership transfer first)", async () => {
    const user = userEvent.setup();
    renderCompanyScreen(<CompanyPeopleScreen />, { path: "/companies/euroly/people", search: "state=as-owner" });
    const pills = await screen.findByRole("radiogroup", { name: "Departments" });
    await user.click(within(pills).getByRole("radio", { name: /^Operations/ }));
    await user.click(await screen.findByRole("button", { name: "Actions for Mehran R." }));
    expect(await screen.findByRole("menuitem", { name: "View work profile" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Leave company" })).not.toBeInTheDocument();
  });
});
