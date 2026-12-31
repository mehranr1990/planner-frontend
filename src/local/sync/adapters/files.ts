/*
 * FILE (Personal task attachments and voice recordings), FILE_LINK, PROJECT_FILE_FOLDER and PROJECT_FILE.
 * Sync carries metadata; bytes go through the upload / download routes in `prepare`.
 *
 * Rules that keep this honest:
 * - A local file takes no part in sync until the server has confirmed its bytes (READY with the same sha256).
 * - A `localFiles` row is only created together with its bytes; until then the record is listed as waiting.
 * - A blob the server has not confirmed is never deleted by sync.
 *
 * Versions of a file: each is a server file of its own. The first one is "the file" (its id names the group); a later
 * one has the local id `<fileId>:v<number>`. A Personal one is uploaded on its own and added to the group with
 * FILE_VERSION_ADD, a Project one is initiated inside its group (the REST version route), both oldest first.
 *
 * Files of a Project goal or document are shown in the Project's library; the server keeps what they belong to. A risk
 * or other register item has no files: the server stores none.
 *
 * A Personal file attached to an individual-Project task travels as a copy on the task (file-copies.ts).
 *
 * Folder nesting stays where it is. A voice capture's own metadata belongs to the capture adapter.
 */
import { sha256Hex } from "../../files/bytes";
import { readWavInfo } from "../../files/voice/wav";
import type { LocalFileBlobRow, LocalFileFolderRow, LocalFileRow, LocalTaskFileLinkRow, LocalVoiceCaptureRow } from "../../files/types";
import { classifyStorageError, type LocalDb } from "../../db";
import { joinKey } from "../ctx";
import { blankRecord } from "../records";
import type { RecordKind } from "./client-record";
import { allCopies, copyOf, dropCopy, saveCopy, type CopyEntry } from "./file-copies";
import { planRecord } from "../plan-record";
import { agreedOnly, known, ownStamp, say, spoken } from "./client-record-b";
import { idsTable, recordsTable, stateTable } from "../tables";
import { SyncHttpError, SyncNetworkError } from "../transport";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter, LocalRecord, RecordRow, ScopeRow } from "../types";
import type { FileBytes, ProjectTarget, ServerUpload } from "./file-bytes";

/** Upload / download attempts per type and cycle (the server allows 10 completions a minute). */
const TRANSFERS = 4;

const files = (db: LocalDb) => db.table<LocalFileRow, string>("localFiles");
const blobs = (db: LocalDb) => db.table<LocalFileBlobRow, string>("localFileBlobs");
const folders = (db: LocalDb) => db.table<LocalFileFolderRow, string>("localFileFolders");
const links = (db: LocalDb) => db.table<LocalTaskFileLinkRow, string>("localTaskFileLinks");
const voices = (db: LocalDb) => db.table<LocalVoiceCaptureRow, string>("localVoiceCaptures");

type ProjectRef = { id: string; deletedAt?: number; held?: unknown; status?: string; serverDeleted?: boolean };
const projectOf = async (db: LocalDb, id: string) => (await db.table("projects").get(id)) as ProjectRef | undefined;

/** One per local file, in `meta`: the upload in progress, or the bytes the server has confirmed. */
interface Journal {
  /** Idempotency key and exact body of the current initiate. */
  idem?: string;
  body?: Record<string, unknown>;
  /** An initiate of this key may have created the server file (it succeeded, or its answer never came). */
  maybe?: boolean;
  /** Last failed attempt: files that failed are tried after the others. */
  failedAt?: number;
  /** Server file id of this upload. */
  serverId?: string;
  /** The bytes may already have been sent: ask before sending them again. */
  sent?: boolean;
  /** sha256 the server holds as READY. */
  confirmed?: string;
  error?: string;
  /** The server refused exactly this content and name; not tried again until one of them changes. */
  refused?: string;
  /** On the file: the local number of the version that is the server file itself (default: the oldest). */
  root?: number;
  /** On the file: its versions' server numbers as last seen. */
  numbers?: string;
  /**
   * On a Project file: the server revision seen before a version was added to it. The addition moved that revision on;
   * until the pull brings it, a rename or move would be refused as stale.
   */
  bumped?: number;
}

const journalKey = (localId: string) => `syncFile:${localId}`;
const readJournal = async (db: LocalDb, localId: string): Promise<Journal> => ((await db.table("meta").get(journalKey(localId))) as { value: Journal } | undefined)?.value ?? {};
const writeJournal = async (db: LocalDb, localId: string, value: Journal) => void (await db.table("meta").put({ key: journalKey(localId), value }));

type FileData = {
  id: string;
  filename: string;
  mimeType: string;
  sha256: string | null;
  actualSize: number | null;
  status: "INITIATED" | "READY" | "REJECTED";
  scan: "CLEAN" | "PENDING" | "NONE";
  versionOf: string | null;
  createdAt: string;
};
type FileType = "FILE" | "PROJECT_FILE";
type ProjectFileData = FileData & { projectId: string; target: ProjectTarget; folderId: string | null };

/** Where a goal's or a document's file is kept here, and its record type. */
const RECORD_TARGET = { GOAL: { type: "PROJECT_GOAL", table: "projectGoals" }, DOCUMENT: { type: "PROJECT_DOCUMENT", table: "projectDocuments" } } as const;

const recordOf = (db: LocalDb, type: string, localId: string) => recordsTable(db).where("localKey").equals(joinKey(type, localId)).first();
/** The server's current data of a record, applied or not. */
const dataOf = (record: RecordRow) => (record.shadow ? record.shadow.data : record.baseData);
const liveUnapplied = (record: RecordRow | undefined) => !!record?.shadow && !record.shadow.deleted && record.base === null;

const CHILD = /^(.*):v(\d+)$/;

/** The versions of a file, oldest first, each with the local id its server file is known by. */
async function members(db: LocalDb, row: LocalFileRow) {
  const root = (await readJournal(db, row.id)).root ?? Math.min(...row.versions.map((v) => v.version));
  return [...row.versions]
    .sort((a, b) => a.version - b.version)
    .map((v) => ({ version: v, isRoot: v.version === root, id: v.version === root ? row.id : `${row.id}:v${v.version}` }));
}

/** A version as the single-version file its upload is. */
const asFile = (row: LocalFileRow, m: { id: string; version: LocalFileRow["versions"][number] }): LocalFileRow => ({
  ...row,
  id: m.id,
  name: m.version.name,
  mime: m.version.mime,
  sizeBytes: m.version.sizeBytes,
  sha256: m.version.sha256,
  versions: [m.version],
});

/** Every version's bytes are on the server: only then may this device's copy ever be dropped. */
async function allConfirmed(db: LocalDb, type: string, row: LocalFileRow): Promise<boolean> {
  if (row.versions.length === 1) return confirmed(db, type, row);
  for (const m of await members(db, row)) if (!(await confirmed(db, type, asFile(row, m)))) return false;
  return true;
}

/**
 * A version that is uploaded but not (known to be) in the file's group: the server's delete of the file does not cover
 * it, so this device's copy may be the only reachable one.
 */
async function looseVersion(db: LocalDb, type: string, row: LocalFileRow): Promise<boolean> {
  const root = await recordOf(db, type, row.id);
  for (const m of await members(db, row)) {
    if (m.isRoot) continue;
    const record = await recordOf(db, type, m.id);
    if (record?.deleted || record?.shadow?.deleted) continue;
    if (!record || !root || (dataOf(record) as FileData | null)?.versionOf !== root.id) return true;
  }
  return false;
}

/** True only when the server holds exactly these bytes (of a file with one version, or of one version). */
async function confirmed(db: LocalDb, type: string, row: LocalFileRow): Promise<boolean> {
  if ((await readJournal(db, row.id)).confirmed === row.sha256) return true;
  const record = await recordOf(db, type, row.id);
  // The applied copy counts too: while a server deletion is being applied, `shadow` no longer carries the data.
  return [record?.baseData, record?.shadow?.data].some((data) => (data as FileData | null | undefined)?.status === "READY" && (data as FileData).sha256 === row.sha256);
}

/** Why a local file is not (yet) something sync may speak about, or null. */
async function notSendable(db: LocalDb, type: string, row: LocalFileRow): Promise<string | null> {
  if (row.removed) return "delete-in-undo-window";
  if (await allConfirmed(db, type, row)) return null;
  let error: string | undefined;
  for (const m of await members(db, row)) error ??= (await readJournal(db, m.id)).error;
  return error ? `upload-blocked:${error}` : "upload-pending";
}

/** "personal" / "project" (with its id and target task) / null = the owning task is unknown: the file is left alone. */
async function placeOf(db: LocalDb, row: Pick<LocalFileRow, "ownerType" | "ownerId">): Promise<{ space: "personal" } | { space: "project"; projectId: string; taskId: string | null } | null> {
  if (row.ownerType === "voice") return { space: "personal" };
  if (row.ownerType === "project") return { space: "project", projectId: row.ownerId, taskId: null };
  const task = ((await db.table("projectTasks").get(row.ownerId)) ?? (await db.table("projectTaskTombstones").get(row.ownerId))) as { projectId: string } | undefined;
  if (task) return { space: "project", projectId: task.projectId, taskId: row.ownerId };
  // Only a task known to be Personal. A project task purged on revoked access leaves files that must not move here.
  const personal = (await db.table("tasks").get(row.ownerId)) ?? ((await deletedHere(db, row.ownerId, "task")) || null);
  return personal ? { space: "personal" } : null;
}

const deletedHere = async (db: LocalDb, localId: string, entityType: string) => (await db.tombstones.get(localId))?.entityType === entityType;

/** A synced, live record of `type` still points at this id: the container / file cannot be deleted yet. */
const stillReferenced = async (db: LocalDb, type: string, field: string, id: string) =>
  (await recordsTable(db).where("type").equals(type).filter((r) => !r.deleted && !r.shadow?.deleted && (r.base?.[field] === id || (dataOf(r) as Record<string, unknown> | null)?.[field] === id)).count()) > 0;

async function removeBytes(db: LocalDb, type: string, localId: string): Promise<void> {
  const row = await files(db).get(localId);
  // Never delete bytes the server has not confirmed: that copy may be the only one.
  if (!row || !(await allConfirmed(db, type, row)) || (row.versions.length > 1 && (await looseVersion(db, type, row)))) return;
  for (const m of await members(db, row)) await db.table("meta").delete(journalKey(m.id));
  await blobs(db).where("fileId").equals(localId).delete();
  await links(db).where("fileId").equals(localId).delete();
  await voices(db).where("fileId").equals(localId).delete();
  await files(db).delete(localId);
  await db.table("meta").delete(journalKey(localId));
}

/** Access to the Project ended: drops a file the server has confirmed. false = the only copy, kept. */
export async function dropUploadedFile(db: LocalDb, localId: string): Promise<boolean> {
  for (const type of ["PROJECT_FILE", "FILE"]) await removeBytes(db, type, localId);
  return !(await files(db).get(localId));
}

/** Waiting marks of records that are no longer waiting (bytes arrived or left) are lifted so they are planned again. */
async function lift(ctx: AdapterCtx, adapter: AnyAdapter): Promise<void> {
  for (const record of await recordsTable(ctx.db).where("type").equals(adapter.type).filter((r) => !!r.waiting).toArray()) {
    const local = await adapter.read(ctx, record.localId);
    if (local?.waiting) continue;
    await recordsTable(ctx.db).where("key").equals(record.key).modify((r) => {
      delete r.waiting;
      r.planned = 1;
    });
  }
}

/** A link of an individual-Project task to one of the person's own (library) files: sent as a copy. */
async function libraryLink(db: LocalDb, taskId: string, fileId: string): Promise<boolean> {
  if (!(await db.table("projectTasks").get(taskId))) return false;
  const row = await files(db).get(fileId);
  return !!row && row.ownerId !== taskId && (await placeOf(db, row))?.space === "personal";
}

/** The newest version of a file: the one an attach copies. */
const currentMember = async (db: LocalDb, row: LocalFileRow) => (await members(db, row)).reduce((a, b) => (b.version.version > a.version.version ? b : a));

async function liveCopy(db: LocalDb, copyId: string): Promise<CopyEntry | null> {
  const entry = await copyOf(db, copyId);
  return entry && !entry.gone ? entry : null;
}

/** New library links get the id of their copy; a copy whose library file is gone is shown as an ordinary file. */
async function planCopies(ctx: AdapterCtx): Promise<void> {
  const { db } = ctx;
  const taken = new Set<string>();
  for (const [copyId, entry] of await allCopies(db)) {
    if (entry.gone) continue;
    const link = `${entry.taskId}:${entry.fileId}`;
    const record = await recordOf(db, "PROJECT_FILE", copyId);
    const root = await recordOf(db, "FILE", entry.fileId);
    const op = record ? await db.table("syncOps").where("recordKey").equals(record.key).first() : undefined;
    // A copy that was taken off, or one the server can no longer finish: a new attach needs a new id.
    if ((record?.deleted && (await links(db).get(link))) || (op as { error?: string } | undefined)?.error === "FILE_ATTACH_FAILED") {
      if (op) await db.table("syncOps").delete((op as { opId: string }).opId);
      if (record) await recordsTable(db).delete(record.key);
      await dropCopy(db, copyId);
      continue;
    }
    taken.add(link);
    if (!(await files(db).get(entry.fileId)) && (root?.deleted || root?.shadow?.deleted || (await deletedHere(db, entry.fileId, "file")))) {
      await saveCopy(db, copyId, { ...entry, gone: true });
      // Read it again as a file of the task, so its bytes are brought down.
      if (record?.rev && !record.deleted) await recordsTable(db).put({ ...record, base: null, baseData: null, shadow: record.shadow ?? { rev: record.rev, deleted: false, data: record.baseData } });
    }
  }
  for (const link of await links(db).toArray())
    if (!taken.has(link.id) && (await libraryLink(db, link.taskId, link.fileId))) {
      const copyId = crypto.randomUUID();
      await saveCopy(db, copyId, { taskId: link.taskId, fileId: link.fileId });
      // Nothing else brings a new copy up: its record is planned here.
      await recordsTable(db).put({ ...blankRecord("PROJECT_FILE", copyId, copyId), planned: 1 });
    }
}

/** True when a TASK_FILE record says this project file is the copy of a library file that is still there. */
async function namedCopy(db: LocalDb, copyId: string): Promise<boolean> {
  if (await copyOf(db, copyId)) return !!(await liveCopy(db, copyId));
  const records = await recordsTable(db).where("localKey").startsWith(joinKey("CLIENT_RECORD", "TASK_FILE/")).filter((r) => r.localId.endsWith(`/${copyId}`) && !r.deleted && !r.shadow?.deleted).toArray();
  return records.some((r) => !!(dataOf(r) as { value?: { projectId?: string | null } } | null)?.value?.projectId);
}

/** A failure of one file must not stop sync; a signed-out or outdated client must. Returns false to stop transferring. */
function transferFailure(error: unknown): { code: string; stop: boolean } {
  if (error instanceof SyncNetworkError) return { code: "offline", stop: true };
  if (!(error instanceof SyncHttpError) || error.status === 401 || error.status === 426) throw error;
  return { code: error.code ?? `HTTP_${error.status}`, stop: error.status === 429 || error.status >= 500 || error.code === "UNSCANNED_FILES_BLOCKED" };
}

/** The server asked to wait: the cycle says so and the next one is not started before then. */
function noteThrottle(ctx: AdapterCtx, error: unknown): void {
  if (error instanceof SyncHttpError && error.status === 429) ctx.throttled = error.retryAfter ?? 60;
}

/**
 * Maps the local file to the server file of its upload. When an earlier answer was lost, a pull may already have
 * recorded that server file as somebody else's: the record is taken over, so it is never downloaded as a second file.
 */
async function claim(db: LocalDb, type: string, localId: string, serverId: string): Promise<void> {
  await db.transaction("rw", [db.table("syncIds"), db.table("syncRecords")], async () => {
    await idsTable(db).put({ key: joinKey(type, localId), server: joinKey(type, serverId) });
    const stray = await recordsTable(db).get(joinKey(type, serverId));
    if (!stray || stray.localId === localId) return;
    await recordsTable(db).where("localKey").equals(joinKey(type, localId)).delete();
    const taken: RecordRow = { ...stray, localId, localKey: joinKey(type, localId), planned: 1 };
    delete taken.waiting;
    await recordsTable(db).put(taken);
  });
}

/**
 * initiate (idempotent) -> complete. A lost response never creates a second file: the key and body are stored before
 * the first request and dropped only when that upload surely does not exist or is dead, and after bytes may have gone
 * out the server is asked before they are sent again. `requested` false = nothing was sent for this file.
 */
async function upload(
  ctx: AdapterCtx,
  type: string,
  row: LocalFileRow,
  assertAccount: (fresh?: boolean) => Promise<void>,
  body: () => Promise<Record<string, unknown>>,
  initiate: (body: Record<string, unknown>, key: string) => Promise<ServerUpload>,
  complete: (id: string, bytes: Blob | null) => Promise<ServerUpload>,
): Promise<{ requested: boolean; stop: boolean }> {
  const { db } = ctx;
  const stored = await blobs(db).get(row.versions[0]!.blobId);
  let journal = await readJournal(db, row.id);
  const skip = { requested: false, stop: false };
  if (ctx.failed?.has(row.id)) return skip;
  if (!stored || (await sha256Hex(stored.bytes)) !== row.sha256) {
    await writeJournal(db, row.id, { ...journal, error: stored ? "damaged-bytes" : "missing-bytes" });
    return skip;
  }
  const signature = `${row.sha256}|${row.name}`;
  if (journal.refused === signature) return skip;
  delete journal.error;
  /** The upload under this key can never finish: the next attempt is a new server file. */
  const startAfresh = async (error: string) => {
    // Project file ids are chosen here, and the dead one is taken.
    if (type === "PROJECT_FILE") {
      const next = crypto.randomUUID();
      await idsTable(db).put({ key: joinKey(type, row.id), server: joinKey(type, next) });
    }
    await writeJournal(db, row.id, { error, failedAt: ctx.now() });
  };
  let initiated = false;
  try {
    await assertAccount();
    // Stored before the first request, so a lost answer is retried with exactly this key and body.
    if (!journal.idem) journal = { ...journal, idem: crypto.randomUUID(), body: await body() };
    await writeJournal(db, row.id, journal);
    // A new personal file belongs to whoever owns the cookie: nothing on the server would refuse another account.
    if (type === "FILE") await assertAccount(true);
    const started = await initiate(journal.body!, journal.idem!);
    initiated = true;
    journal.maybe = true;
    journal.serverId = started.id;
    await claim(db, type, row.id, started.id);
    await writeJournal(db, row.id, journal);
    const expired = !!started.uploadExpiresAt && Date.parse(started.uploadExpiresAt) <= ctx.now();
    if (started.status === "REJECTED" || started.status === "DELETED" || (started.status !== "READY" && expired)) {
      await startAfresh("upload-expired-or-rejected");
      return { requested: true, stop: false };
    }
    let state = started;
    if (state.status !== "READY" && journal.sent) {
      await assertAccount();
      state = await complete(started.id, null).catch((error: unknown) => {
        if (error instanceof SyncHttpError && error.status === 409) return started;
        throw error;
      });
    }
    if (state.status !== "READY") {
      journal.sent = true;
      await writeJournal(db, row.id, journal);
      await assertAccount();
      state = await complete(started.id, new Blob([stored.bytes], { type: row.mime }));
    }
    if (state.status === "READY") {
      await writeJournal(db, row.id, { ...journal, confirmed: row.sha256 });
      ctx.moved = (ctx.moved ?? 0) + 1;
    }
    return { requested: true, stop: false };
  } catch (error) {
    const failure = transferFailure(error);
    noteThrottle(ctx, error);
    ctx.failed?.add(row.id);
    const status = error instanceof SyncHttpError ? error.status : 0;
    const failed = { error: failure.code, failedAt: ctx.now() };
    if (status === 400 || status === 413) await writeJournal(db, row.id, { ...failed, refused: signature });
    // 409 from initiate: the upload of this key is finished with.
    else if (!initiated && status === 409) await startAfresh(failure.code);
    // Definitely nothing was created: take the current name and folder next time.
    else if (!initiated && !journal.maybe && status >= 400 && status < 500 && status !== 429) await writeJournal(db, row.id, failed);
    else await writeJournal(db, row.id, { ...journal, ...failed, ...(!initiated && journal.idem && (status === 0 || status >= 500) ? { maybe: true } : {}) });
    return { requested: true, stop: failure.stop };
  }
}

/** Never-failed files first, then the longest-ago failure: a few bad files never starve the rest. */
async function inTurn(db: LocalDb, rows: LocalFileRow[]): Promise<LocalFileRow[]> {
  const failed = new Map<string, number>();
  for (const row of rows) failed.set(row.id, (await readJournal(db, row.id)).failedAt ?? 0);
  return rows.sort((a, b) => failed.get(a.id)! - failed.get(b.id)!);
}

/**
 * The name and folder our upload was made with are the common base of this device and the server, so a rename, move or
 * delete made while it was running is an ordinary local change and not a two-sided conflict.
 */
async function seedBase(db: LocalDb, type: "FILE" | "PROJECT_FILE"): Promise<void> {
  for (const record of await recordsTable(db).where("type").equals(type).toArray()) {
    if (!liveUnapplied(record)) continue;
    const { serverId, body } = await readJournal(db, record.localId);
    if (serverId !== record.id || !body) continue;
    const base = type === "FILE" ? { filename: body.filename } : { filename: body.filename, folderId: body.folderId ?? null };
    await recordsTable(db).where("key").equals(record.key).modify((r) => void (r.base = base));
  }
}

/** Downloads one file and stores bytes and row together, verified. */
async function download(
  ctx: AdapterCtx,
  data: FileData,
  assertAccount: () => Promise<void>,
  fetchBytes: () => Promise<Blob>,
  localId: string,
  owner: Pick<LocalFileRow, "ownerType" | "ownerId" | "folderId" | "target">,
  extra: (bytes: ArrayBuffer) => Promise<void>,
  failed: () => void,
): Promise<boolean> {
  // A further pass of the same cycle leaves a failed transfer alone.
  if (ctx.failed?.has(localId)) return true;
  try {
    await assertAccount();
    const bytes = await (await fetchBytes()).arrayBuffer();
    if (bytes.byteLength !== data.actualSize || (await sha256Hex(bytes)) !== data.sha256) {
      ctx.failed?.add(localId);
      failed();
      return true;
    }
    await assertAccount();
    const { db } = ctx;
    const at = Date.parse(data.createdAt) || ctx.now();
    const blobId = crypto.randomUUID();
    const version = { version: 1, blobId, sizeBytes: bytes.byteLength, sha256: data.sha256, mime: data.mimeType, name: data.filename, at };
    const row: LocalFileRow = {
      id: localId,
      ...owner,
      name: data.filename,
      mime: data.mimeType,
      sizeBytes: bytes.byteLength,
      sha256: data.sha256,
      version: 1,
      versions: [version],
      scan: "not-scanned-local",
      rev: 1,
      createdAt: at,
      updatedAt: at,
    };
    await db.transaction("rw", [files(db), blobs(db), links(db), voices(db), db.tombstones, db.table("meta")], async () => {
      if ((await files(db).get(localId)) || (await db.tombstones.get(localId))) return;
      await blobs(db).add({ id: blobId, fileId: localId, sizeBytes: bytes.byteLength, sha256: version.sha256, bytes });
      await files(db).add(row);
      await writeJournal(db, localId, { confirmed: version.sha256 });
      await extra(bytes);
    });
    ctx.moved = (ctx.moved ?? 0) + 1;
    return true;
  } catch (error) {
    ctx.failed?.add(localId);
    failed();
    noteThrottle(ctx, error);
    // A full or closed device database stops downloading; it must not stop the rest of sync.
    if (classifyStorageError(error).kind !== "unknown") return false;
    return !transferFailure(error).stop;
  }
}

/** Server records of `type` whose file is not on this device yet and may be fetched now. */
async function wanted<D extends FileData>(db: LocalDb, type: string): Promise<{ record: RecordRow; data: D }[]> {
  const all = await recordsTable(db).where("type").equals(type).toArray();
  const roots = new Set(all.map((r) => (dataOf(r) as D | null)?.versionOf).filter(Boolean));
  const out: { record: RecordRow; data: D }[] = [];
  for (const record of all) {
    if (!liveUnapplied(record)) continue;
    const data = record.shadow!.data as D;
    // Unscanned content is never brought down; the other versions follow the first. A Personal group is not shown in
    // part. A Project version joins its group when its upload starts, so one that was never finished (or was refused)
    // must not hide the file for good: it stays listed as waiting on its own.
    if (data.status !== "READY" || data.scan !== "CLEAN" || (data.versionOf && data.versionOf !== record.id)) continue;
    if (type === "FILE" && roots.has(record.id) && all.some((r) => (dataOf(r) as D | null)?.versionOf === record.id && ((dataOf(r) as D).status !== "READY" || (dataOf(r) as D).scan !== "CLEAN"))) continue;
    if ((await files(db).get(record.localId)) || (await db.tombstones.get(record.localId))) continue;
    out.push({ record, data });
  }
  return out;
}

const unappliedReason = (data: FileData | null) =>
  data?.status === "REJECTED" ? "server-rejected-upload" : data?.versionOf ? "versions-not-synced" : data?.status !== "READY" ? "upload-not-finished" : "not-downloaded";

export function createFileAdapters(options: { files?: FileBytes } = {}): AnyAdapter[] {
  const bytes = options.files;
  /** Deferred deletes return no record: each is sent once per cycle and the next pull settles it. */
  const sent = new Set<string>();
  const once = (command: Command, id: string, rev: number): Command | null => {
    const key = `${command.operation}|${id}|${rev}`;
    if (sent.has(key)) return null;
    sent.add(key);
    return command;
  };

  /** Downloads that failed in this session go to the back of the queue. */
  const failures = new Map<string, number>();
  const failed = (id: string) => () => void failures.set(id, Date.now());
  const fairly = <T extends { record: RecordRow }>(list: T[]) => list.sort((a, b) => (failures.get(a.record.key) ?? 0) - (failures.get(b.record.key) ?? 0));
  /** A delete the server cannot take yet: listed as waiting and planned again once it can. */
  const heldDelete = async (db: LocalDb, type: string, localId: string, by: [string, string][]): Promise<boolean> => {
    const record = await recordOf(db, type, localId);
    if (!record || record.deleted || record.shadow?.deleted) return false;
    for (const [other, field] of by) if (await stillReferenced(db, other, field, record.id)) return true;
    return false;
  };
  const fileUsers: [string, string][] = [["FILE_LINK", "fileId"], ["VOICE_CAPTURE", "voiceFileId"]];

  /** The server says this version belongs to the file. */
  const attached = async (ctx: AdapterCtx, type: FileType, memberId: string, fileServerId: string) => {
    const record = await recordOf(ctx.db, type, memberId);
    return !!record && (dataOf(record) as FileData | null)?.versionOf === fileServerId;
  };
  async function readVersion(ctx: AdapterCtx, type: FileType, localId: string, fileId: string, number: number): Promise<LocalRecord<ProjectFileFields> | null> {
    const row = await files(ctx.db).get(fileId);
    if (!row) return (await deletedHere(ctx.db, fileId, "file")) ? { fields: null } : null;
    const record = await recordOf(ctx.db, type, localId);
    const data = record ? (dataOf(record) as ProjectFileData | null) : null;
    if (!data || !row.versions.some((v) => v.version === number)) return null;
    // The same fields `toFields` of each type gives.
    const fields = (type === "FILE" ? { filename: data.filename } : { filename: data.filename, folderId: data.folderId ?? null }) as ProjectFileFields;
    const place = type === "PROJECT_FILE" ? await placeOf(ctx.db, row) : null;
    const scope = place?.space === "project" ? { projectLocalId: place.projectId } : {};
    return (await attached(ctx, type, localId, await ctx.serverId(type, fileId))) ? { fields, ...scope } : { fields, ...scope, waiting: "versions-not-synced" };
  }
  /**
   * A version not in the group yet is listed as waiting (under its own server id) and keeps its file planned. Once all
   * are in, the current version here is the one the server numbers highest.
   */
  async function planVersions(ctx: AdapterCtx, type: FileType): Promise<void> {
    const space = type === "FILE" ? "personal" : "project";
    for (const row of await files(ctx.db).toArray()) {
      if (row.removed || row.versions.length < 2 || (await placeOf(ctx.db, row))?.space !== space) continue;
      // A version's number arrives with the pull after its upload: the notes kept under those numbers are read again.
      // (Also for a group with a version that will never go.)
      const signature = [...(await serverNumbers(ctx.db, type, row))].map(([mine, theirs]) => `${mine}=${theirs}`).sort().join();
      const journal = await readJournal(ctx.db, row.id);
      if (journal.numbers !== signature) {
        await writeJournal(ctx.db, row.id, { ...journal, numbers: signature });
        await planRecord(ctx.db, "CLIENT_RECORD", `FILE/${row.id}`);
      }
      if (!(await allConfirmed(ctx.db, type, row))) continue;
      const root = await recordOf(ctx.db, type, row.id);
      const loose: string[] = [];
      const group: { number: number; version: number }[] = [];
      for (const m of await members(ctx.db, row)) {
        const record = m.isRoot ? root : await recordOf(ctx.db, type, m.id);
        if (!m.isRoot && !(root && (await attached(ctx, type, m.id, root.id)))) loose.push(m.id);
        const data = record ? (dataOf(record) as (FileData & { versionNumber?: number | null }) | null) : null;
        // The first version of a Project file carries no number of its own: it is the first.
        if (data) group.push({ number: data.versionNumber ?? (m.isRoot ? 1 : 0), version: m.version.version });
      }
      if (loose.length) {
        for (const id of loose) {
          const known = await recordOf(ctx.db, type, id);
          const serverId = (await readJournal(ctx.db, id)).serverId;
          if (serverId && !known?.deleted) await recordsTable(ctx.db).put({ ...(known ?? blankRecord(type, serverId, id)), waiting: "versions-not-synced", planned: 0 });
        }
        if (root) await recordsTable(ctx.db).where("key").equals(root.key).modify({ planned: 1 });
        continue;
      }
      const top = group.sort((x, y) => y.number - x.number)[0];
      const current = row.versions.find((v) => v.version === top?.version);
      if (!current || current.version === row.version || current.sha256 === row.sha256) continue;
      await files(ctx.db).put({ ...row, mime: current.mime, sizeBytes: current.sizeBytes, sha256: current.sha256, version: current.version, versions: [current, ...row.versions.filter((v) => v !== current)], rev: row.rev + 1, updatedAt: ctx.now() });
    }
  }
  /** A version added elsewhere to a file this device has: it becomes the current one here. */
  async function downloadVersions(ctx: AdapterCtx, type: FileType, bytes: FileBytes, assertAccount: () => Promise<void>): Promise<void> {
    const { db } = ctx;
    const later = (await recordsTable(db).where("type").equals(type).toArray())
      .filter((r) => liveUnapplied(r) && !CHILD.test(r.localId))
      .map((record) => ({ record, data: record.shadow!.data as ProjectFileData & { versionNumber: number | null } }))
      .filter(({ record, data }) => data.versionOf && data.versionOf !== record.id && data.status === "READY" && data.scan === "CLEAN")
      .sort((a, b) => (a.data.versionNumber ?? 0) - (b.data.versionNumber ?? 0));
    let budget = TRANSFERS;
    for (const { record, data } of later) {
      const fileId = await ctx.localId(type, data.versionOf!);
      if (!(await files(db).get(fileId)) || !budget || ctx.failed?.has(record.key)) continue;
      budget -= 1;
      try {
        await assertAccount();
        const content = await (await (type === "FILE" ? bytes.download(false, data.id) : bytes.downloadProject(data.projectId, data.versionOf!, data.id))).arrayBuffer();
        if (content.byteLength !== data.actualSize || (await sha256Hex(content)) !== data.sha256) {
          ctx.failed?.add(record.key);
          continue;
        }
        await assertAccount();
        await db.transaction("rw", [files(db), blobs(db), db.table("meta"), db.table("syncIds"), db.table("syncRecords")], async () => {
          const row = await files(db).get(fileId);
          if (!row) return;
          const number = Math.max(...row.versions.map((v) => v.version)) + 1;
          const localId = `${fileId}:v${number}`;
          const blobId = crypto.randomUUID();
          const version = { version: number, blobId, sizeBytes: content.byteLength, sha256: data.sha256!, mime: data.mimeType, name: data.filename, at: Date.parse(data.createdAt) || ctx.now() };
          // The first version keeps naming the file, whatever numbers come after it.
          const journal = await readJournal(db, fileId);
          await writeJournal(db, fileId, { ...journal, root: journal.root ?? Math.min(...row.versions.map((v) => v.version)) });
          await blobs(db).add({ id: blobId, fileId, sizeBytes: content.byteLength, sha256: version.sha256, bytes: content });
          await files(db).put({ ...row, mime: version.mime, sizeBytes: version.sizeBytes, sha256: version.sha256, version: number, versions: [version, ...row.versions], rev: row.rev + 1, updatedAt: ctx.now() });
          await writeJournal(db, localId, { confirmed: version.sha256, serverId: data.id });
          await idsTable(db).put({ key: joinKey(type, localId), server: record.key });
          const moved: RecordRow = { ...record, localId, localKey: joinKey(type, localId), planned: 1 };
          delete moved.waiting;
          await recordsTable(db).put(moved);
        });
        ctx.moved = (ctx.moved ?? 0) + 1;
      } catch (error) {
        ctx.failed?.add(record.key);
        failed(record.key)();
        noteThrottle(ctx, error);
        if (classifyStorageError(error).kind !== "unknown" || transferFailure(error).stop) return;
      }
    }
  }

  const file: EntityAdapter<{ filename: string }> = {
    type: "FILE",
    version: 2,
    order: 40,
    space: "personal",
    tables: ["localFiles", "localFileBlobs", "localTaskFileLinks", "localVoiceCaptures", "tasks", "projectTasks", "projectTaskTombstones", "tombstones", "meta"],
    important: ["filename"],
    text: [],
    outbox: {
      async file(op, db) {
        const row = (await files(db).get(op.entityId)) ?? (op.payload as Partial<LocalFileRow> | null);
        if (!row?.ownerType || !row.ownerId) return [];
        return (await placeOf(db, row as LocalFileRow))?.space === "personal" ? [op.entityId] : [];
      },
    },
    async listLocal(ctx) {
      const out: string[] = [];
      for (const row of await files(ctx.db).toArray()) if ((await placeOf(ctx.db, row))?.space === "personal") out.push(row.id);
      return out;
    },
    async read(ctx, localId) {
      const child = CHILD.exec(localId);
      if (child) return readVersion(ctx, "FILE", localId, child[1]!, Number(child[2]));
      const row = await files(ctx.db).get(localId);
      if (row) {
        if ((await placeOf(ctx.db, row))?.space !== "personal") return null;
        const waiting = await notSendable(ctx.db, "FILE", row);
        return { fields: { filename: row.name }, ...(waiting ? { waiting } : {}) };
      }
      if (await deletedHere(ctx.db, localId, "file")) return { fields: null, ...((await heldDelete(ctx.db, "FILE", localId, fileUsers)) ? { waiting: "file-still-used" } : {}) };
      const record = await recordOf(ctx.db, "FILE", localId);
      return liveUnapplied(record) ? { fields: null, waiting: unappliedReason(record!.shadow!.data as FileData) } : null;
    },
    toFields: (_ctx, data) => ({ filename: (data as FileData).filename }),
    async command(ctx, { localId, id, desired, server, rev }) {
      // A later version is never changed or deleted on its own.
      if (CHILD.test(localId)) return null;
      if (!desired) {
        if (!server || !(await deletedHere(ctx.db, localId, "file"))) return null;
        return once({ operation: "FILE_DELETE", body: {} }, id, rev);
      }
      // A file only comes to exist on the server by its upload.
      if (!server) return null;
      if (desired.filename !== server.filename) return { operation: "FILE_RENAME", body: { filename: desired.filename } };
      const row = await files(ctx.db).get(localId);
      for (const m of row && row.versions.length > 1 ? await members(ctx.db, row) : []) {
        if (m.isRoot || (await attached(ctx, "FILE", m.id, id))) continue;
        const { serverId } = await readJournal(ctx.db, m.id);
        // Oldest first: a later one never goes before this one.
        return serverId ? { operation: "FILE_VERSION_ADD", body: { fileId: serverId } } : null;
      }
      return null;
    },
    async write(ctx, { localId, fields }) {
      // A version's bytes are already here when its record is written.
      const child = CHILD.exec(localId);
      if (child) return (await files(ctx.db).get(child[1]!)) !== undefined;
      const row = await files(ctx.db).get(localId);
      if (!row) return false;
      if (row.name === fields.filename) return;
      const versions = row.versions.map((v, i) => (i === 0 ? { ...v, name: fields.filename } : v));
      await files(ctx.db).put({ ...row, name: fields.filename, versions, rev: row.rev + 1, updatedAt: ctx.now() });
    },
    remove: (ctx, localId) => removeBytes(ctx.db, "FILE", localId),
    async prepare(ctx, assertAccount) {
      sent.clear();
      const { db } = ctx;
      if (bytes) {
        let budget = TRANSFERS;
        for (const row of await inTurn(db, await files(db).toArray())) {
          if (!budget) break;
          if ((await placeOf(db, row))?.space !== "personal" || row.removed || (await allConfirmed(db, "FILE", row))) continue;
          const voice = row.ownerType === "voice";
          let stop = false;
          for (const m of await members(db, row)) {
            const one = asFile(row, m);
            if (!budget || stop || (await confirmed(db, "FILE", one))) continue;
            const body = { filename: one.name, mimeType: one.mime, expectedSize: one.sizeBytes, sha256: one.sha256 };
            const done = await upload(ctx, "FILE", one, assertAccount, async () => body, (b, key) => bytes.initiate(voice, b, key), (id, blob) => bytes.complete(voice, id, blob));
            if (done.requested) budget -= 1;
            stop = done.stop;
          }
          if (stop) break;
        }
        budget = TRANSFERS;
        for (const { record, data } of fairly(await wanted<FileData>(db, "FILE"))) {
          if (!budget) break;
          const voice = data.mimeType === "audio/wav";
          let owner: Pick<LocalFileRow, "ownerType" | "ownerId" | "folderId">;
          if (voice) owner = { ownerType: "voice", ownerId: record.localId, folderId: null };
          else {
            // A file carries no owner: it is the task it is attached to.
            const link = (await recordsTable(db).where("type").equals("FILE_LINK").toArray()).find(
              (r) => !r.deleted && !r.shadow?.deleted && (dataOf(r) as { fileId?: string } | null)?.fileId === data.id,
            );
            const taskId = link ? await ctx.localId("TASK", (dataOf(link) as { taskId: string }).taskId) : null;
            if (!taskId || !(await db.table("tasks").get(taskId))) continue;
            owner = { ownerType: "task", ownerId: taskId, folderId: null };
          }
          budget -= 1;
          const keepRecording = async (content: ArrayBuffer) => {
            if (!voice || (await voices(db).where("fileId").equals(record.localId).count())) return;
            const info = readWavInfo(new Uint8Array(content));
            const at = Date.parse(data.createdAt) || ctx.now();
            await voices(db).put({ id: record.localId, fileId: record.localId, durationMs: info?.durationMs ?? 0, sampleRate: info?.sampleRate ?? 0, createdAt: at, updatedAt: at, rev: 1 });
          };
          if (!(await download(ctx, data, assertAccount, () => bytes.download(voice, data.id), record.localId, owner, keepRecording, failed(record.key)))) break;
        }
        await downloadVersions(ctx, "FILE", bytes, assertAccount);
      }
      await seedBase(db, "FILE");
      await lift(ctx, file);
      await planVersions(ctx, "FILE");
    },
  };

  type LinkFields = { taskId: string; fileId: string };
  const splitLink = (id: string) => ({ taskId: id.slice(0, id.indexOf(":")), fileId: id.slice(id.indexOf(":") + 1) });
  /** The attachment an individual-Project task file has by its server target: not a link of its own. */
  const implied = async (db: LocalDb, taskId: string, fileId: string) => {
    const row = await files(db).get(fileId);
    if (await libraryLink(db, taskId, fileId)) return true;
    return !!row && row.ownerType === "task" && row.ownerId === taskId && (await placeOf(db, row))?.space === "project";
  };

  const fileLink: EntityAdapter<LinkFields> = {
    type: "FILE_LINK",
    order: 45,
    space: "personal",
    tables: ["localTaskFileLinks", "localFiles", "projectTasks", "projectTaskTombstones", "tasks", "tombstones", "meta"],
    important: [],
    text: [],
    outbox: {
      "task-file-link": async (op, db) => {
        const { taskId, fileId } = splitLink(op.entityId);
        if (op.op === "delete") return (await db.table("projectTasks").get(taskId)) && !(await files(db).get(fileId)) ? [] : [op.entityId];
        return (await implied(db, taskId, fileId)) ? [] : [op.entityId];
      },
    },
    async listLocal(ctx) {
      const out: string[] = [];
      for (const link of await links(ctx.db).toArray()) if (!(await implied(ctx.db, link.taskId, link.fileId))) out.push(link.id);
      return out;
    },
    async read(ctx, localId): Promise<LocalRecord<LinkFields> | null> {
      const link = await links(ctx.db).get(localId);
      const { taskId, fileId } = splitLink(localId);
      if (link) {
        if (await implied(ctx.db, taskId, fileId)) return null;
        const row = await files(ctx.db).get(fileId);
        const fields = { taskId: await ctx.serverId("TASK", taskId), fileId: await ctx.serverId("FILE", fileId) };
        const place = row ? await placeOf(ctx.db, row) : null;
        // A library file of a Project linked to a task: the server has no such link (TASK_FILE_STATE carries it).
        if (place?.space === "project") return null;
        const waiting = !row ? "file-not-on-this-device" : (await allConfirmed(ctx.db, "FILE", row)) ? null : "file-not-uploaded";
        return { fields, ...(waiting ? { waiting } : { requires: [{ type: "TASK", localId: taskId }, { type: "FILE", localId: fileId }] }) };
      }
      if (await deletedHere(ctx.db, localId, "task-file-link")) {
        // Detached, file kept: a project file's task is fixed on the server.
        if (await ctx.db.table("projectTasks").get(taskId)) {
          // A library file's copy is taken off by PROJECT_FILE_DETACH.
          if (await libraryLink(ctx.db, taskId, fileId)) return null;
          // A task's own file taken off it: told by TASK_FILE_STATE.
          return null;
        }
        return { fields: null };
      }
      const record = await recordOf(ctx.db, "FILE_LINK", localId);
      if (!liveUnapplied(record)) return null;
      // Nothing to write onto yet: keep the server's link until the task and the bytes are here.
      const ready = (await files(ctx.db).get(fileId)) && (await ctx.db.table("tasks").get(taskId));
      return ready ? null : { fields: null, waiting: "file-not-downloaded" };
    },
    async localIdOf(ctx, _serverId, data) {
      const link = data as LinkFields | null;
      return link ? `${await ctx.localId("TASK", link.taskId)}:${await ctx.localId("FILE", link.fileId)}` : null;
    },
    toFields: (_ctx, data) => ({ taskId: (data as LinkFields).taskId, fileId: (data as LinkFields).fileId }),
    async command(ctx, { localId, desired, server }) {
      if (!desired) return server && (await deletedHere(ctx.db, localId, "task-file-link")) ? { operation: "FILE_LINK_DELETE", body: {} } : null;
      return server ? null : { operation: "FILE_LINK_CREATE", resourceId: null, baseRevision: 0, body: desired };
    },
    async write(ctx, { localId, data }) {
      const { taskId, fileId } = splitLink(localId);
      if (!(await files(ctx.db).get(fileId)) || !(await ctx.db.table("tasks").get(taskId))) return false;
      if (await links(ctx.db).get(localId)) return;
      await links(ctx.db).put({ id: localId, taskId, fileId, attachedAt: Date.parse((data as { attachedAt?: string }).attachedAt ?? "") || ctx.now(), rev: 1 });
      await ctx.db.tombstones.delete(localId);
    },
    async remove(ctx, localId) {
      await links(ctx.db).delete(localId);
    },
    async prepare(ctx) {
      await lift(ctx, fileLink);
    },
  };

  type FolderFields = { name: string };
  const folder: EntityAdapter<FolderFields> = {
    type: "PROJECT_FILE_FOLDER",
    // Before PROJECT: on a first upload its folders must be created before the Project is archived.
    order: 55,
    space: "project",
    tables: ["projects", "localFileFolders", "localFiles", "tombstones"],
    important: ["name"],
    text: [],
    outbox: { "file-folder": (op) => [op.entityId] },
    async listLocal(ctx) {
      const out: string[] = [];
      for (const row of await folders(ctx.db).toArray()) {
        const project = await projectOf(ctx.db, row.projectId);
        if (project && project.deletedAt === undefined && !project.held) out.push(row.id);
      }
      return out;
    },
    async read(ctx, localId) {
      const row = await folders(ctx.db).get(localId);
      const record = await recordOf(ctx.db, "PROJECT_FILE_FOLDER", localId);
      const serverProject = record ? (dataOf(record) as { projectId?: string } | null)?.projectId : undefined;
      const projectId = row?.projectId ?? (serverProject ? await ctx.localId("PROJECT", serverProject) : undefined);
      const project = projectId ? await projectOf(ctx.db, projectId) : undefined;
      if (project?.serverDeleted) return null;
      if (row)
        return {
          fields: { name: row.name },
          projectLocalId: row.projectId,
          requires: [{ type: "PROJECT", localId: row.projectId }],
          ...(project?.deletedAt !== undefined ? { waiting: "project-delete-needs-password" } : {}),
        };
      if (await deletedHere(ctx.db, localId, "file-folder")) {
        const waiting =
          project && project.deletedAt !== undefined ? "project-delete-needs-password" : (await heldDelete(ctx.db, "PROJECT_FILE_FOLDER", localId, [["PROJECT_FILE", "folderId"]])) ? "folder-not-empty-on-server" : null;
        return { fields: null, ...(projectId ? { projectLocalId: projectId } : {}), ...(waiting ? { waiting } : {}) };
      }
      return liveUnapplied(record) && !project ? { fields: null, waiting: "project-not-here" } : null;
    },
    toFields: (_ctx, data) => ({ name: (data as { title: string }).title }),
    async command(ctx, { localId, id, desired, server, serverData, rev }) {
      const projectId = (serverData as { projectId?: string } | null)?.projectId;
      if (!desired) {
        if (!server || !projectId || !(await deletedHere(ctx.db, localId, "file-folder"))) return null;
        return once({ operation: "PROJECT_FILE_FOLDER_DELETE", account: true, body: { projectId } }, id, rev);
      }
      if (!server) {
        const row = await folders(ctx.db).get(localId);
        if (!row) return null;
        return { operation: "PROJECT_FILE_FOLDER_CREATE", account: true, baseRevision: 0, body: { projectId: await ctx.serverId("PROJECT", row.projectId), title: desired.name, parentId: null } };
      }
      return desired.name === server.name ? null : { operation: "PROJECT_FILE_FOLDER_PATCH", account: true, body: { projectId, title: desired.name } };
    },
    async write(ctx, { localId, fields, data }) {
      const stored = await folders(ctx.db).get(localId);
      const projectId = stored?.projectId ?? (await ctx.localId("PROJECT", (data as { projectId: string }).projectId));
      if (!(await projectOf(ctx.db, projectId))) return false;
      const now = ctx.now();
      await folders(ctx.db).put({
        ...(stored ?? { id: localId, projectId, rev: 0, createdAt: Date.parse((data as { createdAt?: string }).createdAt ?? "") || now }),
        name: fields.name,
        nameKey: fields.name.normalize("NFC").toLowerCase(),
        rev: (stored?.rev ?? 0) + 1,
        updatedAt: now,
      });
      await ctx.db.tombstones.delete(localId);
    },
    async remove(ctx, localId) {
      // A folder made from here has no Project feed yet: a restart of the personal feed does not list it, and that
      // is not a deletion.
      if ((await recordOf(ctx.db, "PROJECT_FILE_FOLDER", localId))?.scope === "") return;
      // Files only this device has stay, at the top level of the library.
      await files(ctx.db).where("folderId").equals(localId).modify({ folderId: null });
      await folders(ctx.db).delete(localId);
    },
    async prepare(ctx) {
      await lift(ctx, folder);
    },
  };

  type ProjectFileFields = { filename: string; folderId: string | null };
  const projectFile: EntityAdapter<ProjectFileFields> = {
    type: "PROJECT_FILE",
    order: 80,
    space: "project",
    tables: ["projects", "tasks", "projectTasks", "projectTaskTombstones", "projectGoals", "projectDocuments", "localFiles", "localFileBlobs", "localFileFolders", "localTaskFileLinks", "localVoiceCaptures", "tombstones", "meta"],
    important: ["filename", "folderId"],
    text: [],
    outbox: {
      async file(op, db) {
        const row = (await files(db).get(op.entityId)) ?? (op.payload as Partial<LocalFileRow> | null);
        if (!row?.ownerType || !row.ownerId) return [];
        return (await placeOf(db, row as LocalFileRow))?.space === "project" ? [op.entityId] : [];
      },
      async "task-file-link"(op, db) {
        const { taskId, fileId } = splitLink(op.entityId);
        return (await allCopies(db)).filter(([, entry]) => !entry.gone && entry.taskId === taskId && entry.fileId === fileId).map(([copyId]) => copyId);
      },
    },
    async listLocal(ctx) {
      const out: string[] = [];
      for (const row of await files(ctx.db).toArray()) {
        const place = await placeOf(ctx.db, row);
        if (place?.space !== "project") continue;
        const project = await projectOf(ctx.db, place.projectId);
        if (project && project.deletedAt === undefined && !project.held) out.push(row.id);
      }
      for (const [copyId, entry] of await allCopies(ctx.db)) if (!entry.gone && (await links(ctx.db).get(`${entry.taskId}:${entry.fileId}`))) out.push(copyId);
      return out;
    },
    async read(ctx, localId) {
      const child = CHILD.exec(localId);
      if (child) return readVersion(ctx, "PROJECT_FILE", localId, child[1]!, Number(child[2]));
      const row = await files(ctx.db).get(localId);
      const record = await recordOf(ctx.db, "PROJECT_FILE", localId);
      const copy = await liveCopy(ctx.db, localId);
      if (copy) return readCopy(ctx, copy, record);
      if (row) {
        const place = await placeOf(ctx.db, row);
        if (place?.space !== "project") return null;
        const project = await projectOf(ctx.db, place.projectId);
        if (project?.serverDeleted) return null;
        const { bumped } = await readJournal(ctx.db, row.id);
        const waiting = !project || project.deletedAt !== undefined ? "project-delete-needs-password" : ((await notSendable(ctx.db, "PROJECT_FILE", row)) ?? (bumped !== undefined && record && (record.shadow?.rev ?? record.rev) <= bumped ? "upload-pending" : null));
        return {
          fields: { filename: row.name, folderId: row.folderId ? await ctx.serverId("PROJECT_FILE_FOLDER", row.folderId) : null },
          projectLocalId: place.projectId,
          requires: [{ type: "PROJECT", localId: place.projectId }, ...(row.folderId ? [{ type: "PROJECT_FILE_FOLDER", localId: row.folderId }] : [])],
          ...(waiting ? { waiting } : {}),
        };
      }
      const data = record ? (dataOf(record) as ProjectFileData | null) : null;
      if (await deletedHere(ctx.db, localId, "file")) {
        const project = data ? await projectOf(ctx.db, await ctx.localId("PROJECT", data.projectId)) : undefined;
        if (project?.serverDeleted) return null;
        return { fields: null, ...(project && project.deletedAt !== undefined ? { waiting: "project-delete-needs-password" } : {}) };
      }
      return liveUnapplied(record) ? { fields: null, waiting: unappliedReason(record!.shadow!.data as FileData) } : null;
    },
    toFields: (_ctx, data) => ({ filename: (data as ProjectFileData).filename, folderId: (data as ProjectFileData).folderId }),
    async command(ctx, { localId, id, desired, server, serverData, rev }) {
      // A later version is never changed or deleted on its own.
      if (CHILD.test(localId)) return null;
      const projectId = (serverData as ProjectFileData | null)?.projectId;
      const copy = await liveCopy(ctx.db, localId);
      if (copy) return copyCommand(ctx, copy, { localId, id, desired, server, rev, projectId });
      if (!desired) {
        if (!server || !projectId || !(await deletedHere(ctx.db, localId, "file"))) return null;
        return once({ operation: "PROJECT_FILE_DELETE", account: true, body: { projectId } }, id, rev);
      }
      if (!server) return null;
      // One command at a time: the name first, then the folder.
      if (desired.filename !== server.filename) return { operation: "PROJECT_FILE_RENAME", account: true, body: { projectId, filename: desired.filename } };
      return desired.folderId === server.folderId ? null : { operation: "PROJECT_FILE_MOVE", account: true, body: { projectId, folderId: desired.folderId } };
    },
    async write(ctx, { localId, fields }) {
      // A version's bytes are already here when its record is written.
      const child = CHILD.exec(localId);
      if (child) return (await files(ctx.db).get(child[1]!)) !== undefined;
      // A copy is shown as the library file itself.
      if (await liveCopy(ctx.db, localId)) return;
      const row = await files(ctx.db).get(localId);
      if (!row) return false;
      const folderId = fields.folderId ? await ctx.localId("PROJECT_FILE_FOLDER", fields.folderId) : null;
      if (folderId && !(await folders(ctx.db).get(folderId))) return false;
      if (row.name === fields.filename && row.folderId === folderId) return;
      const versions = row.versions.map((v, i) => (i === 0 ? { ...v, name: fields.filename } : v));
      await files(ctx.db).put({ ...row, name: fields.filename, folderId, versions, rev: row.rev + 1, updatedAt: ctx.now() });
    },
    async remove(ctx, localId) {
      const copy = await liveCopy(ctx.db, localId);
      if (!copy) return removeBytes(ctx.db, "PROJECT_FILE", localId);
      // Taken off elsewhere: the library file stays.
      await links(ctx.db).delete(`${copy.taskId}:${copy.fileId}`);
      await dropCopy(ctx.db, localId);
    },
    async prepare(ctx, assertAccount) {
      const { db } = ctx;
      await planCopies(ctx);
      if (bytes) {
        let budget = TRANSFERS;
        const scopes = (await stateTable(db).toArray()) as ScopeRow[];
        for (const row of await inTurn(db, await files(db).toArray())) {
          if (!budget) break;
          const place = await placeOf(db, row);
          if (place?.space !== "project" || row.removed || (await allConfirmed(db, "PROJECT_FILE", row))) continue;
          const project = await projectOf(db, place.projectId);
          if (!project || project.deletedAt !== undefined || project.held || project.status === "archived" || !(await ctx.rev("PROJECT", place.projectId))) continue;
          const projectId = await ctx.serverId("PROJECT", place.projectId);
          // The upload route has no individual-project rule of its own: only a feed we may write to is used.
          if (!scopes.some((s) => s.projectId === projectId && s.status === "ACTIVE" && s.mode === "READ_WRITE")) continue;
          if (row.folderId && !(await ctx.rev("PROJECT_FILE_FOLDER", row.folderId))) continue;
          if (place.taskId && !(await ctx.rev("PROJECT_TASK", place.taskId))) continue;
          // A goal's or document's new file waits for it to reach the cloud; a retired document's stays in the library.
          let own: { kind: "GOAL" | "DOCUMENT"; type: string; localId: string } | undefined;
          if (row.target && !(await recordOf(db, "PROJECT_FILE", row.id))?.rev) {
            const { type, table } = RECORD_TARGET[row.target.kind];
            const found = (await db.table(table).get(row.target.id)) as { retiredAt?: string | null } | undefined;
            if (found && !found.retiredAt) {
              if (!(await ctx.rev(type, row.target.id))) continue;
              own = { kind: row.target.kind, type, localId: row.target.id };
            }
          }
          const rootId = await ctx.serverId("PROJECT_FILE", row.id);
          const folderId = row.folderId ? await ctx.serverId("PROJECT_FILE_FOLDER", row.folderId) : null;
          let stop = false;
          for (const m of await members(db, row)) {
            const one = asFile(row, m);
            if (!budget || stop) break;
            if (await confirmed(db, "PROJECT_FILE", one)) continue;
            // A file never changes what it belongs to; the server says it, or it is where this device keeps it.
            const root = await recordOf(db, "PROJECT_FILE", row.id);
            const target: ProjectTarget = (root && (dataOf(root) as ProjectFileData | null)?.target) || (own ? { kind: own.kind, id: await ctx.serverId(own.type, own.localId) } : place.taskId ? { kind: "TASK", id: await ctx.serverId("PROJECT_TASK", place.taskId) } : { kind: "PROJECT", id: projectId });
            const content = { filename: one.name, mimeType: one.mime, expectedSize: one.sizeBytes, sha256: one.sha256 };
            const body = m.isRoot
              ? async () => ({ id: rootId, ...content, target, folderId })
              : // The revision the version is added on is part of the request: kept with it for a retry.
                async () => ({ id: crypto.randomUUID(), ...content, rootId, revision: await bytes.projectFileRevision(projectId, rootId), seen: root?.shadow?.rev ?? root?.rev ?? 0 });
            const initiate = m.isRoot
              ? (b: Record<string, unknown>, key: string) => bytes.initiateProject(projectId, b, key)
              : async ({ rootId: file, revision, seen, ...b }: Record<string, unknown>, key: string) => {
                  const started = await bytes.initiateProjectVersion(projectId, file as string, revision as number, b, key);
                  await writeJournal(db, row.id, { ...(await readJournal(db, row.id)), bumped: seen as number });
                  return started;
                };
            const done = await upload(ctx, "PROJECT_FILE", one, assertAccount, body, initiate, (id, blob) => bytes.completeProject(projectId, target, id, blob));
            if (done.requested) budget -= 1;
            stop = done.stop;
            // Oldest first: a later version never goes before one that may still go. One the server refused never will,
            // and must not keep the later ones here.
            if (!(await confirmed(db, "PROJECT_FILE", one)) && !(await readJournal(db, one.id)).refused) break;
          }
          if (stop) break;
        }
        budget = TRANSFERS;
        for (const { record, data } of fairly(await wanted<ProjectFileData>(db, "PROJECT_FILE"))) {
          if (!budget) break;
          const projectId = await ctx.localId("PROJECT", data.projectId);
          if (!(await projectOf(db, projectId)) || (await namedCopy(db, record.localId))) continue;
          const taskId = data.target.kind === "TASK" ? await ctx.localId("PROJECT_TASK", data.target.id) : null;
          if (taskId && !(await db.table("projectTasks").get(taskId))) continue;
          const folderId = data.folderId ? await ctx.localId("PROJECT_FILE_FOLDER", data.folderId) : null;
          if (folderId && !(await folders(db).get(folderId))) continue;
          budget -= 1;
          const attach = async () => {
            if (taskId) await links(db).put({ id: `${taskId}:${record.localId}`, taskId, fileId: record.localId, attachedAt: Date.parse(data.createdAt) || ctx.now(), rev: 1 });
          };
          const kind = data.target.kind === "GOAL" || data.target.kind === "DOCUMENT" ? data.target.kind : null;
          const target = kind ? { target: { kind, id: await ctx.localId(RECORD_TARGET[kind].type, data.target.id) } } : {};
          const owner = taskId ? { ownerType: "task" as const, ownerId: taskId, folderId: null } : { ownerType: "project" as const, ownerId: projectId, folderId, ...target };
          if (!(await download(ctx, data, assertAccount, () => bytes.downloadProject(data.projectId, data.id, data.id), record.localId, owner, attach, failed(record.key)))) break;
        }
        await downloadVersions(ctx, "PROJECT_FILE", bytes, assertAccount);
      }
      await seedBase(db, "PROJECT_FILE");
      await lift(ctx, projectFile);
      await planVersions(ctx, "PROJECT_FILE");
    },
  };

  async function readCopy(ctx: AdapterCtx, copy: CopyEntry, record: RecordRow | undefined): Promise<LocalRecord<ProjectFileFields> | null> {
    const task = (await ctx.db.table("projectTasks").get(copy.taskId)) as { projectId: string } | undefined;
    if (!task) return null;
    const project = await projectOf(ctx.db, task.projectId);
    if (!project || project.serverDeleted) return null;
    const server = record ? (dataOf(record) as ProjectFileData | null) : null;
    const linkId = `${copy.taskId}:${copy.fileId}`;
    if (!(await links(ctx.db).get(linkId))) return (await deletedHere(ctx.db, linkId, "task-file-link")) ? { fields: null, projectLocalId: task.projectId } : null;
    // Once on the server the copy keeps its own name: a later rename of the library file does not reach it.
    if (server) return { fields: { filename: server.filename, folderId: server.folderId }, projectLocalId: task.projectId };
    const row = await files(ctx.db).get(copy.fileId);
    if (!row) return null;
    const member = await currentMember(ctx.db, row);
    const waiting = project.deletedAt !== undefined ? "project-delete-needs-password" : await notSendable(ctx.db, "FILE", row);
    return {
      fields: { filename: member.version.name, folderId: null },
      projectLocalId: task.projectId,
      requires: [{ type: "PROJECT", localId: task.projectId }, { type: "PROJECT_TASK", localId: copy.taskId }, { type: "FILE", localId: member.id }],
      ...(waiting ? { waiting } : {}),
    };
  }

  async function copyCommand(
    ctx: AdapterCtx,
    copy: CopyEntry,
    input: { localId: string; id: string; desired: ProjectFileFields | null; server: ProjectFileFields | null; rev: number; projectId: string | undefined },
  ): Promise<Command | null> {
    const { localId, id, desired, server, rev } = input;
    if (!desired) return server && copy.libraryId ? once({ operation: "PROJECT_FILE_DETACH", account: true, body: { projectId: input.projectId, libraryFileId: copy.libraryId } }, id, rev) : null;
    if (server) return null;
    const row = await files(ctx.db).get(copy.fileId);
    const task = (await ctx.db.table("projectTasks").get(copy.taskId)) as { projectId: string } | undefined;
    if (!row || !task) return null;
    const libraryId = await ctx.serverId("FILE", (await currentMember(ctx.db, row)).id);
    await saveCopy(ctx.db, localId, { ...copy, libraryId });
    return {
      operation: "PROJECT_FILE_ATTACH",
      account: true,
      baseRevision: 0,
      body: { projectId: await ctx.serverId("PROJECT", task.projectId), taskId: await ctx.serverId("PROJECT_TASK", copy.taskId), libraryFileId: libraryId },
    };
  }

  return [file, fileLink, folder, projectFile];
}

// ── CLIENT_RECORD kinds: own creation instants, version notes and restore marks, attach instants ──────────────

const FILE_TYPES = ["FILE", "PROJECT_FILE"] as const;
async function fileType(ctx: AdapterCtx, row: LocalFileRow | undefined, localId: string): Promise<(typeof FILE_TYPES)[number]> {
  for (const type of FILE_TYPES) if (await recordOf(ctx.db, type, localId)) return type;
  return row && (await placeOf(ctx.db, row))?.space === "project" ? "PROJECT_FILE" : "FILE";
}
type VersionNote = { version: number; at?: string; note?: string | null; restoredFrom?: number | null };

/**
 * Local version number -> the server's. Two devices that each added a version offline number them differently here, so
 * notes travel under the server's number. A version the server does not have yet keeps no entry.
 */
async function serverNumbers(db: LocalDb, type: string, row: LocalFileRow): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (row.versions.length === 1) return out.set(row.versions[0]!.version, row.versions[0]!.version);
  for (const m of await members(db, row)) {
    const data = await recordOf(db, type, m.id).then((r) => (r ? (dataOf(r) as { versionNumber?: number | null } | null) : null));
    const number = data?.versionNumber ?? (m.isRoot && data ? 1 : undefined);
    if (number !== undefined) out.set(m.version.version, number);
  }
  return out;
}
const FILE_SHAPE = ["createdAt", "versions"] as const;

const fileKind: RecordKind = {
  kind: "FILE",
  tables: ["localFiles", "localVoiceCaptures", "tasks", "projectTasks", "projectTaskTombstones", "tombstones", "syncRecords"],
  shape: FILE_SHAPE,
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, fileKind, (await files(ctx.db).toCollection().primaryKeys()) as string[]),
  async key(ctx, target) {
    return ctx.serverId(await fileType(ctx, await files(ctx.db).get(target), target), target);
  },
  async target(ctx, key) {
    for (const type of FILE_TYPES) {
      const record = await recordsTable(ctx.db).get(`${type}|${key}`);
      if (record) return record.localId;
    }
    return key;
  },
  async read(ctx, { target, base }) {
    const row = await files(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const type = await fileType(ctx, row, target);
    const server = await known<FileData>(ctx, type, target);
    const createdAt = ownStamp(row.createdAt, server?.createdAt);
    const marked = row.versions.some((v) => v.note !== undefined || v.restoredFrom !== undefined || (v.at !== row.createdAt && row.versions.length > 1));
    let versions: VersionNote[] | null = null;
    if (marked) {
      const numbers = await serverNumbers(ctx.db, type, row);
      // What is already said about a version (agreed, or newer in the cloud and not applied yet) is kept: a version that
      // came down has no note of its own here, and this device's copy of it must not erase the note or move its instant.
      const record = await recordOf(ctx.db, "CLIENT_RECORD", `FILE/${target}`);
      const cloud = record ? (dataOf(record) as { value?: { versions?: VersionNote[] } } | null)?.value?.versions : undefined;
      const said = new Map((cloud ?? (base?.versions as VersionNote[] | null | undefined) ?? []).map((v) => [v.version, v]));
      for (const v of row.versions) {
        const number = numbers.get(v.version);
        if (number === undefined) continue;
        const restored = v.restoredFrom === undefined ? null : (numbers.get(v.restoredFrom) ?? null);
        const theirs = said.get(number);
        said.set(number, { version: number, at: theirs?.at ?? new Date(v.at).toISOString(), note: v.note ?? theirs?.note ?? null, restoredFrom: restored ?? theirs?.restoredFrom ?? null });
      }
      versions = said.size ? [...said.values()].sort((a, b) => b.version - a.version) : null;
    }
    // The file has to be in the cloud first. Once it is, a later version of it that can not go does not hold its notes.
    // (A record kept waiting never takes the cloud's revision in: the cloud's copy of it counts too.)
    const there = await recordOf(ctx.db, type, target);
    const requires = there?.rev || there?.shadow?.rev ? [] : [{ type, localId: target }];
    return say(FILE_SHAPE, base, { ...(createdAt ? { createdAt } : {}), ...(versions ? { versions } : {}) }, requires);
  },
  async write(ctx, { target }, fields) {
    const row = await files(ctx.db).get(target);
    if (!row) return false;
    const next = structuredClone(row);
    const said = new Map(((fields.versions as VersionNote[] | null) ?? []).map((v) => [v.version, v]));
    if (typeof fields.createdAt === "string") {
      next.createdAt = Date.parse(fields.createdAt);
      if (next.versions.length === 1) next.versions[0]!.at = next.createdAt;
      await voices(ctx.db).where("fileId").equals(target).modify({ createdAt: next.createdAt });
    }
    const type = await fileType(ctx, row, target);
    const numbers = await serverNumbers(ctx.db, type, row);
    const local = new Map([...numbers].map(([mine, server]) => [server, mine]));
    // A version that may still come down is waited for. One the cloud cannot hand out (refused, never finished) is not.
    const missing = [...said.keys()].filter((number) => !local.has(number));
    if (missing.length) {
      const root = await recordOf(ctx.db, type, target);
      const group = (await recordsTable(ctx.db).where("type").equals(type).toArray())
        .map((record) => dataOf(record) as (FileData & { versionNumber?: number | null }) | null)
        .filter((data) => data && (data.id === root?.id || data.versionOf === root?.id));
      for (const number of missing) {
        const data = group.find((d) => (d!.versionNumber ?? 1) === number);
        if (!data || (data.status === "READY" && data.scan === "CLEAN")) return false;
      }
    }
    for (const version of next.versions) {
      const theirs = said.get(numbers.get(version.version) ?? -1);
      if (!theirs) continue;
      if (theirs.at) version.at = Date.parse(theirs.at);
      if (typeof theirs.note === "string") version.note = theirs.note;
      if (typeof theirs.restoredFrom === "number") version.restoredFrom = local.get(theirs.restoredFrom) ?? theirs.restoredFrom;
    }
    await files(ctx.db).put(next);
  },
};

const folderKind: RecordKind = {
  kind: "FILE_FOLDER",
  tables: ["localFileFolders", "syncRecords"],
  shape: ["createdAt"],
  important: [],
  outbox: {},
  pristine: async () => true,
  keys: async (ctx) => spoken(ctx, folderKind, (await folders(ctx.db).toCollection().primaryKeys()) as string[]),
  key: (ctx, target) => ctx.serverId("PROJECT_FILE_FOLDER", target),
  target: (ctx, key) => ctx.localId("PROJECT_FILE_FOLDER", key),
  async read(ctx, { target, base }) {
    const row = await folders(ctx.db).get(target);
    if (!row) return agreedOnly(base);
    const createdAt = ownStamp(row.createdAt, (await known<{ createdAt?: string }>(ctx, "PROJECT_FILE_FOLDER", target))?.createdAt);
    return say(["createdAt"], base, createdAt ? { createdAt } : {}, [{ type: "PROJECT_FILE_FOLDER", localId: target }]);
  },
  async write(ctx, { target }, fields) {
    const row = await folders(ctx.db).get(target);
    if (!row) return false;
    if (typeof fields.createdAt === "string") await folders(ctx.db).put({ ...row, createdAt: Date.parse(fields.createdAt) });
  },
};

/** The library file another device attached to a Project task: linked here, and its copy is not shown beside it. */
async function writeCopy(ctx: AdapterCtx, taskId: string, copyId: string, fields: { fileId: string; attachedAt: string }): Promise<boolean> {
  const { db } = ctx;
  const known = await copyOf(db, copyId);
  if (known?.gone) return true;
  const fileId = (await ctx.localId("FILE", fields.fileId)).replace(CHILD, "$1");
  if (!(await db.table("projectTasks").get(taskId)) || !(await files(db).get(fileId))) return false;
  await saveCopy(db, copyId, { taskId, fileId, libraryId: fields.fileId });
  const id = `${taskId}:${fileId}`;
  if (!(await links(db).get(id))) await links(db).put({ id, taskId, fileId, attachedAt: Date.parse(fields.attachedAt) || ctx.now(), rev: 1 });
  await db.tombstones.delete(id);
  // The copy's bytes came down before this was known: the server holds them, and the library file is here.
  if (await files(db).get(copyId)) {
    await blobs(db).where("fileId").equals(copyId).delete();
    await links(db).where("fileId").equals(copyId).delete();
    await files(db).delete(copyId);
    await db.table("meta").delete(journalKey(copyId));
  }
  await planRecord(db, "PROJECT_FILE", copyId);
  return true;
}

/**
 * Who has a file on which task, and since when. A Personal task's link is FILE_LINK (slot: the file's server id); a
 * library file on a Project task is this record alone (slot: the copy's id, see file-copies.ts).
 */
const taskFileKind: RecordKind = {
  kind: "TASK_FILE",
  tables: ["localTaskFileLinks", "localFiles", "localFileBlobs", "projectTasks", "projectTaskTombstones", "tasks", "tombstones", "meta", "syncRecords", "syncIds"],
  list: true,
  important: [],
  outbox: {},
  pristine: async () => true,
  async keys(ctx) {
    const out: string[] = [];
    for (const [copyId, entry] of await allCopies(ctx.db))
      if (!entry.gone && (await recordOf(ctx.db, "PROJECT_FILE", copyId))?.rev && (await links(ctx.db).get(`${entry.taskId}:${entry.fileId}`))) out.push(`${entry.taskId}/${copyId}`);
    for (const link of await links(ctx.db).toArray()) {
      // A Project task's link (implied by its file, or a copy named above) has no FILE_LINK record to stamp.
      if (await ctx.db.table("projectTasks").get(link.taskId)) continue;
      // The slot is the file's server id: before the upload there is none, and a local id would never resolve elsewhere.
      if (!(await recordOf(ctx.db, "FILE", link.fileId))?.rev) continue;
      const slot = await ctx.serverId("FILE", link.fileId);
      if ((await taskFileKind.read(ctx, { target: link.taskId, slot, base: null }))?.fields) out.push(`${link.taskId}/${slot}`);
    }
    return out;
  },
  async key(ctx, target) {
    return ctx.serverId((await ctx.db.table("projectTasks").get(target)) ? "PROJECT_TASK" : "TASK", target);
  },
  async target(ctx, key) {
    const project = await ctx.localId("PROJECT_TASK", key);
    return (await ctx.db.table("projectTasks").get(project)) ? project : ctx.localId("TASK", key);
  },
  async read(ctx, { target, slot, base }) {
    const copy = await copyOf(ctx.db, slot);
    if (copy) {
      const link = copy.gone ? undefined : await links(ctx.db).get(`${copy.taskId}:${copy.fileId}`);
      const task = (await ctx.db.table("projectTasks").get(copy.taskId)) as { projectId: string } | undefined;
      if (!link || !task || !copy.libraryId) return base ? { fields: null } : null;
      return {
        fields: { fileId: copy.libraryId, projectId: await ctx.serverId("PROJECT", task.projectId), attachedAt: new Date(link.attachedAt).toISOString(), detached: false },
        requires: [{ type: "PROJECT_FILE", localId: slot }],
      };
    }
    // Told by another device; this one has not taken it in yet.
    if (base?.projectId) return { fields: base };
    const id = `${target}:${await ctx.localId("FILE", slot)}`;
    const link = await links(ctx.db).get(id);
    if (!link) return base ? { fields: null } : null;
    const attachedAt = ownStamp(link.attachedAt, (await known<{ attachedAt?: string }>(ctx, "FILE_LINK", id))?.attachedAt);
    if (!attachedAt) return agreedOnly(base);
    return { fields: { fileId: slot, projectId: null, attachedAt, detached: false }, requires: [{ type: "FILE_LINK", localId: id }] };
  },
  value: (fields) => ({ fileId: fields.fileId, projectId: fields.projectId ?? null, attachedAt: fields.attachedAt, detached: fields.detached ?? false }),
  async write(ctx, { target, slot }, fields) {
    if (fields.projectId) return writeCopy(ctx, target, slot, fields as { fileId: string; attachedAt: string });
    const link = await links(ctx.db).get(`${target}:${await ctx.localId("FILE", slot)}`);
    if (!link) return false;
    if (typeof fields.attachedAt === "string") await links(ctx.db).put({ ...link, attachedAt: Date.parse(fields.attachedAt) });
  },
  // A removed stamp changes nothing here: FILE_LINK says whether the file is attached.
  remove: async () => {},
};

export const fileKinds: readonly RecordKind[] = [fileKind, folderKind, taskFileKind];
