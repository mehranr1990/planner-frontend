import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetToasts } from "@/components/ui/toast";
import type { ActionItem, MeetingDetail } from "@/data/messaging-domain";
import { MessagingDataProvider } from "@/data/messaging-provider";
import type { MessagingRepository } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { Sh4bError, type ConvertResult, type Sh4bRepository } from "@/data/shared/sh4b";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { ActionConversionPanel } from "./action-conversion";
import { AgendaEntryHistoryButton, AgendaSummaryLine } from "./agenda-history";

afterEach(() => resetToasts());

const meeting = { id: "m1", source: { kind: "team", workspaceId: "t1", name: "Design Team" }, canEdit: true } as unknown as MeetingDetail;
const item = (id: string, text: string): ActionItem => ({ id, text, assignee: null, due: null, task: null });
const ITEMS = [item("a1", "Write brief"), item("a2", "Book room")];

function fakeSh4b(over: Partial<Sh4bRepository> = {}): Sh4bRepository {
  return {
    agendaHistory: vi.fn(async () => ({ items: [], nextCursor: null, hasMore: false })),
    agendaSummary: vi.fn(async () => ({ totalPlannedMinutes: 90, meetingMinutes: 60, exceedsMeetingLength: true })),
    releaseState: vi.fn(async (_m: string, actionId: string) => ({ actionId, active: true, revision: 2 })),
    setRelease: vi.fn(async (_m, actionId, active, revision) => ({ actionId, active, revision: revision + 1 })),
    destination: vi.fn(async () => ({ kind: "team" as const, workspaceId: "t1", name: "Design Team", canCreateTasks: true, blocked: null })),
    taskLinks: vi.fn(async () => []),
    convert: vi.fn(async (_m: string, ids: readonly string[]) => ids.map((actionId): ConvertResult => ({ actionId, status: "converted", link: { linkId: `l-${actionId}`, personal: false, task: { id: `t-${actionId}`, revision: 1 } }, error: null }))),
    ...over,
  };
}

function render(ui: React.ReactElement, sh4b: Sh4bRepository) {
  setMockPathname("/messages");
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  const repository = { ...base, shared: { sh4b } } as unknown as MessagingRepository;
  renderWithProviders(<MessagingDataProvider repository={repository}>{ui}</MessagingDataProvider>);
}

describe("agenda summary and history", () => {
  it("shows the server summary and the over-length flag", async () => {
    render(<AgendaSummaryLine meetingId="m1" />, fakeSh4b());
    expect(await screen.findByText("Planned 90 min of 60 min")).toBeInTheDocument();
    expect(screen.getByText("Planned time is longer than the meeting.")).toBeInTheDocument();
  });

  it("history: server rows only; an empty list says so; a refusal is a refusal", async () => {
    const user = userEvent.setup();
    const history = vi
      .fn()
      .mockResolvedValue({ items: [{ id: "h1", entryId: "e1", revision: 2, plannedMinutes: 15, completed: true, completedAt: null, notes: "n1", updatedBy: "Sara", updatedByMemberId: "mm", updatedAt: "2026-01-01T10:00:00.000Z" }], nextCursor: null, hasMore: false });
    render(<AgendaEntryHistoryButton meetingId="m1" entryId="e1" title="Roadmap" />, fakeSh4b({ agendaHistory: history }));
    await user.click(screen.getByRole("button", { name: "Show history of Roadmap" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("by Sara")).toBeInTheDocument();
    expect(within(dialog).getByText("15 min planned")).toBeInTheDocument();
  });

  it("history refused: shows the refusal, no rows", async () => {
    const user = userEvent.setup();
    render(<AgendaEntryHistoryButton meetingId="m1" entryId="e1" title="Roadmap" />, fakeSh4b({ agendaHistory: vi.fn(async () => Promise.reject(new Sh4bError("forbidden"))) }));
    await user.click(screen.getByRole("button", { name: "Show history of Roadmap" }));
    expect(await screen.findByText("You are not allowed to see this.")).toBeInTheDocument();
    expect(screen.queryByText("No recorded changes for this entry yet.")).not.toBeInTheDocument();
  });
});

describe("action conversion panel", () => {
  it("confirms, converts once (button disabled while pending) and then shows Converted with the link", async () => {
    const user = userEvent.setup();
    let release!: (value: ConvertResult[]) => void;
    const convert = vi.fn(() => new Promise<ConvertResult[]>((resolve) => (release = resolve)));
    const sh = fakeSh4b({ convert });
    render(<ActionConversionPanel meeting={meeting} items={ITEMS} />, sh);
    const row = await screen.findByTestId("convert-a1");
    await waitFor(() => expect(within(row).getByRole("button", { name: "Make task" })).toBeEnabled());
    await user.click(within(row).getByRole("button", { name: "Make task" }));
    await user.click(await screen.findByRole("button", { name: "Create" }));
    await waitFor(() => expect(convert).toHaveBeenCalledTimes(1));
    expect(convert).toHaveBeenCalledWith("m1", ["a1"]);
    expect(within(row).getByRole("button", { name: "Make task" })).toBeDisabled();
    // The server now reports the link.
    (sh.taskLinks as ReturnType<typeof vi.fn>).mockResolvedValue([{ linkId: "l1", personal: false, task: { id: "t-a1", revision: 1 } }]);
    release([{ actionId: "a1", status: "converted", link: { linkId: "l1", personal: false, task: { id: "t-a1", revision: 1 } }, error: null }]);
    expect(await within(row).findByText("Converted")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Open task" })).toHaveAttribute("href", expect.stringContaining("t-a1"));
    expect(within(row).queryByRole("button", { name: "Make task" })).not.toBeInTheDocument();
    expect(convert).toHaveBeenCalledTimes(1);
  });

  it("8c: a personal-task link is shown on its own (Personal task) while the workspace conversion stays available and labelled by destination", async () => {
    const sh = fakeSh4b({ taskLinks: vi.fn(async (_m: string, actionId: string) => (actionId === "a1" ? [{ linkId: "p1", personal: true, task: { id: "mine-1", revision: 1 } }] : [{ linkId: "l2", personal: false, task: { id: "t-a2", revision: 1 } }])) });
    render(<ActionConversionPanel meeting={meeting} items={ITEMS} />, sh);
    const first = await screen.findByTestId("convert-a1");
    expect(await within(first).findByText("Personal task linked")).toBeInTheDocument();
    expect(within(first).getByRole("link", { name: "Open personal task" })).toHaveAttribute("href", "/personal/tasks/mine-1");
    expect(within(first).queryByText("Converted")).not.toBeInTheDocument();
    await waitFor(() => expect(within(first).getByRole("button", { name: "Make task" })).toBeEnabled());
    const second = screen.getByTestId("convert-a2");
    expect(await within(second).findByText("Converted")).toBeInTheDocument();
    expect(within(second).getByText("Team task")).toBeInTheDocument();
    expect(within(second).queryByRole("button", { name: "Make task" })).not.toBeInTheDocument();
    expect(within(second).queryByText("Personal task linked")).not.toBeInTheDocument();
  });

  it("a destination the user cannot write to: every convert control is disabled and the reason is shown", async () => {
    const sh = fakeSh4b({ destination: vi.fn(async () => ({ kind: "team" as const, workspaceId: "t1", name: "Design Team", canCreateTasks: false, blocked: "no-create" as const })) });
    render(<ActionConversionPanel meeting={meeting} items={ITEMS} />, sh);
    expect(await screen.findByText("You may not create tasks in this workspace, so nothing can be converted.")).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: "Make task" })) expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: /Convert all released/ })).toBeDisabled();
    expect(sh.convert).not.toHaveBeenCalled();
  });

  it("an unreleased item cannot be converted and says why; an organiser can release it", async () => {
    const user = userEvent.setup();
    const sh = fakeSh4b({ releaseState: vi.fn(async (_m: string, actionId: string) => ({ actionId, active: false, revision: 1 })) });
    render(<ActionConversionPanel meeting={meeting} items={[ITEMS[0]!]} />, sh);
    const row = await screen.findByTestId("convert-a1");
    expect(await within(row).findByText("Not released")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Make task" })).toBeDisabled();
    await user.click(within(row).getByRole("button", { name: "Release" }));
    await waitFor(() => expect(sh.setRelease).toHaveBeenCalledWith("m1", "a1", true, 1));
  });

  it("partial failure lists per-item outcomes and retries only the failed item", async () => {
    const user = userEvent.setup();
    const convert = vi
      .fn()
      .mockResolvedValueOnce([
        { actionId: "a1", status: "converted", link: { linkId: "l1", personal: false, task: { id: "t1", revision: 1 } }, error: null },
        { actionId: "a2", status: "failed", link: null, error: new Sh4bError("forbidden") },
      ] satisfies ConvertResult[])
      .mockResolvedValueOnce([{ actionId: "a2", status: "converted", link: { linkId: "l2", personal: false, task: { id: "t2", revision: 1 } }, error: null }] satisfies ConvertResult[]);
    render(<ActionConversionPanel meeting={meeting} items={ITEMS} />, fakeSh4b({ convert }));
    const all = await screen.findByRole("button", { name: "Convert all released (2)" });
    await waitFor(() => expect(all).toBeEnabled());
    await user.click(all);
    await user.click(await screen.findByRole("button", { name: "Create" }));
    expect(await screen.findByText("1 converted or already linked, 1 failed, 0 not attempted.")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Retry failed (1)" }));
    await waitFor(() => expect(convert).toHaveBeenCalledTimes(2));
    expect(convert).toHaveBeenLastCalledWith("m1", ["a2"]);
  });

  it("without a Shared repository (Mock Mode) nothing is offered", () => {
    setMockPathname("/messages");
    const repository = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
    renderWithProviders(
      <MessagingDataProvider repository={repository}>
        <ActionConversionPanel meeting={meeting} items={ITEMS} />
      </MessagingDataProvider>,
    );
    expect(screen.queryByText("Convert action items to tasks")).not.toBeInTheDocument();
  });
});
