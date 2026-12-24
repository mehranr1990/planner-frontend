import type { Migration } from "../schema";

export const v1: Migration = {
  version: 1,
  stores: {
    meta: "key",
    outbox: "++seq, &opId, entityType, entityId, status, createdAt",
    drafts: "key",
    tasks: "id, updatedAt, date, done",
    tombstones: "id",
  },
};
