/*
 * The one place that decides what happens to a record: apply a server state, build the next command, or set a
 * difference aside for the person. Every function runs inside the engine's transaction (all sync + adapter tables).
 * "Pending local edit" is decided by CONTENT (local fields differ from the last agreed server fields), never by
 * bookkeeping flags, so an edit can not be missed or overwritten.
 */
import type { LocalDb } from "../db";
import { joinKey } from "./ctx";
import { canonical, merge3, same } from "./merge";
import { childrenOf, parentTaskOf } from "./preserve";
import { idsTable, opsTable, recordsTable, recoveryTable } from "./tables";
import type { AdapterCtx, AnyAdapter, Fields, OpRow, RecordRow, RecoveryRow, ServerItem, SyncRegistry } from "./types";

export interface Core {
  db: LocalDb;
  ctx: AdapterCtx;
  registry: SyncRegistry;
  byType: Map<string, AnyAdapter>;
}

export const getRecord = (core: Core, key: string) => recordsTable(core.db).get(key);
export const recordByLocal = (core: Core, type: string, localId: string) =>
  recordsTable(core.db).where("localKey").equals(joinKey(type, localId)).first();
const opFor = (core: Core, recordKey: string) => opsTable(core.db).where("recordKey").equals(recordKey).first();

export function blankRecord(type: string, id: string, localId: string, scope = ""): RecordRow {
  return { key: joinKey(type, id), localKey: joinKey(type, localId), type, id, localId, scope, rev: 0, base: null, baseData: null, deleted: false, gen: 0, planned: 0 };
}

/** The record of a local row, created (not yet on the server) when unknown. */
export async function ensureRecord(core: Core, type: string, localId: string): Promise<RecordRow> {
  const found = await recordByLocal(core, type, localId);
  if (found) return found;
  const id = await core.ctx.serverId(type, localId);
  const record = (await getRecord(core, joinKey(type, id))) ?? blankRecord(type, id, localId);
  await recordsTable(core.db).put(record);
  return record;
}

/** Moves a record to another server id (natural-key adoption, server-chosen ids) and remembers the mapping. */
export async function adoptServerId(core: Core, record: RecordRow, id: string): Promise<RecordRow> {
  if (record.id === id) return record;
  const table = recordsTable(core.db);
  const target = await table.get(joinKey(record.type, id));
  if (target && target.localKey !== record.localKey) {
    // The server's record already has a local row of its own.
    const adapter = core.byType.get(record.type);
    if (!adapter?.merge) {
      record.blocked = "refused";
      await table.put(record);
      const fields = (await adapter?.read(core.ctx, record.localId))?.fields ?? null;
      const opId = crypto.randomUUID();
      await opsTable(core.db).put({ opId, recordKey: record.key, type: record.type, scope: record.scope, createdSeq: 0, bytes: "", signature: "", snapshot: fields, state: "rejected", attempts: 0, error: "DUPLICATE_ON_SERVER" });
      await setAside(core, record, "refused", fields, target.base, "DUPLICATE_ON_SERVER");
      return record;
    }
    await adapter.merge(core.ctx, record.localId, target.localId);
    await table.delete(record.key);
    await idsTable(core.db).delete(record.localKey);
    for (const op of await opsTable(core.db).where("recordKey").equals(record.key).toArray()) await opsTable(core.db).delete(op.opId);
    return target;
  }
  await table.delete(record.key);
  await idsTable(core.db).put({ key: record.localKey, server: joinKey(record.type, id) });
  const moved: RecordRow = { ...record, id, key: joinKey(record.type, id) };
  await table.put(moved);
  const op = await opFor(core, record.key);
  if (op) await opsTable(core.db).put({ ...op, recordKey: moved.key });
  return moved;
}

export function commit(record: RecordRow, state: { rev: number; fields: Fields | null; data: unknown; deleted: boolean }): void {
  record.rev = state.rev;
  record.base = state.fields;
  record.baseData = state.data;
  record.deleted = state.deleted;
  delete record.shadow;
  delete record.differs;
  delete record.unwritten;
}

async function setAside(core: Core, record: RecordRow, kind: RecoveryRow["kind"], local: unknown, remote: unknown, code?: string): Promise<void> {
  // One open question per record and kind: a repeated pull refreshes it instead of piling up.
  let id = `${record.key}|${kind}`;
  // A saved copy is the only place those words are: one with other content is added beside it, never over it.
  const copy = kind === "deleted-elsewhere" || kind === "delete-kept-remote" || kind === "access-revoked";
  let kept: Pick<RecoveryRow, "data" | "children" | "recoveredAs"> = {};
  if (copy) {
    const found = await recoveryTable(core.db).get(id);
    const children = kind === "access-revoked" ? [] : (await childrenOf(core, record.type, record.localId)).map((child) => ({ type: child.type, localId: child.localId, fields: child.fields }));
    // Something inside changed after the copy was recovered: that is a new copy, not the one already used.
    // One open copy of a deletion made here: the content that changed wins over the state both sides had agreed on
    // (which is all that is known when only something inside the item changed).
    const open = kind === "delete-kept-remote" && !!found && !found.recoveredAs;
    if (open && record.base && same(remote, record.base)) remote = found.remote;
    const newer = open && (record.base === null || same(found.remote, record.base));
    if (found && !newer && !(same(found.local, local) && same(found.remote, remote) && (!found.recoveredAs || same(found.children ?? [], children)))) id = `${id}|${core.ctx.now()}`;
    else if (found && !newer) kept = { ...(found.data ? { data: found.data } : {}), ...(found.children ? { children: found.children } : {}), ...(found.recoveredAs ? { recoveredAs: found.recoveredAs } : {}) };
    const data = record.shadow?.data ?? record.baseData ?? (newer ? found?.data : undefined);
    if (data) kept.data = data;
    // Once our delete has been answered, what went with the item can no longer be read here: keep what was saved.
    const gone = newer && record.base === null ? (found?.children ?? []).filter((old) => !children.some((c) => c.type === old.type && c.localId === old.localId)) : [];
    if (children.length || gone.length) kept.children = [...children, ...gone];
  }
  await recoveryTable(core.db).put({ id, recordKey: record.key, kind, type: record.type, localId: record.localId, at: core.ctx.now(), local, remote, base: record.base, ...(code ? { code } : {}), ...kept });
}
export { setAside };

async function remoteOf(core: Core, adapter: AnyAdapter, record: RecordRow) {
  const state = record.shadow ?? (record.rev ? { rev: record.rev, deleted: record.deleted, data: record.baseData } : null);
  if (!state) return null;
  const live = !state.deleted && state.data !== null && state.data !== undefined && !adapter.gone?.(state.data);
  return { ...state, deleted: !live, fields: live ? await adapter.toFields(core.ctx, state.data) : null };
}

/** Applies a waiting server state when the local row has no pending edit. Never builds a command. */
export async function settle(core: Core, record: RecordRow): Promise<void> {
  const adapter = core.byType.get(record.type);
  // An open question shows the cloud's version as it is now: the person never overwrites one they have not seen.
  if (adapter && record.blocked === "conflict" && record.shadow) {
    const entry = await recoveryTable(core.db).get(`${record.key}|conflict`);
    if (entry) await recoveryTable(core.db).put({ ...entry, remote: (await remoteOf(core, adapter, record))!.fields });
  }
  if (!adapter || !record.shadow || record.blocked || (await opFor(core, record.key))) return;
  const local = await adapter.read(core.ctx, record.localId);
  if (local?.waiting) return;
  const remote = (await remoteOf(core, adapter, record))!;
  const fields = local?.fields ?? null;
  const write = async () => {
    const done = await adapter.write(core.ctx, { localId: record.localId, fields: remote.fields!, data: remote.data, scopeId: record.scope });
    // It can not be written because its task was deleted here: the change is still offered with that task.
    if (done === false && !same(record.base, remote.fields)) await keepOrphanEdit(core, record, remote.fields!);
    return done !== false;
  };
  if (record.base === null) {
    if (local === null) {
      if (!remote.deleted && !(await write())) return;
    } else if (fields && remote.fields && (await adapter.pristine?.(core.ctx, record.localId))) {
      if (!(await write())) return;
    } else if (!(fields && remote.fields && same(fields, remote.fields))) return; // two sides, no common base: the push phase decides
    else if (!(await write())) return; // equal fields, but the state also carries data the row lacks (e.g. a repeat)
  } else if (fields && same(fields, record.base)) {
    if (remote.deleted) {
      // Unchanged itself, but something inside it was added or edited here: that goes with it, so it is kept.
      if (!record.shadow.removed && (await childrenOf(core, record.type, record.localId)).some((child) => child.changed)) await setAside(core, record, "deleted-elsewhere", fields, null);
      await adapter.remove(core.ctx, record.localId, record.shadow.removed);
    } else if (!(await write())) return;
  } else if (!(fields === null && remote.deleted)) return;
  if (!remote.deleted && !same(record.base, remote.fields)) await keepOrphanEdit(core, record, remote.fields!);
  commit(record, { rev: remote.rev, fields: remote.fields, data: remote.data, deleted: remote.deleted });
  delete record.lastCommand;
  record.planned = 0;
  await recordsTable(core.db).put(record);
}

/** Something inside a task deleted here was changed elsewhere: the task's content is set aside with it. */
async function keepOrphanEdit(core: Core, record: RecordRow, fields: Fields): Promise<void> {
  const taskId = parentTaskOf(record);
  if (!taskId) return;
  for (const [type, rows, gone] of [["TASK", "tasks", "tombstones"], ["PROJECT_TASK", "projectTasks", "projectTaskTombstones"]] as const) {
    const task = await recordByLocal(core, type, taskId);
    const adapter = core.byType.get(type);
    if (!task || !adapter || (await core.db.table(rows).get(taskId)) || !(await core.db.table(gone).get(taskId))) continue;
    const newest = task.shadow && !task.shadow.deleted ? await adapter.toFields(core.ctx, task.shadow.data) : task.base;
    const content = newest ?? (await recoveryTable(core.db).get(`${task.key}|delete-kept-remote`))?.remote;
    // The deletion was already sent and no copy exists: the change is at least kept on its own.
    if (content) await setAside(core, task, "delete-kept-remote", null, content);
    else await setAside(core, record, "delete-kept-remote", null, fields);
    return;
  }
}

/** Stores a server item (pull page or `affected`) and applies it if that is safe. */
export async function ingest(core: Core, item: ServerItem, scopeId: string, gen: number, own = false, resetting = false, first = false): Promise<void> {
  const adapter = core.byType.get(item.entity);
  const key = joinKey(item.entity, item.id);
  let record = await getRecord(core, key);
  if (!record) {
    const localId = (await adapter?.localIdOf?.(core.ctx, item.id, item.data)) ?? (await core.ctx.localId(item.entity, item.id));
    const known = await recordByLocal(core, item.entity, localId);
    record = known ? await adoptServerId(core, known, item.id) : blankRecord(item.entity, item.id, localId);
    if (localId !== item.id) await idsTable(core.db).put({ key: joinKey(item.entity, localId), server: key });
  }
  record.scope = scopeId;
  record.gen = gen;
  const deleted = item.deleted || item.removed === true;
  // What our own command just deleted (`first`: not a replayed answer) is gone now, whatever revision comes with it:
  // the server answers 1 for a row it no longer has. Kept at the known revision, so an older copy does not return.
  const revision = first && deleted ? Math.max(item.revision, record.rev) : item.revision;
  // A replayed or late item must not replace a newer one. During a reset the server may legitimately be older.
  const older = !resetting && revision < Math.max(record.rev, record.shadow?.rev ?? 0);
  const echo = !record.shadow && record.rev === revision && record.deleted === deleted && same(record.baseData, item.data);
  if (!older && !echo) {
    record.shadow = { rev: revision, deleted, data: item.data, ...(item.removed ? { removed: true } : {}) };
    // The effect of our own command on a record the server created for us: local holds the newer intent.
    if (own && record.base === null && adapter && !deleted) {
      const fields = await adapter.toFields(core.ctx, item.data);
      if ((await adapter.read(core.ctx, record.localId))?.fields) commit(record, { rev: item.revision, fields, data: item.data, deleted });
    }
  }
  await recordsTable(core.db).put(record);
  await settle(core, record);
}

const KEPT_WITH_PARENT = new Set(["TASK", "TASK_OCCURRENCE", "CHECKLIST"]);
const KEPT_PARENTS = new Set(["TASK", "TASK_OCCURRENCE", "RECURRENCE"]);

/** Builds (and persists the bytes of) the next command of a record, if local and server differ. */
export async function evaluate(core: Core, record: RecordRow, createdSeq: number, deferred?: { key: string; seq: number }[]): Promise<OpRow | null> {
  const adapter = core.byType.get(record.type);
  if (!adapter || record.blocked === "conflict") return null;
  if (record.keptLocal) {
    record.planned = 0;
    await recordsTable(core.db).put(record);
    return null;
  }
  let local = await adapter.read(core.ctx, record.localId);
  if (local?.waiting || record.waiting) {
    record.waiting = local?.waiting;
    record.planned = 0;
    await recordsTable(core.db).put(record);
    if (local?.waiting) return null;
    delete record.waiting;
  }
  let localFields = local?.fields ?? null;
  // What hangs on an item the person keeps here (a kept repeat's occurrences and their tasks) can never be sent
  // either: it is kept with it and named, instead of pending for ever.
  if (!record.rev && KEPT_WITH_PARENT.has(record.type) && localFields) {
    for (const ref of local?.requires ?? []) {
      if (!KEPT_PARENTS.has(ref.type)) continue;
      const parent = await recordByLocal(core, ref.type, ref.localId);
      if (!parent?.keptLocal || parent.rev) continue;
      Object.assign(record, { keptLocal: true, keptWith: parent.key, planned: 0 });
      await recordsTable(core.db).put(record);
      return null;
    }
  }
  const existing = await opFor(core, record.key);
  if (existing) {
    if (existing.state !== "rejected" || same(existing.snapshot, localFields)) return null;
    await opsTable(core.db).delete(existing.opId); // the person changed it: a new attempt with a new id
    await recoveryTable(core.db).delete(`${record.key}|refused`);
    delete record.blocked;
  } else if (record.blocked) return null;

  const hadShadow = !!record.shadow;
  await settle(core, record);
  // Applying the waiting state changes what this device holds: the read above is stale then.
  if (hadShadow && !record.shadow) {
    local = await adapter.read(core.ctx, record.localId);
    localFields = local?.fields ?? null;
  }
  const remote = await remoteOf(core, adapter, record);
  const table = recordsTable(core.db);
  const done = async () => {
    record.planned = 0;
    if (remote && record.shadow) commit(record, { rev: remote.rev, fields: remote.fields, data: remote.data, deleted: remote.deleted });
    await table.put(record);
    return null;
  };
  const gone = local ? local.fields === null : record.base !== null;
  let desired = localFields;

  if (gone) {
    if (!remote || remote.deleted) return done();
    if (record.base === null) {
      if (!(await adapter.untouchedCopy?.(core.ctx, remote.data))) {
        // Deleted here before this record was ever synced, but the cloud has it: never decide silently.
        await setAside(core, record, "conflict", null, remote.fields);
        record.blocked = "conflict";
        await table.put(record);
        return null;
      }
      record.base = remote.fields; // nothing of anyone's to keep: the deletion is simply sent
    }
    if (!same(record.base, remote.fields)) await setAside(core, record, "delete-kept-remote", null, remote.fields);
    // The delete stands, on top of the newest server revision.
    commit(record, { rev: remote.rev, fields: remote.fields, data: remote.data, deleted: false });
  } else if (localFields === null) {
    // Not written here yet (a parent is missing): the server state is kept until it can be, never marked as applied.
    if (record.base === null && remote && !remote.deleted && record.shadow) {
      record.planned = 0;
      await table.put(record);
      return null;
    }
    return done();
  } else if (remote?.deleted && record.shadow) {
    // A deletion is never silently undone: the edited copy is preserved, the delete stands.
    if (!same(record.base, localFields)) await setAside(core, record, "deleted-elsewhere", localFields, null);
    await adapter.remove(core.ctx, record.localId);
    commit(record, { rev: remote.rev, fields: null, data: null, deleted: true });
    record.planned = 0;
    await table.put(record);
    return null;
  } else if (remote && !remote.deleted) {
    const merged = merge3(record.base ?? (adapter.untouched?.(remote.rev) ? remote.fields! : null), localFields, remote.fields!, [...adapter.important, ...adapter.text]);
    if (merged.conflicts.length) {
      await setAside(core, record, "conflict", localFields, remote.fields);
      record.blocked = "conflict";
      await table.put(record);
      return null;
    }
    desired = merged.fields;
    // The cloud moved on: repeating the last accepted command (tick again) is a new intent, not the loop guarded below.
    if (record.shadow && remote.rev > record.rev) delete record.lastCommand;
    // A newer state also carries data outside the fields (e.g. that a task now repeats). Some writes read the server's
    // own state from it, so with an edit still to be sent it is owed until the answer to that edit (engine.ts).
    const fresh = !!record.shadow || !!record.unwritten;
    const write = !same(desired, localFields) || (fresh && same(desired, remote.fields));
    const owed = !write && fresh;
    if (write) {
      // Only fields without a local edit take the server value.
      const written = await adapter.write(core.ctx, { localId: record.localId, fields: desired, data: remote.data, scopeId: record.scope });
      if (written === false) return null;
    }
    commit(record, { rev: remote.rev, fields: remote.fields, data: remote.data, deleted: false });
    if (owed) record.unwritten = true;
  }

  const command = await adapter.command(core.ctx, {
    localId: record.localId,
    id: record.id,
    desired,
    server: remote && !remote.deleted ? remote.fields : null,
    serverData: remote?.data ?? null,
    rev: record.rev,
    serverDeleted: !!remote?.deleted,
  });
  if (!command) {
    // Not on the server yet and nothing to send right now (e.g. waiting for another record): stay planned.
    if (!remote && localFields) {
      await table.put(record);
      return null;
    }
    await done();
    // The person's version (or deletion) is not what the cloud holds, and nothing will ever send it.
    if (remote && !remote.deleted && !(desired && same(desired, remote.fields))) {
      record.differs = true;
      await table.put(record);
    }
    return null;
  }
  if (command.afterChildren && deferred) {
    deferred.push({ key: record.key, seq: createdSeq });
    await table.put(record);
    return null;
  }
  for (const ref of local?.requires ?? []) {
    // While a task has an open question its revision here is behind the cloud's: a command naming it would be refused
    // as stale and set aside for good (a repeat would then stay on this device only). It waits for the answer.
    const asked = ref.type === "TASK" && record.type !== "TASK" && (await recordByLocal(core, ref.type, ref.localId))?.blocked === "conflict";
    if (asked || !(await core.ctx.rev(ref.type, ref.localId))) {
      await table.put(record);
      return null;
    }
  }
  const signature = canonical([command.operation, command.body, command.parentId ?? null, command.localDate ?? null, command.resourceId ?? null]);
  if (record.lastCommand === signature && remote && !remote.deleted) {
    // The server accepted this exact command and still differs: take its form instead of repeating for ever.
    await adapter.write(core.ctx, { localId: record.localId, fields: remote.fields!, data: remote.data, scopeId: record.scope });
    return done();
  }
  const opId = crypto.randomUUID();
  const resourceId = command.resourceId === undefined ? record.id : command.resourceId;
  const op: OpRow = {
    opId,
    recordKey: record.key,
    type: record.type,
    scope: "",
    createdSeq,
    bytes: JSON.stringify({
      clientMutationId: opId,
      operation: command.operation,
      baseRevision: command.baseRevision ?? record.rev,
      ...(resourceId ? { resourceId } : {}),
      ...(command.parentId ? { parentId: command.parentId } : {}),
      ...(command.localDate ? { localDate: command.localDate } : {}),
      ...(command.clientEntryId ? { clientEntryId: command.clientEntryId } : {}),
      body: command.body,
    }),
    signature,
    snapshot: localFields,
    state: "pending",
    attempts: 0,
  };
  // Account-level commands (PROJECT_CREATE ...) go to the personal feed; other project commands to the project's.
  if (adapter.space === "project" && !command.account) {
    const projectLocalId = local?.projectLocalId ?? (record.type === "PROJECT" ? record.localId : null);
    const project = projectLocalId ? await recordByLocal(core, "PROJECT", projectLocalId) : undefined;
    op.scope = project?.scope || record.scope;
    if (!op.scope) {
      await table.put(record);
      return null;
    }
    record.scope = op.scope;
  } else if (adapter.space === "project" && local?.projectLocalId) {
    // Sent to the personal feed, but it lives in its Project's: a restart of the personal feed must not sweep it.
    const project = await recordByLocal(core, "PROJECT", local.projectLocalId);
    if (project?.scope) record.scope = project.scope;
  }
  await table.put(record);
  await opsTable(core.db).add(op);
  return op;
}
