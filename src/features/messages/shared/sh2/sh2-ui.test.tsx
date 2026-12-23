import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MessagingError } from "@/data/messaging-repositories";
import { MessagingDataProvider } from "@/data/messaging-provider";
import { createMessagingServer } from "@/data/mock/mock-messaging";
import type { SharedRepository } from "@/data/shared/shared-repository";
import type { Sh2Repository } from "@/data/shared/sh2";
import { renderWithProviders } from "@/test/render";
import { setMockPathname } from "@/test/setup";
import { EditHistoryDialog } from "./edit-history-dialog";
import { SearchWorkflow } from "./search-workflow";
import { highlightMatches } from "./sh2-shared";

function withSh2(sh2: Partial<Sh2Repository>) {
  const repository = { ...createMessagingServer({ simulate: false, uploadStepMs: 0 }).as("me"), shared: { sh2 } as unknown as SharedRepository };
  return (node: React.ReactNode) => renderWithProviders(<MessagingDataProvider repository={repository}>{node}</MessagingDataProvider>);
}

describe("SH-2 highlight", () => {
  it("highlights every occurrence, case-insensitively, in English and Persian", () => {
    render(<p>{highlightMatches("Plan the PLAN, then plan again", "plan")}</p>);
    expect(screen.getAllByText(/plan/i, { selector: "mark" })).toHaveLength(3);
    render(<p>{highlightMatches("جلسه‌ی فردا درباره‌ی جلسه", "جلسه")}</p>);
    expect(screen.getAllByText("جلسه", { selector: "mark" })).toHaveLength(2);
  });

  it("treats the query literally (no regular-expression injection)", () => {
    render(<p>{highlightMatches("cost (1+1)? yes", "(1+1)?")}</p>);
    expect(screen.getByText("(1+1)?", { selector: "mark" })).toBeInTheDocument();
  });

  it("windows long text around the first match", () => {
    const text = `${"x".repeat(300)} needle ${"y".repeat(300)}`;
    const { container } = render(<p>{highlightMatches(text, "needle")}</p>);
    expect(container.textContent!.startsWith("…")).toBe(true);
    expect(container.querySelector("mark")?.textContent).toBe("needle");
  });
});

describe("SH-2 edit history", () => {
  it("lists what the server returned newest first and adds no version of its own", async () => {
    const messageRevisions = vi.fn(async () => ({
      items: [
        { revision: 1, text: "first draft", editedAt: "2026-12-01T10:01:00.000Z" },
        { revision: 2, text: "second draft", editedAt: "2026-12-01T10:02:00.000Z" },
      ],
      nextCursor: null,
      hasMore: false,
    }));
    withSh2({ messageRevisions })(<EditHistoryDialog conversationId="c" messageId="m" media={false} onClose={() => {}} />);
    const items = await screen.findAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("second draft");
    expect(items[1]).toHaveTextContent("first draft");
    expect(messageRevisions).toHaveBeenCalledWith("c", "m", undefined);
  });

  it("shows an honest empty state when the server has no revisions", async () => {
    withSh2({ messageRevisions: async () => ({ items: [], nextCursor: null, hasMore: false }) })(<EditHistoryDialog conversationId="c" messageId="m" media={false} onClose={() => {}} />);
    expect(await screen.findByText("This message has no recorded edits.")).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("media messages use the media revisions and a removed caption is labelled", async () => {
    const mediaRevisions = vi.fn(async () => ({ items: [{ revision: 1, caption: null, editedAt: "2026-12-01T10:01:00.000Z" }], nextCursor: null, hasMore: false }));
    withSh2({ mediaRevisions })(<EditHistoryDialog conversationId="c" messageId="m" media onClose={() => {}} />);
    expect(await screen.findByText("Caption removed")).toBeInTheDocument();
    expect(mediaRevisions).toHaveBeenCalled();
  });

  it("shows the refusal for a non-author without retry, and the gone state for an unavailable message", async () => {
    const view = withSh2({ messageRevisions: async () => Promise.reject(new MessagingError("forbidden")) })(<EditHistoryDialog conversationId="c" messageId="m" media={false} onClose={() => {}} />);
    expect(await screen.findByText("Edit history is only available to the author of this message.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    view.unmount();
    withSh2({ messageRevisions: async () => Promise.reject(new MessagingError("not-found")) })(<EditHistoryDialog conversationId="c" messageId="m" media={false} onClose={() => {}} />);
    expect(await screen.findByText(/no longer available/)).toBeInTheDocument();
  });
});

describe("SH-2 search workflow", () => {
  const hit = (id: string, text: string) => ({ conversationId: "c1", conversationTitle: "Crew", kind: "group" as const, source: { kind: "personal" as const, workspaceId: null, name: "" }, messageId: id, state: "VISIBLE" as const, text, createdAt: "2026-12-01T10:00:00.000Z", authorName: "Omid", mine: false, pinned: false });

  it("waits for the minimum length, pages by cursor without duplicates and highlights", async () => {
    setMockPathname("/messages/search");
    const searchPage = vi.fn(async (query: { cursor?: string }) =>
      query.cursor ? { items: [hit("m2", "second hello"), hit("m1", "first hello")], nextCursor: null } : { items: [hit("m1", "first hello")], nextCursor: "next" },
    );
    withSh2({ searchPage })(<SearchWorkflow />);
    const field = screen.getByRole("searchbox", { name: "Search messages" });
    await userEvent.type(field, "h");
    expect(screen.getByText("Type at least 2 characters.")).toBeInTheDocument();
    expect(searchPage).not.toHaveBeenCalled();
    await userEvent.type(field, "ello");
    expect(await screen.findByText("1 result")).toBeInTheDocument();
    expect(searchPage).toHaveBeenCalledTimes(1);
    expect(searchPage.mock.calls[0]![0]).toMatchObject({ q: "hello" });
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getByText("2 results")).toBeInTheDocument());
    expect(searchPage.mock.calls[1]![0]).toMatchObject({ q: "hello", cursor: "next" });
    expect(screen.getAllByText("hello", { selector: "mark" })).toHaveLength(2);
    expect(screen.getAllByRole("link")[0]).toHaveAttribute("href", expect.stringContaining("?m=m1"));
  });

  it("explains a scope that is too large and offers no retry", async () => {
    setMockPathname("/messages/search");
    withSh2({ searchPage: async () => Promise.reject(new MessagingError("too-large", "search-scope")) })(<SearchWorkflow />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Search messages" }), "hello");
    expect(await screen.findByText(/too many conversations/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    setMockPathname("/messages/search");
    withSh2({ searchPage: async () => ({ items: [], nextCursor: null }) })(<SearchWorkflow />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Search messages" }), "zzz");
    expect(await screen.findByText(/Nothing found/)).toBeInTheDocument();
  });
});
