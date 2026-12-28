/*
 * What the account holds that this app has no screen for: comments on a Project, goal or document, and morning /
 * evening reviews (made online). Sync keeps them in its records; the Sync screen shows them, read only.
 */
import type { LocalDb } from "../db";
import { createAdapterCtx } from "./ctx";
import { recordsTable } from "./tables";

export interface CloudOnlyItem {
  key: string;
  kind: "PROJECT" | "GOAL" | "DOCUMENT" | "MORNING" | "EVENING";
  /** What it belongs to (a name) or the day it is about. */
  about: string;
  text: string;
}

const TARGETS = { PROJECT: ["PROJECT", "projects", "name"], GOAL: ["PROJECT_GOAL", "projectGoals", "title"], DOCUMENT: ["PROJECT_DOCUMENT", "projectDocuments", "title"] } as const;

export async function readCloudOnly(db: LocalDb): Promise<CloudOnlyItem[]> {
  const ctx = createAdapterCtx(db, Date.now);
  const records = await recordsTable(db).where("type").anyOf("PROJECT_COMMENT", "PLANNING_REVIEW").toArray();
  const out: CloudOnlyItem[] = [];
  for (const record of records) {
    if (record.shadow ? record.shadow.deleted : record.deleted) continue;
    const data = (record.shadow?.data ?? record.baseData) as { target?: { kind: string; id: string }; body?: string; kind?: string; localDate?: string; reflection?: string } | null;
    if (!data) continue;
    if (record.type === "PLANNING_REVIEW") {
      if (data.kind === "MORNING" || data.kind === "EVENING") out.push({ key: record.key, kind: data.kind, about: data.localDate ?? "", text: data.reflection ?? "" });
      continue;
    }
    const kind = data.target?.kind;
    if (kind !== "PROJECT" && kind !== "GOAL" && kind !== "DOCUMENT") continue;
    const [type, table, field] = TARGETS[kind];
    const row = (await db.table(table).get(await ctx.localId(type, data.target!.id))) as Record<string, string> | undefined;
    out.push({ key: record.key, kind, about: row?.[field] ?? "", text: data.body ?? "" });
  }
  return out.sort((a, b) => a.about.localeCompare(b.about) || a.key.localeCompare(b.key));
}
