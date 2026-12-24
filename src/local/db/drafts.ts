import { classifyStorageError, LocalStorageError } from "./errors";
import { isConnectionClosed } from "./local-db";
import type { LocalDb } from "./types";

async function run<T>(db: LocalDb, fn: () => Promise<T>): Promise<T> {
  if (isConnectionClosed(db)) throw new LocalStorageError("closed", "Local database connection is closed.");
  try {
    return await fn();
  } catch (e) {
    throw classifyStorageError(e);
  }
}

export function saveDraft(db: LocalDb, key: string, value: unknown): Promise<void> {
  return run(db, async () => {
    await db.drafts.put({ key, value, updatedAt: Date.now() });
  });
}

export function loadDraft<T>(db: LocalDb, key: string): Promise<T | undefined> {
  return run(db, async () => (await db.drafts.get(key))?.value as T | undefined);
}

export function clearDraft(db: LocalDb, key: string): Promise<void> {
  return run(db, () => db.drafts.delete(key));
}

/** Drafts whose key starts with `prefix`, newest first (one tab's draft per key; see routes/tab-drafts.ts). */
export function listDrafts<T>(db: LocalDb, prefix: string): Promise<{ key: string; value: T; updatedAt: number }[]> {
  return run(db, async () => {
    const rows = await db.drafts.where("key").startsWith(prefix).toArray();
    return rows.map((row) => ({ key: row.key, value: row.value as T, updatedAt: row.updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
  });
}

/** Moves a draft to another key in ONE transaction (adoption of a closed tab's draft): never both, never neither. */
export function moveDraft(db: LocalDb, from: string, to: string): Promise<boolean> {
  return run(db, () =>
    db.transaction("rw", db.drafts, async () => {
      const row = await db.drafts.get(from);
      if (!row) return false;
      await db.drafts.put({ key: to, value: row.value, updatedAt: row.updatedAt });
      await db.drafts.delete(from);
      return true;
    }),
  );
}
