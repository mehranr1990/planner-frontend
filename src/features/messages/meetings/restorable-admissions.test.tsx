import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { RestorableAdmission } from "@/data/messaging-domain";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { MessagingError } from "@/data/messaging-repositories";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import { renderWithProviders } from "@/test/render";
import { setMockPathname, setMockSearch } from "@/test/setup";
import { MeetingsScreen } from "./meetings-screen";

const ITEM = (over: Partial<RestorableAdmission> = {}): RestorableAdmission => ({ meetingId: "m-1", title: "Weekly sync", sourceKind: "team", sourceId: "t1", memberRevision: 7, ...over });

/** The mock repository with a controllable restorable list: `next` gives the list after each restore attempt settles. */
function setup(initial: RestorableAdmission[], restore: (id: string, revision: number) => Promise<void>, next?: () => RestorableAdmission[]) {
  setMockPathname("/messages/meetings");
  setMockSearch("");
  const base = createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me");
  let rows = initial;
  const restoreAdmission = vi.fn(restore);
  const list = vi.fn(async () => rows);
  const repo = {
    ...base,
    meetings: {
      ...base.meetings,
      restorableAdmissions: list,
      restoreAdmission: async (id: string, revision: number) => {
        try {
          await restoreAdmission(id, revision);
        } finally {
          if (next) rows = next();
        }
      },
    },
  };
  renderWithProviders(
    <MessagingDataProvider repository={repo as never}>
      <MeetingsScreen />
    </MessagingDataProvider>,
  );
  return { restoreAdmission, list };
}

describe("RestorableAdmissions block", () => {
  it("is absent when the list is empty", async () => {
    const { list } = setup([], async () => undefined);
    await screen.findByRole("heading", { name: "Meetings" });
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByText("Meetings that need your access restored")).not.toBeInTheDocument();
  });

  it("lists items (title or neutral label) and never restores by itself", async () => {
    const { restoreAdmission } = setup([ITEM(), ITEM({ meetingId: "m-2", title: null, sourceKind: "company" })], async () => undefined);
    expect(await screen.findByRole("heading", { name: "Meetings that need your access restored" })).toBeInTheDocument();
    expect(screen.getByText("Weekly sync")).toBeInTheDocument();
    expect(screen.getByText("A meeting in a company")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Restore access to / })).toHaveLength(2);
    expect(restoreAdmission).not.toHaveBeenCalled();
  });

  it("click restores with the list's revision, refreshes the list and announces the result", async () => {
    const { restoreAdmission, list } = setup([ITEM()], async () => undefined, () => []);
    await userEvent.click(await screen.findByRole("button", { name: "Restore access to Weekly sync" }));
    expect(restoreAdmission).toHaveBeenCalledExactlyOnceWith("m-1", 7);
    expect(await screen.findByText("Access restored: Weekly sync is back in your meetings.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Restore access/ })).not.toBeInTheDocument());
    expect(list.mock.calls.length).toBeGreaterThan(1);
  });

  it("409 with the item gone says it was already restored", async () => {
    setup([ITEM()], async () => Promise.reject(new MessagingError("invalid", "Changed elsewhere")), () => []);
    await userEvent.click(await screen.findByRole("button", { name: "Restore access to Weekly sync" }));
    expect(await screen.findByText("Already restored — the list is refreshed.")).toBeInTheDocument();
  });

  it("409 with the item still listed (new revision) says it changed; the retry sends the NEW revision", async () => {
    let attempts = 0;
    const { restoreAdmission } = setup(
      [ITEM()],
      async () => {
        if (attempts++ === 0) throw new MessagingError("invalid", "Changed elsewhere");
      },
      () => (attempts === 1 ? [ITEM({ memberRevision: 9 })] : []),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Restore access to Weekly sync" }));
    expect(await screen.findByText("This changed in the meantime — the list is refreshed. Try again.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Restore access to Weekly sync" }));
    await waitFor(() => expect(restoreAdmission).toHaveBeenLastCalledWith("m-1", 9));
  });

  it("404 says it is no longer available and refreshes", async () => {
    const { list } = setup([ITEM()], async () => Promise.reject(new MessagingError("not-found")), () => []);
    await userEvent.click(await screen.findByRole("button", { name: "Restore access to Weekly sync" }));
    expect(await screen.findByText("This meeting is no longer available — the list is refreshed.")).toBeInTheDocument();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(1));
  });

  it("other errors show the generic message and the button stays for a retry", async () => {
    setup([ITEM()], async () => Promise.reject(new Error("boom")));
    await userEvent.click(await screen.findByRole("button", { name: "Restore access to Weekly sync" }));
    expect(await screen.findByText("Something went wrong. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore access to Weekly sync" })).toBeEnabled();
  });

  it("disables every button while one restore is running (no double click)", async () => {
    let release: () => void = () => undefined;
    const { restoreAdmission } = setup([ITEM(), ITEM({ meetingId: "m-2", title: "Other" })], () => new Promise<void>((resolve) => (release = resolve)));
    await userEvent.click(await screen.findByRole("button", { name: "Restore access to Weekly sync" }));
    expect(screen.getByRole("button", { name: "Restore access to Weekly sync" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Restore access to Other" })).toBeDisabled();
    release();
    await waitFor(() => expect(restoreAdmission).toHaveBeenCalledTimes(1));
  });
});
