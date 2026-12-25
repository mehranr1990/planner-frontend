import { z } from "zod";
import { sha256Hex } from "./codec";

/** The format this build writes and the newest one it can read. */
export const FORMAT_VERSION = 1;
export const BACKUP_EXTENSION = ".planexa-backup";
export const MANIFEST_FILE = "manifest.json";
export const dataFile = (table: string) => `data/${table}.ndjson`;
export const blobFile = (id: string) => `blobs/${id}`;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 hex digits");

export const manifestSchema = z.looseObject({
  formatVersion: z.number().int().min(1),
  appBuild: z.string().optional(),
  dbSchemaVersion: z.number().int().min(1),
  createdAt: z.number().int().nonnegative(),
  backupId: z.string().min(8),
  profile: z.object({
    profileId: z.string().min(8),
    mode: z.enum(["no-account", "account-sync-off", "account-sync-on"]),
  }),
  entities: z.record(z.string(), z.object({ count: z.number().int().nonnegative(), file: z.string(), sha256: hex64 })),
  blobs: z.array(z.object({ id: z.string().min(1), table: z.string(), sha256: hex64, size: z.number().int().nonnegative(), mime: z.string() })),
  outboxCount: z.number().int().nonnegative(),
  pendingVsConfirmed: z.object({
    pending: z.number().int().nonnegative(),
    sending: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    confirmed: z.number().int().nonnegative(),
  }),
  includes: z.record(z.string(), z.unknown()),
  missing: z.array(z.looseObject({ kind: z.string(), reason: z.string() })),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

/** Part of the manifest read before anything else (so a newer format is rejected before rows are parsed). */
export const manifestHeadSchema = z.looseObject({ formatVersion: z.number().int().min(1), dbSchemaVersion: z.number().int().min(1) });

export interface FormatDocument {
  manifest: Record<string, unknown>;
  rows: Record<string, unknown[]>;
}
export interface FormatMigration {
  from: number;
  to: number;
  migrate(doc: FormatDocument): FormatDocument;
}
/**
 * Forward chain for backups written by older formats: one step per version, applied in order until FORMAT_VERSION.
 * v1 is the first format, so the chain is empty; the reader is cumulative (an older file is never refused for age).
 */
export const FORMAT_MIGRATIONS: readonly FormatMigration[] = [];

/** Opaque identity of a profile inside a backup (the raw id is never written). Same id on any device = same identity. */
export async function profileIdentity(profileId: string): Promise<string> {
  return (await sha256Hex(`planexa-backup-profile:${profileId}`)).slice(0, 32);
}
