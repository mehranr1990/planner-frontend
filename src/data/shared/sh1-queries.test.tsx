import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { Message, MessagePage } from "../messaging-domain";
import { pageFeedCursors, type FeedMessage, type Sh1Repository } from "./sh1";
import { createPollerRegistry, type ChangesPage, type RecoveryPage } from "./sh1-polling";
import { useConversationFeed } from "./sh1-queries";

const CID = "conv-1";
let sh1: Sh1Repository;
vi.mock("./use-shared", () => ({ useShared: () => ({ sh1 }) }));

const raw = (n: number, patch: Partial<FeedMessage> = {}) => ({ id: `m${n}`, sequence: String(n), revision: 1, state: "VISIBLE", conversationId: CID, ...patch }) as unknown as FeedMessage;
const message = (n: number, patch: Partial<Message> = {}) =>
  ({ id: `m${n}`, conversationId: CID, mine: false, state: "visible", body: `b${n}`, createdAt: new Date(2026, 0, 1, 10, n).toISOString(), attachments: [], receipt: null, replyTo: null, author: { id: "p", name: "P", initials: "P" }, ...patch }) as unknown as Message;
const page = (...items: Message[]): MessagePage => ({ items, firstUnreadId: null, unreadCount: 0, joinedLater: false, joinedAt: "" });

function setup(changes: (cursor: string) => Promise<ChangesPage<FeedMessage>>) {
  const changeSpy = vi.fn(changes);
  const recover = vi.fn(async (): Promise<RecoveryPage<FeedMessage>> => ({ items: [raw(1)], nextCursor: null, hasMore: false, changeCursor: "rc" }));
  sh1 = {
    recovery: vi.fn(),
    mediaTimeline: vi.fn(),
    mediaChanges: vi.fn(),
    source: () => ({ recover, changes: changeSpy }),
    mapMessages: async (_cid: string, items: FeedMessage[]) => items.map((i: FeedMessage) => message(Number(i.id.slice(1)), i.state === "DELETED" ? { state: "deleted", body: "" } : {})),
    sequenceOf: (id: string) => id.slice(1),
    pollers: createPollerRegistry<FeedMessage>(),
  } as unknown as Sh1Repository;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const initial = page(message(1));
  pageFeedCursors.set(initial, "start");
  client.setQueryData(["messaging", "page", CID], initial);
  client.setQueryData(["messaging", "conversation", CID], { access: "member", id: CID });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper, changeSpy, recover };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useConversationFeed", () => {
  it("applies a polled message and an edit into the page cache once, then releases the poller on unmount", async () => {
    let n = 0;
    const { client, wrapper, changeSpy } = setup(async (cursor) => {
      n++;
      if (n === 1) return { items: [{ sequence: "10", kind: "CREATE", message: raw(2) }], nextCursor: "n1", hasMore: false };
      if (n === 2) return { items: [{ sequence: "11", kind: "EDIT", message: raw(2, { revision: 2 }) }], nextCursor: "n2", hasMore: false };
      return { items: [], nextCursor: cursor, hasMore: false };
    });
    const view = renderHook(() => useConversationFeed(CID, true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(changeSpy).toHaveBeenCalledWith("start");
    const afterFirst = client.getQueryData<MessagePage>(["messaging", "page", CID])!;
    expect(afterFirst.items.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(afterFirst.unreadCount).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    const afterEdit = client.getQueryData<MessagePage>(["messaging", "page", CID])!;
    expect(afterEdit.items.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(sh1.pollers.size()).toBe(1);
    view.unmount();
    expect(sh1.pollers.size()).toBe(0);
    const calls = changeSpy.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(changeSpy.mock.calls.length).toBe(calls);
  });

  it("a 403 drops the cached conversation to the removed state, clears its history and never polls again", async () => {
    const { client, wrapper, changeSpy } = setup(async () => {
      throw new ApiHttpError(403, undefined, undefined);
    });
    renderHook(() => useConversationFeed(CID, true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(client.getQueryData(["messaging", "conversation", CID])).toEqual({ access: "removed" });
    expect(client.getQueryData(["messaging", "page", CID])).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(changeSpy).toHaveBeenCalledTimes(1);
  });

  it("a 404 shows the not-available state", async () => {
    const { client, wrapper } = setup(async () => {
      throw new ApiHttpError(404, undefined, undefined);
    });
    renderHook(() => useConversationFeed(CID, true), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(client.getQueryData(["messaging", "conversation", CID])).toEqual({ access: "not-found" });
  });

  it('a non-writable direct conversation (blocked pair) polls far less than a writable one; the group cadence is unchanged', async () => {
    const reads = async (detail: object) => {
      const { client, wrapper, changeSpy } = setup(async (cursor) => ({ items: [], nextCursor: cursor, hasMore: false }));
      client.setQueryData(['messaging', 'conversation', CID], detail);
      const view = renderHook(() => useConversationFeed(CID, true), { wrapper });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300_000);
      });
      view.unmount();
      return changeSpy.mock.calls.length;
    };
    const blocked = await reads({ access: 'member', id: CID, kind: 'direct', canPost: false });
    const writable = await reads({ access: 'member', id: CID, kind: 'direct', canPost: true });
    const group = await reads({ access: 'member', id: CID, kind: 'private-group', canPost: false });
    expect(blocked).toBeLessThan(writable);
    expect(blocked).toBeLessThanOrEqual(10);
    expect(group).toBe(writable);
  });

  it("does nothing until the history read is on screen", async () => {
    const { wrapper, changeSpy, recover } = setup(async (cursor) => ({ items: [], nextCursor: cursor, hasMore: false }));
    renderHook(() => useConversationFeed(CID, false), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(changeSpy).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
  });
});
