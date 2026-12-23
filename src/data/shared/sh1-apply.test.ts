import { describe, expect, it } from "vitest";
import type { Message, MessagePage } from "../messaging-domain";
import { applyToMedia, applyToPage, type MediaRow } from "./sh1-apply";

const message = (n: number, patch: Partial<Message> = {}): Message => ({
  id: `m${n}`,
  conversationId: "c1",
  author: { id: "p1", name: "Ana", initials: "A" },
  mine: false,
  createdAt: new Date(2026, 0, 1, 10, n).toISOString(),
  editedAt: null,
  state: "visible",
  body: `body ${n}`,
  replyTo: null,
  attachments: [],
  reactions: [],
  forwarded: false,
  pinned: false,
  mentionsMe: false,
  taskLink: null,
  thread: null,
  parentId: null,
  alsoInConversation: false,
  receipt: null,
  clientOpId: null,
  fromBlocked: false,
  can: { editHoursLeft: null, deleteForEveryone: { allowed: false, reason: "not-author" }, pin: false, moderate: false },
  ...patch,
});
const page = (...items: Message[]): MessagePage => ({ items, firstUnreadId: null, unreadCount: 0, joinedLater: false, joinedAt: "" });
const seq = (id: string) => id.slice(1);
const file = (id: string) => ({ id, kind: "file" as const, name: `${id}.txt`, bytes: 5, mime: "text/plain", shareable: true });

describe("SH-1 applying polled updates to the screen", () => {
  it("upserts by id (no duplicate), keeps server order and counts new foreign messages as unread", () => {
    const before = page(message(1), message(2));
    const next = applyToPage(before, { mode: "merge", messages: [message(2, { body: "edited" }), message(3)], removed: [] }, seq);
    expect(next.items.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(next.items[1]!.body).toBe("edited");
    expect(next.unreadCount).toBe(1);
  });

  it("orders by sequence even when a message arrives out of order", () => {
    const next = applyToPage(page(message(1), message(5)), { mode: "merge", messages: [message(3)], removed: [] }, seq);
    expect(next.items.map((m) => m.id)).toEqual(["m1", "m3", "m5"]);
  });

  it("applies delete in place as a tombstone and removes hidden messages", () => {
    const next = applyToPage(page(message(1), message(2), message(3)), { mode: "merge", messages: [message(2, { state: "deleted", body: "" })], removed: ["m3"] }, seq);
    expect(next.items.map((m) => `${m.id}:${m.state}`)).toEqual(["m1:visible", "m2:deleted"]);
    expect(next.unreadCount).toBe(0);
  });

  it("my own new message is not unread; replace swaps the whole list without duplicates", () => {
    const next = applyToPage(page(message(1), message(2)), { mode: "replace", messages: [message(1), message(2), message(4, { mine: true })], removed: [] }, seq);
    expect(next.items.map((m) => m.id)).toEqual(["m1", "m2", "m4"]);
    expect(next.unreadCount).toBe(0);
    const shrunk = applyToPage(next, { mode: "replace", messages: [message(4, { mine: true })], removed: [] }, seq);
    expect(shrunk.items.map((m) => m.id)).toEqual(["m4"]);
  });

  it("fills a reply preview from the message on screen and keeps an existing receipt", () => {
    const before = page(message(1, { body: "the parent" }), message(2, { mine: true, receipt: "delivered" }));
    const next = applyToPage(before, { mode: "merge", messages: [message(3, { replyTo: { id: "m1", author: "", excerpt: "", deleted: false } }), message(2, { mine: true, body: "edited", receipt: null })], removed: [] }, seq);
    expect(next.items.find((m) => m.id === "m3")!.replyTo).toMatchObject({ excerpt: "the parent", author: "Ana", deleted: false });
    expect(next.items.find((m) => m.id === "m2")!.receipt).toBe("delivered");
  });
});

describe("SH-1 media tab updated in place", () => {
  const row = (n: number): MediaRow => {
    const m = message(n, { attachments: [file(`a${n}`)] });
    return { message: m, attachment: m.attachments[0]! };
  };
  it("adds new media newest first, replaces by message and drops deleted / removed ones", () => {
    const rows = [row(2), row(1)];
    const added = applyToMedia(rows, { mode: "merge", messages: [message(3, { attachments: [file("a3")] })], removed: [] });
    expect(added.map((r) => r.attachment.id)).toEqual(["a3", "a2", "a1"]);
    const deleted = applyToMedia(added, { mode: "merge", messages: [message(2, { state: "deleted", body: "", attachments: [file("a2")] })], removed: ["m1"] });
    expect(deleted.map((r) => r.attachment.id)).toEqual(["a3"]);
  });
  it("replace rebuilds from the recovered snapshot", () => {
    const rebuilt = applyToMedia([row(1)], { mode: "replace", messages: [message(7, { attachments: [file("a7")] }), message(8)], removed: [] });
    expect(rebuilt.map((r) => r.attachment.id)).toEqual(["a7"]);
  });
});
