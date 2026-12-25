import { RepositoryError } from "@/data/repositories";
import type { InboxItem, InboxSource } from "@/data/domain";
import type { EmitOp, LocalDb } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { inboxTable, toInboxItem, type InboxRow } from "./rows";

/*
 * Inbox rows shared by the Inbox repository and Brain Dump ("send to Inbox" writes both in one transaction).
 * Everything here runs inside a writeAtomic transaction.
 */

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Snoozed items whose time has come are untriaged again, tagged "back from snooze". Derived from the planner clock
 * at read time (no timer, no write): a closed tab wakes the same items when it is opened again.
 */
export function effective(row: InboxRow, nowMs: number): InboxRow {
  if (row.state === "snoozed" && row.snoozedUntil && Date.parse(row.snoozedUntil) <= nowMs) {
    const woken: InboxRow = { ...row, state: "untriaged", backFromSnooze: true };
    delete woken.snoozedUntil;
    return woken;
  }
  return row;
}

/** `extra` carries a local voice recording (P16): it is part of the same create row and op. */
export async function insertInbox(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, text: string, source: InboxSource, extra?: Pick<InboxRow, "voiceFileId" | "audioSeconds">): Promise<InboxItem> {
  if (text.trim() === "") throw new RepositoryError("invalid", "A capture needs text");
  const last = await inboxTable(db).orderBy("seq").last();
  const row: InboxRow = {
    id: ctx.newId(),
    text: text.trim(),
    source,
    capturedAt: ctx.now(),
    state: "untriaged",
    rev: 1,
    updatedAt: ctx.clock(),
    seq: (last?.seq ?? 0) + 1,
    ...extra,
  };
  await inboxTable(db).add(row);
  const item = toInboxItem(row);
  emit({ entityType: "inboxItem", entityId: row.id, op: "create", payload: item });
  return item;
}

/** Reads the items (effective view), throwing not-found for any unknown id before anything is written. */
export async function loadInbox(db: LocalDb, ctx: LocalRepoContext, ids: readonly string[]): Promise<{ stored: InboxRow; view: InboxRow }[]> {
  const nowMs = Date.parse(ctx.now());
  const out: { stored: InboxRow; view: InboxRow }[] = [];
  for (const id of ids) {
    const stored = await inboxTable(db).get(id);
    if (!stored) throw new RepositoryError("not-found", `No inbox item "${id}"`);
    out.push({ stored, view: structuredClone(effective(stored, nowMs)) });
  }
  return out;
}

/** Stores `next` over `stored` (rev + 1, one update op); a write that changes nothing is skipped. Returns the domain item. */
export async function saveInbox(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, stored: InboxRow, next: InboxRow): Promise<InboxItem> {
  if (stable(toInboxItem(next)) === stable(toInboxItem(stored))) return toInboxItem(next);
  const row: InboxRow = { ...next, rev: stored.rev + 1, updatedAt: ctx.clock() };
  await inboxTable(db).put(row);
  const item = toInboxItem(row);
  emit({ entityType: "inboxItem", entityId: row.id, op: "update", baseRev: stored.rev, payload: item });
  return item;
}

/** Drops an item (Brain Dump undo of "send to Inbox"); an unknown id is ignored. */
export async function dropInboxIfAny(db: LocalDb, ctx: LocalRepoContext, emit: EmitOp, id: string): Promise<void> {
  const stored = await inboxTable(db).get(id);
  if (!stored || stored.state === "dropped") return;
  await saveInbox(db, ctx, emit, stored, { ...effective(stored, Date.parse(ctx.now())), state: "dropped" });
}

export { stable };
