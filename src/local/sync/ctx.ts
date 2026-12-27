import type { LocalDb } from "../db";
import { idsTable, recordsTable } from "./tables";
import type { AdapterCtx } from "./types";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const joinKey = (type: string, id: string) => `${type}|${id}`;

export function createAdapterCtx(db: LocalDb, now: () => number): AdapterCtx {
  return {
    db,
    now,
    async serverId(type, localId) {
      const mapped = await idsTable(db).get(joinKey(type, localId));
      if (mapped) return mapped.server.slice(type.length + 1);
      if (UUID.test(localId)) return localId.toLowerCase();
      const id = crypto.randomUUID();
      await idsTable(db).put({ key: joinKey(type, localId), server: joinKey(type, id) });
      return id;
    },
    async localId(type, serverId) {
      const mapped = await idsTable(db).where("server").equals(joinKey(type, serverId)).first();
      return mapped ? mapped.key.slice(type.length + 1) : serverId;
    },
    async rev(type, localId) {
      const record = await recordsTable(db).where("localKey").equals(joinKey(type, localId)).first();
      return record?.rev ?? 0;
    },
  };
}
