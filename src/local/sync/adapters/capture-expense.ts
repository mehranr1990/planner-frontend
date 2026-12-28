/*
 * An expense made from a capture is posted with FINANCE_TX_FROM_CAPTURE, which keeps the link and sorts the cloud
 * copy of the capture in one step. The server wants that capture open and of type EXPENSE first: the capture adapter
 * sets the type, the finance adapter waits for it. Anything that makes the link impossible falls back to a plain
 * post: an expense is never held back by its capture.
 */
import { joinKey } from "../ctx";
import { recordsTable } from "../tables";
import type { AdapterCtx, Command } from "../types";

export const EXPENSE_TABLES = ["captureInbox", "financeTransactions", "financeTxHistory", "financeLedger"] as const;
const CAPTURE_TYPES = ["CAPTURE", "VOICE_CAPTURE"];

const captureRecord = async (ctx: AdapterCtx, captureId: string) =>
  recordsTable(ctx.db).where("localKey").anyOf(CAPTURE_TYPES.map((type) => joinKey(type, captureId))).first();

/** A first-time expense of this capture is here and not on the server yet. */
export async function linkingExpense(ctx: AdapterCtx, captureId: string): Promise<boolean> {
  for (const name of ["financeTransactions", "financeTxHistory", "financeLedger"]) {
    const rows = (await ctx.db.table(name).filter((r) => r.sourceCaptureId === captureId && !r.replacesId && !r.restoredFromId && r.effect !== "REVERSAL").toArray()) as { id: string; type?: string }[];
    for (const row of rows) {
      if (row.type && row.type !== "EXPENSE") continue;
      if (!(await recordsTable(ctx.db).where("localKey").equals(joinKey("FINANCE_TRANSACTION", row.id)).first())?.rev) return true;
    }
  }
  return false;
}

/** The linked command; null = wait for the capture; undefined = post it on its own. */
export async function fromCapture(ctx: AdapterCtx, captureId: string | null | undefined, expense: Record<string, unknown>): Promise<Command | null | undefined> {
  if (!captureId || expense.type !== "EXPENSE") return undefined;
  const row = (await ctx.db.table("captureInbox").get(captureId)) as { state: string; voiceFileId?: string } | undefined;
  const record = await captureRecord(ctx, captureId);
  if (!row || row.state !== "processed" || record?.blocked || record?.keptLocal || record?.deleted || record?.waiting) return undefined;
  // A recording still on its way (or one that can not be uploaded) must not hold the money back.
  if (!record?.rev) return row.voiceFileId ? undefined : null;
  const rev = record.shadow?.rev ?? record.rev;
  const data = (record.shadow?.data ?? record.baseData) as { state?: string; type?: string } | null;
  if (data?.state !== "INBOX") return undefined;
  if (data.type !== "EXPENSE") return null;
  return { operation: "FINANCE_TX_FROM_CAPTURE", parentId: record.id, baseRevision: rev, body: { expense } };
}
