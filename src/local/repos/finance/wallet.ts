import type { LocalDb, OutboxOp } from "../../db";
import type { LocalRepoContext } from "../shared/context";
import { IRR_SCALE } from "./money";
import { TABLES, type AccountRow } from "./rows";

/**
 * Oldest active IRR finance ledger account (createdAt, id); creates "Personal" (+ its create op) when there is none.
 * Call inside the finance write that posts to it, so two concurrent first writes make one account.
 */
export async function walletAccount(db: LocalDb, ctx: LocalRepoContext, now: number, emit: (op: OutboxOp) => void): Promise<string> {
  const accounts = db.table<AccountRow, string>(TABLES.accounts);
  const live = (await accounts.toArray()).filter((a) => a.currency === "IRR" && !a.archived).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  if (live[0]) return live[0].id;
  const row: AccountRow = { id: ctx.newId(), name: "Personal", currency: "IRR", scale: IRR_SCALE, archived: false, createdAt: now, rev: 1, updatedAt: now };
  await accounts.add(row);
  emit({ entityType: "finance-account", entityId: row.id, op: "create", payload: { ...row } });
  return row.id;
}
