import Dexie, { type Table } from "dexie";
import { REGISTRY_DB_NAME } from "../db";

/*
 * Small key/value access to the registry's `meta` table (the one that already holds `activeProfile`).
 * registry.ts keeps its connection private, so this opens its own over the SAME database with the SAME
 * schema (version 1: profiles "id", meta "key"). If registry.ts ever bumps its version, bump it here too.
 * Every call is best-effort: this is only a cache and a notice queue, so a storage failure must never
 * block the profile or the app (it just means "unknown").
 */
interface MetaRow {
  key: string;
  value: unknown;
}
interface Registry extends Dexie {
  profiles: Table<{ id: string }, string>;
  meta: Table<MetaRow, string>;
}

let conn: Registry | null = null;
function open(): Registry {
  if (conn && conn.isOpen()) return conn;
  const db = new Dexie(REGISTRY_DB_NAME) as Registry;
  db.version(1).stores({ profiles: "id", meta: "key" });
  db.on("close", () => {
    if (conn === db) conn = null;
  });
  conn = db;
  return db;
}

export async function readMeta<T>(key: string): Promise<T | undefined> {
  try {
    return (await open().meta.get(key))?.value as T | undefined;
  } catch {
    return undefined;
  }
}

export async function writeMeta(key: string, value: unknown): Promise<boolean> {
  try {
    await open().meta.put({ key, value });
    return true;
  } catch {
    return false;
  }
}

export async function deleteMeta(key: string): Promise<void> {
  try {
    await open().meta.delete(key);
  } catch {
    // best-effort
  }
}
