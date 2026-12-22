import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { ResourceRequestRow, ResourceRow, ResourceTypeRow, ResourceWorkflowRow, RoomRow } from "@/data/company-resource-repo";
import { createMockCompanies } from "@/data/mock/mock-companies";
import { RepositoryError } from "@/data/repositories";
import en from "@/messages/en/companyResourceFlow.json";
import fa from "@/messages/fa/companyResourceFlow.json";
import { renderCompanyScreen } from "../test-utils";
import { ResourcesScreen } from "./resources-screen";

vi.mock("@/api/runtime", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/api/runtime")>()), isLiveApi: () => true }));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => resetToasts());

const resource = (over: Partial<ResourceRow> = {}): ResourceRow => ({
  id: "r1", departmentId: null, departmentName: "Euroly", typeId: "t1", title: "MacBook", description: null, state: "active", revision: 3, room: null, canManage: true, ...over,
});
const type = (over: Partial<ResourceTypeRow> = {}): ResourceTypeRow => ({ id: "t1", departmentId: null, departmentName: "Euroly", title: "Laptop", revision: 2, ...over });
const request = (over: Partial<ResourceRequestRow> = {}): ResourceRequestRow => ({
  id: "q1", departmentId: null, departmentName: "Euroly", resourceId: "r1", resourceName: "MacBook", requesterAccessId: "m2", requesterName: "Sara", startAt: "2026-12-24T09:00:00.000Z",
  endAt: "2026-12-24T17:00:00.000Z", reason: "Demo day", state: "pending", step: 0, stepCount: 1, pendingRoles: ["ORG_ADMIN"], allocationId: null, decidedAt: null, revision: 6,
  createdAt: "2026-12-20T00:00:00.000Z", mine: false, canDecide: true, ...over,
});
const room = (over: Partial<RoomRow> = {}): RoomRow => ({ id: "rm1", departmentId: null, departmentName: "Euroly", name: "Hall", seats: null, floor: null, revision: 1, bookings: [], canManage: true, ...over });

interface State {
  resources?: ResourceRow[];
  types?: ResourceTypeRow[];
  requests?: ResourceRequestRow[];
  rooms?: RoomRow[];
  workflows?: ResourceWorkflowRow[];
  failResources?: boolean;
  refuseSubmit?: boolean;
}

function repo(state: State = {}) {
  const calls = { decide: vi.fn(), submit: vi.fn(), withdraw: vi.fn(), rename: vi.fn(), create: vi.fn(), publish: vi.fn(), retire: vi.fn(), cancel: vi.fn() };
  const repository = {
    ...createMockCompanies(),
    async resourceRows() {
      if (state.failResources) throw new RepositoryError("not-found", "Not found");
      return structuredClone(state.resources ?? [resource()]);
    },
    async resourceTypeRows() {
      return structuredClone(state.types ?? [type()]);
    },
    async resourceRequestRows() {
      return structuredClone(state.requests ?? [request()]);
    },
    async resourceRequestHistory() {
      return [{ id: "e1", kind: "submit", step: null, reason: null, actorName: "Sara", createdAt: "2026-12-20T00:00:00.000Z" }];
    },
    async roomRows() {
      return structuredClone(state.rooms ?? []);
    },
    async resourceWorkflows() {
      return structuredClone(state.workflows ?? []);
    },
    async scopeMembers() {
      return [{ accessId: "m1", generation: 1, name: "Mehran" }];
    },
    async resourceAllocations() {
      return [];
    },
    async resourceAssetTag() {
      return "EU-1";
    },
    async decide(_id: string, requestId: string, decision: string, note: string | null) {
      calls.decide(requestId, decision, note);
      return {} as never;
    },
    async withdrawResourceRequest(_id: string, requestId: string) {
      calls.withdraw(requestId);
    },
    async submitResourceRequest(_id: string, _d: string | null, resourceId: string, input: unknown) {
      calls.submit(resourceId, input);
      if (state.refuseSubmit) throw new RepositoryError("conflict", "request-refused");
      return request();
    },
    async renameResourceType(_id: string, _d: string | null, typeId: string, title: string) {
      calls.rename(typeId, title);
      return type({ title });
    },
    async createResourceWorkflow(_id: string, _d: string | null, input: unknown) {
      calls.create(input);
      return {} as never;
    },
    async publishResourceWorkflow(_id: string, _d: string | null, versionId: string) {
      calls.publish(versionId);
      return {} as never;
    },
    async retireResourceRow(_id: string, _d: string | null, resourceId: string) {
      calls.retire(resourceId);
    },
    async cancelAllocation(_id: string, _d: string | null, allocationId: string) {
      calls.cancel(allocationId);
    },
  };
  return { repository: repository as unknown as ReturnType<typeof createMockCompanies>, calls };
}

const PATH = "/companies/euroly/resources";

describe("P06-C · Resources (live flow)", () => {
  it("lists the server's resources with their type and shows the requests panel", async () => {
    const { repository } = repo();
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const list = await screen.findByRole("region", { name: "Equipment" });
    expect(await within(list).findByText("MacBook")).toBeInTheDocument();
    expect(await within(list).findByText("Laptop")).toBeInTheDocument();
    const requests = await screen.findByRole("region", { name: "Requests" });
    expect(await within(requests).findByText("Waiting for you")).toBeInTheDocument();
  });

  it("a read failure is an error state, never an empty list", async () => {
    const { repository } = repo({ failResources: true });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    expect(await screen.findByRole("button", { name: /try again|retry/i })).toBeInTheDocument();
  });

  it("approves through the one decision method; the approve control exists only where the server's role rule allows it", async () => {
    const user = userEvent.setup();
    const { repository, calls } = repo({ requests: [request(), request({ id: "q2", resourceName: "Monitor", canDecide: false })] });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const panel = await screen.findByRole("region", { name: "Requests" });
    await user.click(await within(panel).findByRole("button", { name: /MacBook/ }));
    const dialog = await screen.findByRole("dialog", { name: "MacBook" });
    expect(await within(dialog).findByText("Sent")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(calls.decide).toHaveBeenCalledWith("q1", "approved", null));
  });

  it("a request the caller cannot decide shows no approve or reject control", async () => {
    const user = userEvent.setup();
    const { repository } = repo({ requests: [request({ canDecide: false })] });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const panel = await screen.findByRole("region", { name: "Requests" });
    await user.click(await within(panel).findByRole("button", { name: /MacBook/ }));
    const dialog = await screen.findByRole("dialog", { name: "MacBook" });
    expect(await within(dialog).findByText("This request is waiting for other roles.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Reject" })).toBeNull();
  });

  it("reject needs a reason", async () => {
    const user = userEvent.setup();
    const { repository, calls } = repo();
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const panel = await screen.findByRole("region", { name: "Requests" });
    await user.click(await within(panel).findByRole("button", { name: /MacBook/ }));
    const dialog = await screen.findByRole("dialog", { name: "MacBook" });
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    const reason = await screen.findByRole("dialog", { name: "Reject this request" });
    await user.click(within(reason).getByRole("button", { name: "Reject request" }));
    expect(calls.decide).not.toHaveBeenCalled();
    await user.type(within(reason).getByRole("textbox"), "Not available");
    await user.click(within(reason).getByRole("button", { name: "Reject request" }));
    await waitFor(() => expect(calls.decide).toHaveBeenCalledWith("q1", "rejected", "Not available"));
  });

  it("the requester withdraws a pending request", async () => {
    const user = userEvent.setup();
    const { repository, calls } = repo({ requests: [request({ mine: true, canDecide: false })] });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const panel = await screen.findByRole("region", { name: "Requests" });
    await user.click(await within(panel).findByRole("button", { name: /MacBook/ }));
    const dialog = await screen.findByRole("dialog", { name: "MacBook" });
    await user.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(calls.withdraw).toHaveBeenCalledWith("q1"));
  });

  it("a request sends one action id and shows the server's refusal as a refusal, never as availability", async () => {
    const user = userEvent.setup();
    const { repository, calls } = repo({ refuseSubmit: true });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const list = await screen.findByRole("region", { name: "Equipment" });
    await user.click(await within(list).findByRole("button", { name: "Request MacBook" }));
    const dialog = await screen.findByRole("dialog", { name: "Request a resource" });
    await user.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(calls.submit).toHaveBeenCalledTimes(1));
    const [resourceId, input] = calls.submit.mock.calls[0] as [string, { actionId: string; startAt: string; endAt: string }];
    expect(resourceId).toBe("r1");
    expect(input.actionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(input.startAt)).toBeLessThan(Date.parse(input.endAt));
    expect(await within(dialog).findByText("The request was refused.")).toBeInTheDocument();
    expect(within(dialog).getByText(/no published approval path, or the resource is not free/)).toBeInTheDocument();
  });

  it("a resource without a type has no Request control, and a member-only row has no menu", async () => {
    const { repository } = repo({ resources: [resource({ typeId: null }), resource({ id: "r2", title: "Monitor", canManage: false })] });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    const list = await screen.findByRole("region", { name: "Equipment" });
    await within(list).findByText("Monitor");
    expect(within(list).queryByRole("button", { name: "Request MacBook" })).toBeNull();
    expect(within(list).getByRole("button", { name: "Request Monitor" })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "Actions for Monitor" })).toBeNull();
    expect(within(list).getByRole("button", { name: "Actions for MacBook" })).toBeInTheDocument();
  });

  it("types dialog: renames a type and explains that no published path refuses requests", async () => {
    const user = userEvent.setup();
    const { repository, calls } = repo();
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    await screen.findByRole("region", { name: "Equipment" });
    await user.click(screen.getByRole("button", { name: "Types and approvals" }));
    const dialog = await screen.findByRole("dialog", { name: "Resource types and approval paths" });
    await user.click(await within(dialog).findByRole("button", { name: "Approval path of Laptop" }));
    expect(await within(dialog).findByText("No published path")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Rename Laptop" }));
    const field = within(dialog).getByRole("textbox", { name: "Type name" });
    await user.clear(field);
    await user.type(field, "Notebook");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.rename).toHaveBeenCalledWith("t1", "Notebook"));
  });

  it("workflow editor: saves a new draft, then publish needs the draft saved", async () => {
    const user = userEvent.setup();
    const draft: ResourceWorkflowRow = { id: "w1", typeId: "t1", departmentId: null, state: "draft", steps: [{ roles: ["OWNER"] }], publishedAt: null, revision: 2, updatedAt: "2026-12-20T00:00:00.000Z" };
    const { repository, calls } = repo({ workflows: [draft] });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, repository });
    await screen.findByRole("region", { name: "Equipment" });
    await user.click(screen.getByRole("button", { name: "Types and approvals" }));
    const dialog = await screen.findByRole("dialog", { name: "Resource types and approval paths" });
    await user.click(await within(dialog).findByRole("button", { name: "Approval path of Laptop" }));
    const publish = await within(dialog).findByRole("button", { name: "Publish" });
    expect(publish).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Add step" }));
    expect(within(dialog).getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(within(dialog).getByText("Save the draft before publishing.")).toBeInTheDocument();
    expect(calls.publish).not.toHaveBeenCalled();
  });

  it("rooms keep unknown seats and floor as unknown", async () => {
    const { repository } = repo({ rooms: [room()], resources: [resource({ id: "rm1", title: "Hall", room: { seats: null, floor: null, revision: 1 } })] });
    renderCompanyScreen(<ResourcesScreen />, { path: PATH, search: "tab=rooms", repository });
    const row = await screen.findByText("Hall");
    expect(row.closest("li")).toHaveTextContent("— seats · floor —");
  });
});

describe("CompanyResourceFlow messages", () => {
  const flat = (value: unknown, prefix = ""): string[] =>
    Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => (typeof child === "object" && child !== null ? flat(child, `${prefix}${key}.`) : [`${prefix}${key}`]));
  it("has every key in both languages", () => {
    expect(flat(fa).sort()).toEqual(flat(en).sort());
  });
});
