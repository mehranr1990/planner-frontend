import type { LocalDb } from "../../../db";
import type { LocalRepoContext } from "../../shared/context";
import { exportHeldProject, type HeldOutboxRecord, type HeldProjectExport } from "./hold";
import { holdsTable, projectsTable } from "./rows";

/*
 * What a person can do with a HELD Project (P12 D-11/D-12) without a network. Nothing here is destructive and nothing
 * touches the outbox: ops stay pending with `heldProjectId`. "Discard my unsent edits" is deliberately NOT built here
 * (HELD_DISCARD_AVAILABLE): it is a later decision, never a silent default.
 */

export const HELD_DISCARD_AVAILABLE = false;

/** The one local choice that exists today. Stored as a `meta` row so P18 can read it; it releases nothing. */
export type HeldChoice = "keep-read-only";

const choiceKey = (projectId: string) => `projectHeldChoice:${projectId}`;

export interface HeldState {
  held: boolean;
  /** epoch ms the hold started. */
  since: number | null;
  /** Ops that never reached the server and are on hold for this Project. */
  unsentOps: number;
  choice: { choice: HeldChoice; at: number } | null;
}

/** Reads only. `held:false` for an unknown, deleted or ordinary Project. */
export async function readHeldState(db: LocalDb, projectId: string): Promise<HeldState> {
  const row = await projectsTable(db).get(projectId);
  const hold = await holdsTable(db).get(projectId);
  if (!row || row.deletedAt !== undefined || !hold) return { held: false, since: null, unsentOps: 0, choice: null };
  const ops = (await db.outbox.toArray()).filter((op) => (op as HeldOutboxRecord).heldProjectId === projectId);
  const stored = (await db.meta.get(choiceKey(projectId)))?.value as { choice: HeldChoice; at: number } | undefined;
  return { held: true, since: hold.since, unsentOps: ops.length, choice: stored ?? null };
}

/** Records "keep as read-only local copy". Idempotent; no row of the Project and no outbox op is touched. */
export async function keepHeldAsReadOnlyCopy(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<void> {
  if (!(await holdsTable(db).get(projectId))) return;
  if (await db.meta.get(choiceKey(projectId))) return;
  await db.meta.put({ key: choiceKey(projectId), value: { choice: "keep-read-only" satisfies HeldChoice, at: ctx.clock() } });
}

const SECRET_KEY = /token|secret|password|passwd|authorization|cookie|api[-_]?key|credential/i;

/** Defence in depth: a value under a secret-looking key is replaced visibly, never exported. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, SECRET_KEY.test(key) ? "[redacted]" : scrub(inner)]));
  }
  return value;
}

export interface HeldExportFile {
  filename: string;
  json: string;
  data: HeldProjectExport;
}

/** The export as a JSON file body: the Project rows and every unsent op, no secrets. Works offline, even while held. */
export async function buildHeldExportFile(db: LocalDb, ctx: LocalRepoContext, projectId: string): Promise<HeldExportFile> {
  const data = scrub(await exportHeldProject(db, ctx, projectId)) as HeldProjectExport;
  const key = data.project.key.replace(/[^A-Za-z0-9_-]/g, "") || "project";
  return { filename: `planexa-project-${key}-local-work.json`, json: JSON.stringify(data, null, 2), data };
}

/** Browser download of a file body (no network). */
export function downloadJson(filename: string, json: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
