/*
 * What hangs on a deleted item and would go with it (checklist, notes, links, changed occurrences). It is kept in the
 * set-aside copy, so "Recover as new" can bring it back, and an edit of it alone is never lost with the deletion.
 */
import { joinKey } from "./ctx";
import { same } from "./merge";
import { recordsTable } from "./tables";
import type { Core } from "./records";
import type { Fields, KeptChild, RecordRow } from "./types";

const TASK_KINDS = [["TASK", undefined], ["TASK_NOTE", "notes"], ["TASK_LINK", "links"], ["TASK_ACTIVITY", "activity"]] as const;

async function childIds(core: Core, type: string, id: string): Promise<[string, string][]> {
  const ids = new Map<string, [string, string]>();
  const add = (childType: string, localId: string) => void ids.set(joinKey(childType, localId), [childType, localId]);
  const under = async (childType: string, prefix: string) => {
    for (const record of await recordsTable(core.db).where("localKey").startsWith(joinKey(childType, prefix)).toArray()) add(childType, record.localId);
  };
  if (type === "TASK" || type === "PROJECT_TASK") {
    const row = (await core.db.table("tasks").get(id)) as ({ checklist?: { id: string }[] } & Record<string, unknown>) | undefined;
    if (type === "TASK") {
      for (const item of row?.checklist ?? []) add("CHECKLIST", `${id}/${item.id}`);
      await under("CHECKLIST", `${id}/`);
    } else add("PROJECT_CHECKLIST", id);
    for (const [kind, list] of TASK_KINDS) {
      if (!list) add("CLIENT_RECORD", `${kind}/${id}`);
      else {
        for (const item of (row?.[list] as { id: string }[] | undefined) ?? []) add("CLIENT_RECORD", `${kind}/${id}/${item.id}`);
        await under("CLIENT_RECORD", `${kind}/${id}/`);
      }
    }
  } else if (type === "CALENDAR_EVENT" && !id.includes("/")) {
    const row = (await core.db.table("planBlocks").get(id)) as { calendar?: { exceptions?: Record<string, unknown> } } | undefined;
    for (const key of Object.keys(row?.calendar?.exceptions ?? {})) add("CALENDAR_EVENT", `${id}/${key}`);
    await under("CALENDAR_EVENT", `${id}/`);
  }
  return [...ids.values()];
}

/** `changed`: differs from what both sides last agreed on (made or edited on one side only). */
export async function childrenOf(core: Core, type: string, localId: string): Promise<(KeptChild & { changed: boolean })[]> {
  const out: (KeptChild & { changed: boolean })[] = [];
  for (const [childType, id] of await childIds(core, type, localId)) {
    const adapter = core.byType.get(childType);
    if (!adapter) continue;
    const record = await recordsTable(core.db).where("localKey").equals(joinKey(childType, id)).first();
    const local = (await adapter.read(core.ctx, id))?.fields ?? null;
    const shadow = record?.shadow;
    let fields: Fields | null = local;
    // Edited here wins; otherwise a newer state from the other device that could not be written any more.
    if (shadow && !shadow.deleted && (local === null || same(local, record.base))) fields = await adapter.toFields(core.ctx, shadow.data);
    fields ??= record?.deleted ? null : (record?.base ?? null);
    if (fields) out.push({ type: childType, localId: id, fields, changed: !record?.base || !same(fields, record.base) });
  }
  return out;
}

/** The parent task of a record that lives inside a task, "" for any other record. */
export function parentTaskOf(record: Pick<RecordRow, "type" | "localId">): string {
  if (record.type === "CHECKLIST") return record.localId.slice(0, record.localId.indexOf("/"));
  if (record.type !== "CLIENT_RECORD") return "";
  const [kind, target = ""] = record.localId.split("/");
  return kind === "TASK_NOTE" || kind === "TASK_LINK" ? target : "";
}
