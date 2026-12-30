import type Dexie from "dexie";
import type { Transaction } from "dexie";
import { v1 } from "./migrations/v1";
import { v2 } from "./migrations/v2";
import { v3 } from "./migrations/v3";
import { v4 } from "./migrations/v4";
import { v5 } from "./migrations/v5";
import { v6 } from "./migrations/v6";
import { v7 } from "./migrations/v7";
import { v8 } from "./migrations/v8";
import { v9 } from "./migrations/v9";
import { v10 } from "./migrations/v10";
import { v11 } from "./migrations/v11";
import { v12 } from "./migrations/v12";
import { v13 } from "./migrations/v13";
import { v14 } from "./migrations/v14";
import { v16 } from "./migrations/v16";
import { v17 } from "./migrations/v17";

export interface Migration {
  version: number;
  stores: Record<string, string | null>;
  upgrade?: (tx: Transaction) => Promise<void> | void;
}

// Append only; never edit a shipped migration.
// NEXT_PUBLIC_LOCAL_SCHEMA_CAP is a release-skew TEST hook only (builds an older "version A" that knows fewer migrations).
const CAP = Number(process.env.NEXT_PUBLIC_LOCAL_SCHEMA_CAP) || Number.POSITIVE_INFINITY;
export const MIGRATIONS: readonly Migration[] = [v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v16, v17].filter((m) => m.version <= CAP);

export const SCHEMA_VERSION: number = Math.max(...MIGRATIONS.map((m) => m.version));

export function applyMigrations(db: Dexie, migrations: readonly Migration[] = MIGRATIONS): void {
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    const v = db.version(m.version).stores(m.stores);
    if (m.upgrade) v.upgrade(m.upgrade);
  }
}
