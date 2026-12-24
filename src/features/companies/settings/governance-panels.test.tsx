import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import { RepositoryError } from "@/data/repositories";
import { asDesktop, renderCompanyScreen } from "../test-utils";
import { CompanySettingsScreen } from "./company-settings-screen";
import { CHART, governanceRepository, policyOf, rule, ROOT, T0 } from "./governance-test-support";

vi.mock("@/messages/client", async (importOriginal) => (await import("./governance-test-support")).withGovernanceMessages(await importOriginal()));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => resetToasts());

const open = (tab: string, repository?: ReturnType<typeof governanceRepository>["repository"], extra: Record<string, unknown> = {}) =>
  renderCompanyScreen(<CompanySettingsScreen />, { path: "/companies/euroly/settings", search: `tab=${tab}`, ...(repository ? { repository } : {}), ...extra });

describe("P06-D · Settings › Visibility", () => {
  it("demo mode says it is unavailable and shows no rules", async () => {
    open("visibility");
    expect(await screen.findByText("Not available in this mode")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish rules" })).not.toBeInTheDocument();
  });

  it("shows the inherited layer read-only, this context's own rules, and the caller's own read access", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const { repository } = governanceRepository({
      policy: (scope) => policyOf(scope, 5, [rule({ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"] })], [rule({ roles: ["MEMBER", "VIEWER"] })]),
    });
    open("visibility", repository);
    const access = await screen.findByRole("region", { name: "Your read access in Euroly" });
    await within(access).findByText("See the organisation structure");
    expect(within(access).getByText("See the organisation structure").closest("li")).toHaveTextContent("Yes");
    expect(within(access).getByText("See the member directory").closest("li")).toHaveTextContent("No");
    // The company root has no layer above it.
    expect(screen.queryByText("Set higher up (read only)")).not.toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Context" }));
    await user.click(await screen.findByRole("option", { name: /Engineering/ }));
    expect(await screen.findByText("Set higher up (read only)")).toBeInTheDocument();
    expect(screen.getByText("Version 5")).toBeInTheDocument();
    restore();
  });

  it("publishes the whole rule set against the loaded version and shows the result", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository({ policy: (scope) => policyOf(scope, 5, []) });
    open("visibility", repository);
    await user.click(await screen.findByRole("checkbox", { name: /See the organisation structure/ }));
    const publish = screen.getByRole("button", { name: "Publish rules" });
    await waitFor(() => expect(publish).toBeEnabled());
    await user.click(publish);
    await waitFor(() => expect(calls.setPolicy).toHaveBeenCalledWith(ROOT, 5, [{ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"], overrideDefault: false }]));
    expect(await screen.findByText("Rules published")).toBeInTheDocument();
    restore();
  });

  it("a stale version is reported with Reload, never re-sent", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository({ failures: { setContextPolicy: new RepositoryError("conflict", "stale") } });
    open("visibility", repository);
    await user.click(await screen.findByRole("checkbox", { name: /See the member directory/ }));
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    expect(await screen.findByText(/Someone changed this since you opened it/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(calls.setPolicy).toHaveBeenCalledTimes(1);
    restore();
  });

  it("replacing an inherited default needs the explicit choice, and nothing is sent without it", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository({ policy: (scope) => policyOf(scope, 5, [], [rule()]) });
    open("visibility", repository);
    await user.click(await screen.findByRole("combobox", { name: "Context" }));
    await user.click(await screen.findByRole("option", { name: /Engineering/ }));
    await user.click(await screen.findByRole("checkbox", { name: /See the member directory/ }));
    await user.click(screen.getByRole("combobox", { name: "Kind of rule for See the member directory" }));
    await user.click(await screen.findByRole("option", { name: "Default" }));
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    expect(await screen.findByText(/Tick “Replace the inherited default”/)).toBeInTheDocument();
    expect(calls.setPolicy).not.toHaveBeenCalled();
    await user.click(screen.getByRole("checkbox", { name: /Replace the inherited default/ }));
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    await waitFor(() => expect(calls.setPolicy).toHaveBeenCalledWith("d1", 5, [{ key: "directory.read", mode: "DEFAULT", roles: ["OWNER", "ORG_ADMIN"], overrideDefault: true }]));
    restore();
  });

  it("round-trips the unedited rules: only the touched rule changes in the whole-set PUT body", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const own = [rule({ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"] }), rule({ key: "directory.read", mode: "OPTIONAL", roles: ["OWNER", "MEMBER"] })];
    const { repository, calls } = governanceRepository({ policy: (scope) => policyOf(scope, 5, own) });
    open("visibility", repository);
    // Adding a role removes nothing: no confirmation, the untouched structure rule is sent unchanged.
    const group = await screen.findByRole("group", { name: "Roles for See the member directory" });
    await user.click(within(group).getByRole("checkbox", { name: "Viewer" }));
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    await waitFor(() =>
      expect(calls.setPolicy).toHaveBeenCalledWith(ROOT, 5, [
        { key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"], overrideDefault: false },
        { key: "directory.read", mode: "OPTIONAL", roles: ["OWNER", "MEMBER", "VIEWER"], overrideDefault: false },
      ]),
    );
    restore();
  });

  it("an access-removing change shows its effect and needs confirmation; cancel sends nothing", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const own = [rule({ key: "structure.read", mode: "MANDATORY", roles: ["OWNER", "ORG_ADMIN"] }), rule({ key: "directory.read", mode: "OPTIONAL", roles: ["OWNER", "MEMBER"] })];
    const { repository, calls } = governanceRepository({ policy: (scope) => policyOf(scope, 5, own) });
    open("visibility", repository);
    await user.click(await screen.findByRole("checkbox", { name: /See the organisation structure/ }));
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Owner, Org Admin: can no longer see the organisation structure\. The whole rule is removed\./)).toBeInTheDocument();
    expect(within(dialog).getByText(/locked out of reports and the audit log/)).toBeInTheDocument();
    expect(calls.setPolicy).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(calls.setPolicy).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Publish and remove access" }));
    await waitFor(() => expect(calls.setPolicy).toHaveBeenCalledWith(ROOT, 5, [{ key: "directory.read", mode: "OPTIONAL", roles: ["OWNER", "MEMBER"], overrideDefault: false }]));
    restore();
  });

  it("a stale version on an access-removing publish reloads the current rules and tells the user", async () => {
    const restore = asDesktop();
    const user = userEvent.setup();
    const own = [rule({ key: "directory.read", mode: "OPTIONAL", roles: ["OWNER", "MEMBER"] })];
    const { repository, calls } = governanceRepository({ policy: (scope) => policyOf(scope, 5, own), failures: { setContextPolicy: new RepositoryError("conflict", "stale") } });
    const read = vi.spyOn(repository, "contextPolicy");
    open("visibility", repository);
    await user.click(await screen.findByRole("checkbox", { name: /See the member directory/ }));
    await user.click(screen.getByRole("button", { name: "Publish rules" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Publish and remove access" }));
    expect(await screen.findByText(/Someone else changed these rules first/)).toBeInTheDocument();
    expect(calls.setPolicy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1));
    restore();
  });

  it("on a phone the rules are read-only", async () => {
    const { repository } = governanceRepository({ policy: (scope) => policyOf(scope, 5, [rule()]) });
    open("visibility", repository);
    expect(await screen.findByText("Rules can be edited on a larger screen.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish rules" })).not.toBeInTheDocument();
  });

  it("Persian: the tab and the panel are in Persian", async () => {
    const { repository } = governanceRepository();
    open("visibility", repository, { preferences: { locale: "fa", direction: "rtl" } });
    expect(await screen.findByText("دسترسی خواندن شما در Euroly")).toBeInTheDocument();
  });
});

describe("P06-D · Settings › Access", () => {
  it("demo mode says it is unavailable", async () => {
    open("access");
    expect(await screen.findByText("Not available in this mode")).toBeInTheDocument();
  });

  it("the inventory is read only when asked, then lists members, roles and assignments", async () => {
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository();
    open("access", repository);
    await screen.findByRole("button", { name: "Show inventory" });
    expect(calls.inventory).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Show inventory" }));
    expect(await screen.findAllByText("Sara", { selector: "bdi" })).toHaveLength(2);
    expect(calls.inventory).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("Auditor", { selector: "bdi" })).toHaveLength(2);
    // A member the server sends no name for gets a neutral label, never an invented one.
    expect(screen.getByText("Person ····m2")).toBeInTheDocument();
  });

  it("a context where the caller holds no seat explains it and offers no read", async () => {
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository();
    open("access", repository);
    await user.click(await screen.findByRole("combobox", { name: "Context" }));
    await user.click(await screen.findByRole("option", { name: /Finance/ }));
    expect(await screen.findByText("You need a seat here")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show inventory" })).not.toBeInTheDocument();
    expect(calls.inventory).not.toHaveBeenCalled();
  });

  it("records a Retain review with the member's seat generation and one action id", async () => {
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository();
    open("access", repository);
    await user.click(await screen.findByRole("button", { name: "Show inventory" }));
    await screen.findAllByText("Sara", { selector: "bdi" });
    await user.click(screen.getAllByRole("button", { name: "Review access" })[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Record review" }));
    expect(await within(dialog).findByText("Add a reason.")).toBeInTheDocument();
    expect(calls.createReview).not.toHaveBeenCalled();
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Still on the audit team");
    await user.click(within(dialog).getByRole("button", { name: "Record review" }));
    await waitFor(() => expect(calls.createReview).toHaveBeenCalledTimes(1));
    const [scope, input] = calls.createReview.mock.calls[0]!;
    expect(scope).toBe(ROOT);
    expect(input).toMatchObject({ member: { accessId: "m1", generation: 2 }, decision: "RETAIN", reason: "Still on the audit team" });
    expect(input.actionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText("Review recorded: access retained")).toBeInTheDocument();
  });

  it("the caller's own seat has no Review access button and says another reviewer is required; the others keep it", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository({ chart: CHART.map((entry) => (entry.scopeId === ROOT ? { ...entry, meAccessId: "m1" } : entry)) });
    open("access", repository);
    await user.click(await screen.findByRole("button", { name: "Show inventory" }));
    await screen.findAllByText("Sara", { selector: "bdi" });
    expect(screen.getAllByRole("button", { name: "Review access" })).toHaveLength(1);
    expect(screen.getByText("Another reviewer is required")).toBeInTheDocument();
  });

  it("the New review dialog never lists the caller and explains why", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository({ chart: CHART.map((entry) => (entry.scopeId === ROOT ? { ...entry, meAccessId: "m1" } : entry)) });
    open("access", repository);
    await user.click(await screen.findByRole("radio", { name: "Reviews" }));
    await user.click(await screen.findByRole("button", { name: /New review/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Another reviewer is required")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("combobox"));
    expect(screen.queryByRole("option", { name: "Sara" })).not.toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /Person/ })).toBeInTheDocument();
  });

  it("a server refusal of a self-review is worded precisely", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository({ failures: { createAccessReview: new RepositoryError("forbidden", "self-review") } });
    open("access", repository);
    await user.click(await screen.findByRole("button", { name: "Show inventory" }));
    await screen.findAllByText("Sara", { selector: "bdi" });
    await user.click(screen.getAllByRole("button", { name: "Review access" })[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Check");
    await user.click(within(dialog).getByRole("button", { name: "Record review" }));
    expect(await within(dialog).findByText(/cannot review your own access/)).toBeInTheDocument();
  });

  it("Revoke says exactly what it removes and is sent only after confirming", async () => {
    const user = userEvent.setup();
    const { repository, calls } = governanceRepository();
    open("access", repository);
    await user.click(await screen.findByRole("button", { name: "Show inventory" }));
    await screen.findAllByText("Sara", { selector: "bdi" });
    await user.click(screen.getAllByRole("button", { name: "Review access" })[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: "Revoke" }));
    expect(within(dialog).getByText(/removes their custom-role assignments, their temporary access and approval delegations/)).toBeInTheDocument();
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Left the audit team");
    await user.click(within(dialog).getByRole("button", { name: "Revoke access…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Their membership stays");
    expect(calls.createReview).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Revoke access" }));
    await waitFor(() => expect(calls.createReview).toHaveBeenCalledTimes(1));
    expect(calls.createReview.mock.calls[0]![1]).toMatchObject({ decision: "REVOKE", member: { accessId: "m1", generation: 2 } });
    expect(await screen.findByText("Access revoked")).toBeInTheDocument();
  });

  it("a refused review stays open with the reason and is not shown as done", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository({ failures: { createAccessReview: new RepositoryError("not-found", "member-changed") } });
    open("access", repository);
    await user.click(await screen.findByRole("button", { name: "Show inventory" }));
    await screen.findAllByText("Sara", { selector: "bdi" });
    await user.click(screen.getAllByRole("button", { name: "Review access" })[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByRole("textbox", { name: "Reason" }), "Check");
    await user.click(within(dialog).getByRole("button", { name: "Record review" }));
    expect(await within(dialog).findByText(/access changed since the list was read/)).toBeInTheDocument();
    expect(screen.queryByText("Review recorded: access retained")).not.toBeInTheDocument();
  });

  it("lists reviews in pages (cursor) with who, decision and date; the list shows no reason", async () => {
    const user = userEvent.setup();
    const row = (id: string, decision: "RETAIN" | "REVOKE") => ({ id, member: { accessId: "m1", generation: 2, name: "Sara" }, decision, createdAt: T0, actorId: "x" });
    const { repository, calls } = governanceRepository({ reviews: [{ items: [row("v1", "REVOKE")], nextCursor: "1" }, { items: [row("v2", "RETAIN")], nextCursor: null }] });
    open("access", repository);
    await user.click(await screen.findByRole("radio", { name: "Reviews" }));
    const list = await screen.findByRole("list", { name: "Access reviews" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("Revoked");
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Access reviews" })).getAllByRole("listitem")).toHaveLength(2));
    expect(calls.reviews).toHaveBeenLastCalledWith(ROOT, "1");
  });

  it("security audit: rows name the action and an actor id, in pages; a refusal is said as a refusal", async () => {
    const user = userEvent.setup();
    const row = (id: string, action: string) => ({ id, actorId: "00000000-0000-4000-8000-0000abcd1234", action, resourceId: "r", requestId: "q", occurredAt: T0 });
    const { repository, calls } = governanceRepository({ audit: [{ items: [row("e1", "company.access.review")], nextCursor: "1" }, { items: [row("e2", "custody.assign")], nextCursor: null }] });
    open("access", repository);
    await user.click(await screen.findByRole("radio", { name: "Security audit" }));
    const list = await screen.findByRole("list", { name: "Security audit" });
    expect(list).toHaveTextContent("company.access.review");
    expect(list).toHaveTextContent("Actor ····abcd1234");
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(screen.getByRole("list", { name: "Security audit" })).toHaveTextContent("custody.assign"));
    expect(calls.audit).toHaveBeenLastCalledWith("1");
  });

  it("security audit: a forbidden caller sees the refusal, not an empty trail", async () => {
    const user = userEvent.setup();
    const { repository } = governanceRepository({ failures: { securityAudit: new RepositoryError("forbidden", "Not allowed") } });
    open("access", repository);
    await user.click(await screen.findByRole("radio", { name: "Security audit" }));
    expect(await screen.findByText("You don’t have permission to see this.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing recorded yet")).not.toBeInTheDocument();
  });
});
