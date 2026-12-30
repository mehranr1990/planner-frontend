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

/** `fallback`: what the parent's own rows say about a child that can no longer be read by itself. */
type Child = [type: string, localId: string, fallback?: Fields];
type Add = (type: string, localId: string, fallback?: Fields) => void;

async function childIds(core: Core, type: string, id: string): Promise<Child[]> {
  const ids = new Map<string, Child>();
  const add: Add = (childType, localId, fallback) => {
    const key = joinKey(childType, localId);
    ids.set(key, [childType, localId, fallback ?? ids.get(key)?.[2]]);
  };
  const under = async (childType: string, prefix: string) => {
    for (const record of await recordsTable(core.db).where("localKey").startsWith(joinKey(childType, prefix)).toArray()) add(childType, record.localId);
  };
  if (type === "TASK" || type === "PROJECT_TASK") {
    const row = (await core.db.table("tasks").get(id)) as ({ checklist?: { id: string }[] } & Record<string, unknown>) | undefined;
    if (type === "TASK") {
      for (const item of row?.checklist ?? []) add("CHECKLIST", `${id}/${item.id}`);
      await under("CHECKLIST", `${id}/`);
    } else await projectTaskChildIds(core, id, add);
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

/** Subtasks and comments are recovered with a Project task; field values and work time are only named as lost. */
async function projectTaskChildIds(core: Core, id: string, add: Add): Promise<void> {
  add("PROJECT_CHECKLIST", id);
  add("PROJECT_FIELD_VALUE", id);
  const detail = (await core.db.table("projectTaskDetails").get(id)) as { subtasks?: { id: string; title: string; done: boolean }[] } | undefined;
  const serverId = await core.ctx.serverId("PROJECT_TASK", id);
  // A subtask deleted along with its parent has no record content left: the parent's detail row still names it.
  (detail?.subtasks ?? []).forEach((item, position) =>
    add("PROJECT_TASK", item.id, {
      title: item.title.trim(), description: null, priority: "NONE", status: item.done ? "DONE" : "OPEN", estimatedMinutes: null,
      phaseId: null, milestoneId: null, position, due: null, start: null, date: null, time: null, parentId: serverId,
    }),
  );
  for (const record of await recordsTable(core.db).where("type").equals("PROJECT_TASK").filter((r) => r.base?.parentId === serverId).toArray()) add("PROJECT_TASK", record.localId);
  for (const [type, table] of [["PROJECT_COMMENT", "projectTaskComments"], ["PROJECT_WORK_LOG", "projectTaskWorkLogs"]] as const)
    for (const row of await core.db.table(table).filter((r: { taskId: string }) => r.taskId === id).toArray()) add(type, (row as { id: string }).id);
}

/** `changed`: differs from what both sides last agreed on (made or edited on one side only). */
export async function childrenOf(core: Core, type: string, localId: string): Promise<(KeptChild & { changed: boolean })[]> {
  const out: (KeptChild & { changed: boolean })[] = [];
  for (const [childType, id, fallback] of await childIds(core, type, localId)) {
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
    else if (fallback) out.push({ type: childType, localId: id, fields: fallback, changed: false });
  }
  return out;
}

/** The parent task of a record that lives inside a task, "" for any other record. */
export function parentTaskOf(record: Pick<RecordRow, "type" | "localId">): string {
  if (record.type === "CHECKLIST") return record.localId.slice(0, record.localId.indexOf("/"));
  if (record.type === "PROJECT_CHECKLIST") return record.localId;
  if (record.type !== "CLIENT_RECORD") return "";
  const [kind, target = ""] = record.localId.split("/");
  return kind === "TASK_NOTE" || kind === "TASK_LINK" ? target : "";
}
