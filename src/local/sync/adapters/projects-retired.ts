/*
 * A record replaced under a new server id (a changed link type, planned time filed again) keeps its local row. The old
 * server record, delivered again, must not take the row back: it is given a local id that has no row.
 */
import { joinKey } from "../ctx";
import { idsTable } from "../tables";
import type { AdapterCtx } from "../types";

export async function retiredId(ctx: AdapterCtx, type: string, serverId: string): Promise<string | null> {
  const moved = await idsTable(ctx.db).get(joinKey(type, serverId));
  return moved && moved.server !== joinKey(type, serverId) ? `retired:${serverId}` : null;
}
