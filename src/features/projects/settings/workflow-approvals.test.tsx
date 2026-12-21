import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/render";
import { WorkflowApprovals } from "./workflow-approvals";

const members = [{ id: "m1", name: "Ava", initials: "A" }, { id: "m2", name: "Ben", initials: "B" }];

describe("WorkflowApprovals", () => {
  it("lists each transition with its approvers and saves a chosen set; Remove clears the gate", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithProviders(<WorkflowApprovals editable members={members} onChange={onChange} gates={[{ key: "a>b", from: "To do", to: "Doing", approvers: [] }, { key: "b>c", from: "Doing", to: "Done", approvers: ["m1"] }]} />);
    expect(screen.getByText("No approval needed")).toBeInTheDocument();
    expect(screen.getByText("Approved by: Ava")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Require approval" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save approvers" })).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox", { name: "Ben" }));
    await user.click(within(dialog).getByRole("button", { name: "Save approvers" }));
    expect(onChange).toHaveBeenCalledWith("a>b", ["m2"]);
    await user.click(screen.getByRole("button", { name: "Change approvers" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove approval" }));
    expect(onChange).toHaveBeenLastCalledWith("b>c", []);
  });

  it("is read-only without the right to edit", () => {
    renderWithProviders(<WorkflowApprovals editable={false} members={members} onChange={vi.fn()} gates={[{ key: "a>b", from: "To do", to: "Doing", approvers: ["m2"] }]} />);
    expect(screen.getByText("Approved by: Ben")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
