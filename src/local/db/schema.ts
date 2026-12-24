import type Dexie from "dexie";
import type { Transaction } from "dexie";
import { v1 } from "./migrations/v1";
import { v2 } from "./migrations/v2";

export interface Migration {
  version: number;
  stores: Record<string, string | null>;
  upgrade?: (tx: Transaction) => Promise<void> | void;
}

// Append only; never edit a shipped migration.
// NEXT_PUBLIC_LOCAL_SCHEMA_CAP is a release-skew TEST hook only (builds an older "version A" that knows fewer migrations).
const CAP = Number(process.env.NEXT_PUBLIC_LOCAL_SCHEMA_CAP) || Number.POSITIVE_INFINITY;
export const MIGRATIONS: readonly Migration[] = [v1, v2].filter((m) => m.version <= CAP);

export const SCHEMA_VERSION: number = Math.max(...MIGRATIONS.map((m) => m.version));

export function applyMigrations(db: Dexie, migrations: readonly Migration[] = MIGRATIONS): void {
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    const v = db.version(m.version).stores(m.stores);
    if (m.upgrade) v.upgrade(m.upgrade);
  }
}
