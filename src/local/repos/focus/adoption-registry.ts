import Dexie, { type Table } from "dexie";
import { REGISTRY_DB_NAME, classifyStorageError, listProfiles } from "../../db";

/*
 * Device-level record of what was done with ownerless Focus data (bare keys, scoped keys of an account without a
 * profile here). It lives in the existing registry database (`meta` table, keys `focus-adoption:<batchId>`), opened
 * through its public name only: the registry is shared by every profile of this device, so a decision made by one
 * profile is visible to all of them, which is what stops one batch from being copied into a second profile.
 *
 * Every transition is a compare-and-set inside ONE registry transaction (IndexedDB serialises read-write transactions
 * on the same store, also across tabs and connections):
 *   (none) -> claimed(profile) -> adopted(profile)         the copy into the profile DB happens between the two
 *   (none) -> discarded                                    explicit, confirmed
 *   adopted-unknown (old localStorage marker) -> claimed(profile), only with an explicit confirmation
 */

export type AdoptionStatus = "claimed" | "adopted" | "adopted-unknown" | "discarded";

export interface AdoptionRecord {
  batchId: string;
  status: AdoptionStatus;
  /** The profile that claimed/adopted the batch (absent for adopted-unknown and discarded). */
  profile?: string;
  at: number;
  /** Set once the copy was confirmed. */
  completedAt?: number;
}

export type ClaimOutcome =
  | { kind: "claimed"; record: AdoptionRecord }
  /** This profile already holds an unfinished claim: finish the same adoption. */
  | { kind: "resume"; record: AdoptionRecord }
  | { kind: "already-adopted"; record: AdoptionRecord }
  | { kind: "taken"; record: AdoptionRecord }
  | { kind: "discarded"; record: AdoptionRecord }
  | { kind: "needs-confirmation"; record: AdoptionRecord };

export const adoptionKey = (batchId: string) => `focus-adoption:${batchId}`;

type MetaTable = Table<{ key: string; value: unknown }, string>;

async function withRegistry<T>(work: (db: Dexie, meta: MetaTable) => Promise<T>): Promise<T> {
  // The public API creates the registry database (and its schema) if it does not exist yet.
  await listProfiles();
  const db = new Dexie(REGISTRY_DB_NAME);
  try {
    await db.open();
    return await work(db, db.table("meta") as MetaTable);
  } catch (error) {
    throw classifyStorageError(error);
  } finally {
    db.close();
  }
}

const isRecord = (value: unknown): value is AdoptionRecord => typeof value === "object" && value !== null && typeof (value as AdoptionRecord).status === "string";

export function readAdoption(batchId: string): Promise<AdoptionRecord | null> {
  return withRegistry(async (_db, meta) => {
    const row = await meta.get(adoptionKey(batchId));
    return isRecord(row?.value) ? row.value : null;
  });
}

/**
 * Claims `batchId` for `profile` (compare-and-set). `liveProfiles` lets a claim whose profile was removed from this
 * device (never completed) be taken over; a completed adoption is never given away.
 */
export function claimAdoption(batchId: string, profile: string, options: { now: number; liveProfiles?: ReadonlySet<string>; confirmedUnknown?: boolean }): Promise<ClaimOutcome> {
  return withRegistry((db, meta) =>
    db.transaction("rw", meta, async () => {
      const key = adoptionKey(batchId);
      const row = await meta.get(key);
      const current = isRecord(row?.value) ? row.value : null;
      const claim = async (): Promise<ClaimOutcome> => {
        const record: AdoptionRecord = { batchId, status: "claimed", profile, at: options.now };
        await meta.put({ key, value: record });
        return { kind: "claimed", record };
      };
      if (!current) return claim();
      if (current.status === "discarded") return { kind: "discarded", record: current };
      if (current.status === "adopted-unknown") return options.confirmedUnknown ? claim() : { kind: "needs-confirmation", record: current };
      if (current.profile === profile) return current.status === "claimed" ? { kind: "resume", record: current } : { kind: "already-adopted", record: current };
      if (current.status === "claimed" && options.liveProfiles && current.profile && !options.liveProfiles.has(current.profile)) return claim();
      return { kind: "taken", record: current };
    }),
  );
}

/** claimed(profile) -> adopted(profile). A no-op when it already is; refuses when another profile holds the batch. */
export function completeAdoption(batchId: string, profile: string, now: number): Promise<boolean> {
  return withRegistry((db, meta) =>
    db.transaction("rw", meta, async () => {
      const key = adoptionKey(batchId);
      const row = await meta.get(key);
      const current = isRecord(row?.value) ? row.value : null;
      if (!current || current.profile !== profile) return false;
      if (current.status === "claimed") await meta.put({ key, value: { ...current, status: "adopted", completedAt: now } satisfies AdoptionRecord });
      return true;
    }),
  );
}

/** Records an explicit Discard. Refuses (false) when the batch is claimed or adopted by a profile. */
export function recordDiscard(batchId: string, now: number): Promise<boolean> {
  return withRegistry((db, meta) =>
    db.transaction("rw", meta, async () => {
      const key = adoptionKey(batchId);
      const row = await meta.get(key);
      const current = isRecord(row?.value) ? row.value : null;
      if (current && current.status !== "discarded" && current.status !== "adopted-unknown") return false;
      if (!current || current.status !== "discarded") await meta.put({ key, value: { batchId, status: "discarded", at: now } satisfies AdoptionRecord });
      return true;
    }),
  );
}

/** Creates a record from the old localStorage marker unless the registry already has one (never overwrites). */
export function seedAdoption(record: AdoptionRecord): Promise<AdoptionRecord> {
  return withRegistry((db, meta) =>
    db.transaction("rw", meta, async () => {
      const key = adoptionKey(record.batchId);
      const row = await meta.get(key);
      if (isRecord(row?.value)) return row.value;
      await meta.put({ key, value: record });
      return record;
    }),
  );
}
