import type { Migration } from "../schema";

// Additive only: a `rev` index on tasks plus a schemaLog table. Exists mainly so upgrade-with-data is provable.
export const v2: Migration = {
  version: 2,
  stores: {
    tasks: "id, updatedAt, date, done, rev",
    schemaLog: "++id",
  },
  async upgrade(tx) {
    await tx.table("schemaLog").add({ version: 2, at: Date.now() });
  },
};
