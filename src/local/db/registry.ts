import Dexie, { type Table } from "dexie";
import { classifyStorageError } from "./errors";
import { closeLocalDb } from "./local-db";
import { dbNameFor, REGISTRY_DB_NAME } from "./names";
import type { ProfileId, ProfileMode, ProfileRecord } from "./types";


export async function profileIdForAccount(serverUserId: string): Promise<ProfileId> {
  const data = new TextEncoder().encode(serverUserId);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `acct-${hex.slice(0, 24)}`;
}

interface RegistryDb extends Dexie {
  profiles: Table<ProfileRecord, string>;
  meta: Table<{ key: string; value: unknown }, string>;
}

let registry: RegistryDb | null = null;
function reg(): RegistryDb {
  if (registry && registry.isOpen()) return registry;
  const db = new Dexie(REGISTRY_DB_NAME) as RegistryDb;
  db.version(1).stores({ profiles: "id", meta: "key" });
  // If another tab closes us, drop the cache so the next call reconnects.
  db.on("close", () => {
    if (registry === db) registry = null;
  });
  registry = db;
  return db;
}

async function guard<T>(fn: (db: RegistryDb) => Promise<T>): Promise<T> {
  try {
    return await fn(reg());
  } catch (e) {
    throw classifyStorageError(e);
  }
}

export function listProfiles(): Promise<ProfileRecord[]> {
  return guard((db) => db.profiles.toArray());
}

export function ensureProfile(p: {
  id: ProfileId;
  mode: ProfileMode;
  accountRef?: string;
}): Promise<ProfileRecord> {
  return guard((db) =>
    db.transaction("rw", db.profiles, async () => {
      const now = Date.now();
      const existing = await db.profiles.get(p.id);
      // Existing rows keep their mode: switching mode is an explicit setProfileMode call.
      if (existing) {
        const next = { ...existing, lastOpenedAt: now };
        await db.profiles.put(next);
        return next;
      }
      const rec: ProfileRecord = { id: p.id, mode: p.mode, createdAt: now, lastOpenedAt: now };
      if (p.accountRef !== undefined) rec.accountRef = p.accountRef;
      await db.profiles.add(rec);
      return rec;
    }),
  );
}

export function setProfileMode(id: ProfileId, mode: ProfileMode): Promise<void> {
  return guard(async (db) => {
    await db.profiles.update(id, { mode });
  });
}

export function getActiveProfile(): Promise<ProfileId | undefined> {
  return guard(async (db) => {
    const row = await db.meta.get("activeProfile");
    return typeof row?.value === "string" ? row.value : undefined;
  });
}

export function setActiveProfile(id: ProfileId): Promise<void> {
  return guard(async (db) => {
    await db.meta.put({ key: "activeProfile", value: id });
  });
}

/** Explicit user action only; deletes just this profile's database and registry row. */
export async function removeProfileData(id: ProfileId): Promise<void> {
  closeLocalDb(id);
  try {
    await Dexie.delete(dbNameFor(id));
  } catch (e) {
    throw classifyStorageError(e);
  }
  await guard((db) =>
    db.transaction("rw", db.profiles, db.meta, async () => {
      await db.profiles.delete(id);
      const active = await db.meta.get("activeProfile");
      if (active?.value === id) await db.meta.delete("activeProfile");
    }),
  );
}
