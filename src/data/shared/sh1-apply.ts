import type { Attachment, Message, MessagePage } from "../messaging-domain";

/*
 * P08 SH-1 — how polled / recovered messages land in what is on screen (pure).
 * Never fabricates: a message is shown exactly as the server's current view says; ids are unique;
 * order is the server sequence (messages whose sequence is unknown stay after the known ones, in arrival order).
 */

export type MediaRow = { message: Message; attachment: Attachment };

export interface FeedApply {
  mode: "replace" | "merge";
  /** Mapped messages, ordered by sequence, unique by id. */
  messages: readonly Message[];
  /** Ids that are no longer visible to me. */
  removed: readonly string[];
}

const compare = (a: string | undefined, b: string | undefined) => {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** A reply preview needs its parent; a polled batch rarely contains it, so it is filled from what is on screen. */
function withReplyPreview(message: Message, known: ReadonlyMap<string, Message>): Message {
  const reply = message.replyTo;
  if (!reply || reply.excerpt) return message;
  const parent = known.get(reply.id);
  if (!parent) return message;
  return { ...message, replyTo: { ...reply, author: reply.author || parent.author.name, excerpt: parent.state === "visible" ? parent.body.slice(0, 120) : "", deleted: parent.state !== "visible" } };
}

export function applyToPage(page: MessagePage, apply: FeedApply, sequenceOf: (id: string) => string | undefined): MessagePage {
  const before = new Map(page.items.map((m) => [m.id, m] as const));
  const next = new Map<string, Message>(apply.mode === "replace" ? [] : before);
  for (const id of apply.removed) next.delete(id);
  for (const incoming of apply.messages) {
    const previous = before.get(incoming.id);
    const filled = withReplyPreview(incoming, before);
    next.set(incoming.id, previous && filled.receipt === null && previous.receipt && previous.mine === filled.mine ? { ...filled, receipt: previous.receipt } : filled);
  }
  const items = [...next.values()]
    .map((message, index) => ({ message, index }))
    .sort((a, b) => compare(sequenceOf(a.message.id), sequenceOf(b.message.id)) || a.index - b.index)
    .map((entry) => entry.message);
  // Messages from others that were not on screen yet are unread while the conversation is open (the screen marks them read).
  const arrived = apply.messages.filter((m) => !before.has(m.id) && !m.mine && m.state === "visible").length;
  return { ...page, items, unreadCount: page.unreadCount + arrived };
}

const byNewest = (a: MediaRow, b: MediaRow) => Date.parse(b.message.createdAt) - Date.parse(a.message.createdAt);
const toRows = (messages: readonly Message[]): MediaRow[] =>
  messages
    .filter((m) => m.state === "visible")
    .flatMap((message) => message.attachments.map((attachment) => ({ message, attachment })))
    .sort(byNewest);

/** The Media tab's rows (visible messages' READY attachments, newest first) updated in place. */
export function applyToMedia(rows: readonly MediaRow[], apply: FeedApply): MediaRow[] {
  if (apply.mode === "replace") return toRows(apply.messages);
  const touched = new Set([...apply.removed, ...apply.messages.map((m) => m.id)]);
  return [...rows.filter((row) => !touched.has(row.message.id)), ...toRows(apply.messages)].sort(byNewest);
}
