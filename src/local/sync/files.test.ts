/*
 * Unit checks of the files adapters. The server and the byte routes here are FAKES written for this file: they prove
 * the client's own logic (ordering, retries, what is stored when), NOT that the real backend behaves this way. The
 * shared test backend has no malware scanner and refuses every upload; see tooling/sync-live/files.live.ts.
 */
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openLocalDb, type LocalDb } from "../db";
import { createFileStore, sweepExpiredFileRemovals } from "../files/file-store";
import { createVoiceStore } from "../files/voice/voice-store";
import { encodeWav } from "../files/voice/wav";
import { createLocalRepositories } from "../repos/create";
import { makeRepoContext } from "../repos/shared/context";
import { assertAdapterContract } from "./adapter-contract";
import { createHttpFileBytes, type FileBytes } from "./adapters/file-bytes";
import { createFileAdapters } from "./adapters/files";
import { createSyncEngine } from "./engine";
import { createAdapterCtx } from "./ctx";
import { createSyncRegistry } from "./registry";
import { SyncHttpError, SyncNetworkError, type PullPage, type PushResult, type SyncTransport } from "./transport";
import type { ServerItem } from "./types";

let seq = 0;
const open = () => openLocalDb(`sync-files-${++seq}`);
const text = (content: string) => new File([content], "notes.txt", { type: "text/plain" });
const sha = async (blob: Blob) => createHash("sha256").update(Buffer.from(await blob.arrayBuffer())).digest("hex");

/** A minimal account: feeds as an append-only log, idempotent initiate, READY only after the bytes arrive. */
function fakeServer() {
  const feeds = new Map<string, ServerItem[]>([["", []]]);
  const current = new Map<string, ServerItem>();
  const scopes: { scopeId: string; projectId: string; status: string; epoch: string; mode: "READ_WRITE" }[] = [];
  const keys = new Map<string, string>();
  const content = new Map<string, Blob>();
  const calls: string[] = [];
  const fail = { initiate: 0, initiateLost: 0, completeAfterStore: 0, rejectComplete: 0, download: 0 };
  let clock = 0;

  const put = (scope: string, entity: string, id: string, data: Record<string, unknown> | null) => {
    const item: ServerItem = { entity, id, revision: (current.get(`${entity}|${id}`)?.revision ?? 0) + 1, deleted: data === null, data };
    current.set(`${entity}|${id}`, item);
    feeds.get(scope)!.push(item);
    return item;
  };
  const scopeOf = (projectId: string) => scopes.find((s) => s.projectId === projectId)!.scopeId;
  const dataOf = (entity: string, id: string) => current.get(`${entity}|${id}`)!.data as Record<string, unknown>;
  const at = () => new Date(1_700_000_000_000 + ++clock).toISOString();

  const newFile = (scope: string, entity: string, id: string, body: Record<string, unknown>, extra: object) =>
    put(scope, entity, id, {
      id, filename: body.filename, mimeType: body.mimeType, sha256: null, actualSize: null, status: "INITIATED", scan: "NONE",
      versionOf: null, createdAt: at(), ...extra,
    });
  const complete = async (scope: string, entity: string, id: string, blob: Blob | null) => {
    calls.push(`complete ${blob ? "bytes" : "check"} ${entity}`);
    const data = dataOf(entity, id);
    if (blob && fail.rejectComplete-- > 0) {
      put(scope, entity, id, { ...data, status: "REJECTED" });
      throw new SyncNetworkError();
    }
    if (data.status === "REJECTED") throw new SyncHttpError(409, "CONFLICT", undefined);
    if (!blob) {
      if (data.status !== "READY") throw new SyncHttpError(409, "CONFLICT", undefined);
    } else {
      if (data.status === "READY") throw new SyncHttpError(409, "CONFLICT", undefined);
      content.set(id, blob);
      put(scope, entity, id, { ...data, status: "READY", scan: "CLEAN", sha256: await sha(blob), actualSize: blob.size });
      if (fail.completeAfterStore-- > 0) throw new SyncNetworkError();
    }
    return { id, status: "READY" };
  };
  const initiate = (key: string, make: () => string) => {
    if (fail.initiate-- > 0) throw new SyncHttpError(403, "UNSCANNED_FILES_BLOCKED", undefined);
    const id = keys.get(key) ?? make();
    keys.set(key, id);
    if (fail.initiateLost-- > 0) throw new SyncNetworkError();
    const entry = [...current.values()].find((i) => i.id === id)!;
    return { id, status: (entry.data as { status: string }).status };
  };
  const download = (id: string) => {
    calls.push("download");
    if (fail.download-- > 0) throw new SyncNetworkError();
    return content.get(id)!;
  };

  const bytes: FileBytes = {
    initiate: async (_voice, body, key) => initiate(key, () => newFile("", "FILE", crypto.randomUUID(), body, {}).id),
    complete: (_voice, id, blob) => complete("", "FILE", id, blob),
    download: async (_voice, id) => download(id),
    initiateProject: async (projectId, body, key) =>
      initiate(key, () => newFile(scopeOf(projectId), "PROJECT_FILE", body.id as string, body, { projectId, target: body.target, folderId: body.folderId }).id),
    completeProject: (projectId, _target, id, blob) => complete(scopeOf(projectId), "PROJECT_FILE", id, blob),
    downloadProject: async (_projectId, _fileId, id) => download(id),
    projectFileRevision: async () => 1,
    initiateProjectVersion: async (projectId, _fileId, _revision, body, key) => initiate(key, () => newFile(scopeOf(projectId), "PROJECT_FILE", body.id as string, body, { projectId }).id),
  };

  function apply(op: Record<string, unknown> & { operation: string; body: Record<string, unknown> }): Partial<PushResult> {
    const { operation, body } = op;
    const id = (op.resourceId as string | undefined) ?? crypto.randomUUID();
    switch (operation) {
      case "TASK_CREATE":
        return { resource: put("", "TASK", id, { title: body.title, description: null, priority: "NONE", energy: null, context: null, parentTaskId: null, scheduledDate: null, plannedStartAt: null, dueAt: null, status: "TODO" }) };
      // A task's private record (its order and own creation instant).
      case "CLIENT_RECORD_PUT":
        return { resource: put("", "CLIENT_RECORD", id, { id, slot: "", ...body }) };
      case "CLIENT_RECORD_DELETE":
        return { resource: put("", "CLIENT_RECORD", id, null) };
      case "FILE_LINK_CREATE":
        return { resource: put("", "FILE_LINK", id, { id, taskId: body.taskId, fileId: body.fileId, attachedAt: at() }) };
      case "FILE_LINK_DELETE":
        return { resource: put("", "FILE_LINK", id, null) };
      case "FILE_RENAME":
        return { resource: put("", "FILE", id, { ...dataOf("FILE", id), filename: body.filename }) };
      case "FILE_VERSION_ADD": {
        const fileId = body.fileId as string;
        const group = [...current.values()].map((i) => i.data as Record<string, unknown> | null).filter((d) => d?.versionOf === id && d.id !== id);
        const top = Math.max(1, ...group.map((d) => d!.versionNumber as number));
        const added = put("", "FILE", fileId, { ...dataOf("FILE", fileId), versionOf: id, versionNumber: top + 1 });
        if (!added) throw new Error("fake server: version");
        return { resource: put("", "FILE", id, { ...dataOf("FILE", id), versionNumber: 1 }) };
      }
      case "FILE_DELETE":
        return { resource: put("", "FILE", id, null) };
      case "PROJECT_CREATE": {
        const scopeId = crypto.randomUUID();
        scopes.push({ scopeId, projectId: id, status: "ACTIVE", epoch: "p", mode: "READ_WRITE" });
        feeds.set(scopeId, []);
        const resource = put(scopeId, "PROJECT", id, { title: body.title, description: body.description ?? null, key: body.key, startDate: body.startDate, endDate: body.endDate, manualStatus: "PLANNED", state: "ACTIVE", color: body.color ?? null, statusNote: null });
        return { resource, scope: { scopeId, epoch: "p" } };
      }
      case "PROJECT_TASK_CREATE": {
        const scope = scopes[0]!;
        return { resource: put(scope.scopeId, "PROJECT_TASK", id, { projectId: scope.projectId, title: body.title, priority: body.priority, status: "OPEN", estimatedMinutes: null }) };
      }
      case "PROJECT_GOAL_CREATE":
        return { resource: put(scopes[0]!.scopeId, "PROJECT_GOAL", id, { id, projectId: scopes[0]!.projectId, status: "PLANNED", manualProgress: "0", ...body }) };
      case "PROJECT_DOCUMENT_CREATE":
        return { resource: put(scopes[0]!.scopeId, "PROJECT_DOCUMENT", id, { id, projectId: scopes[0]!.projectId, ...body }) };
      case "PROJECT_TASK_PATCH":
        return { resource: put(scopes[0]!.scopeId, "PROJECT_TASK", id, { ...dataOf("PROJECT_TASK", id), ...body }) };
      case "SECTION_CREATE":
        return { resource: put(scopes[0]!.scopeId, "SECTION", id, { id, projectId: scopes[0]!.projectId, ...body }) };
      case "PHASE_CREATE":
        // Sent by the Project adapter for the template's phases; echoed as the server stores it.
        return { resource: put(scopes[0]!.scopeId, "PHASE", id, { id, projectId: scopes[0]!.projectId, ...body }) };
      case "PROJECT_WORKFLOW_CREATE":
        return { resource: put(scopes[0]!.scopeId, "PROJECT_WORKFLOW", id, { id, scopeId: scopes[0]!.scopeId, name: body.name, definition: { states: body.states, edges: body.edges } }) };
      case "PROJECT_EXTRA_SET":
        return { resource: put(scopes[0]!.scopeId, "PROJECT_EXTRA", id, { id, projectId: scopes[0]!.projectId, ...body }) };
      case "PROJECT_FILE_RENAME":
        return { resource: put(scopeOf(body.projectId as string), "PROJECT_FILE", id, { ...dataOf("PROJECT_FILE", id), filename: body.filename }) };
      case "PROJECT_FILE_DELETE":
        put(scopeOf(body.projectId as string), "PROJECT_FILE", id, null);
        return { resource: null };
      default:
        throw new Error(`fake server: ${operation}`);
    }
  }

  const transport: SyncTransport = {
    status: async () => ({ epoch: "e", entities: [], operations: [] }),
    scopes: async () => scopes,
    async pull({ scope = "", cursor }) {
      const log = feeds.get(scope)!;
      const from = cursor ? Number(cursor) : 0;
      return { status: "ACTIVE", scopeId: scope || null, phase: cursor ? "INCREMENTAL" : "BOOTSTRAP", reset: !cursor, epoch: scope ? "p" : "e", cursor: String(log.length), hasMore: false, items: log.slice(from) } satisfies PullPage;
    },
    async push(raw) {
      const { operations } = JSON.parse(raw) as { operations: (Record<string, unknown> & { clientMutationId: string; operation: string; body: Record<string, unknown> })[] };
      return operations.map((op) => {
        calls.push(op.operation);
        return { clientMutationId: op.clientMutationId, status: "APPLIED", originalStatus: null, resultExpired: false, error: null, resource: null, ...apply(op) } as PushResult;
      });
    },
  };
  return { transport, bytes, calls, current, fail, files: (entity: string) => [...current.values()].filter((i) => i.entity === entity && !i.deleted) };
}

async function device(server: ReturnType<typeof fakeServer>) {
  const db = await open();
  const engine = createSyncEngine({
    db,
    registry: createSyncRegistry({ retentionPolicyVersion: async () => "v", files: server.bytes }),
    transport: server.transport,
    sessionAccountId: async () => "u",
  });
  return {
    db,
    engine,
    repos: createLocalRepositories(db),
    async on() {
      const preview = await engine.preview("u");
      await engine.enable({ accountId: "u", confirm: preview.action });
    },
    async run(times = 3) {
      for (let i = 0; i < times; i++) await engine.runOnce();
    },
  };
}
const rows = async (db: LocalDb, table: string) => (await db.table(table).toArray()) as Record<string, unknown>[];
/** Everything about a local file but this device's bookkeeping. */
const comparable = async (db: LocalDb) =>
  (await rows(db, "localFiles"))
    .map((f) => ({ id: f.id, ownerType: f.ownerType, ownerId: f.ownerId, folderId: f.folderId, name: f.name, mime: f.mime, sizeBytes: f.sizeBytes, sha256: f.sha256, version: f.version }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const waiting = async (d: Awaited<ReturnType<typeof device>>) => (await d.engine.status()).waiting.map((w) => `${w.record.split("|")[0]} ${w.reason}`).sort();

describe("personal task files and recordings (fake server)", () => {
  it("uploads once despite a lost response, links, and appears elsewhere only with its bytes", async () => {
    const server = fakeServer();
    const a = await device(server);
    const task = await a.repos.tasks.create({ title: "With a file" });
    await a.repos.taskFiles.upload(task.id, text("hello"));
    await a.on();
    server.fail.completeAfterStore = 1;
    await a.run(4);
    expect(server.files("FILE")).toHaveLength(1);
    expect(server.calls.filter((c) => c === "complete bytes FILE")).toHaveLength(1);
    expect(server.calls.filter((c) => c === "FILE_LINK_CREATE")).toHaveLength(1);
    expect(await waiting(a)).toEqual([]);

    const b = await device(server);
    server.fail.download = 1;
    await b.on();
    await b.run(1);
    // Known to exist, not downloaded: nothing that looks like a file, and it is listed.
    expect(await b.db.table("localFiles").count()).toBe(0);
    expect(await b.db.table("localTaskFileLinks").count()).toBe(0);
    expect(await waiting(b)).toEqual(["FILE not-downloaded", "FILE_LINK file-not-downloaded"]);

    await b.run();
    const [file] = await comparable(b.db);
    const [original] = await comparable(a.db);
    // Not carried: the local file id (A keeps its own) and therefore the link id.
    expect({ ...file, id: original!.id }).toEqual(original);
    const [link] = await rows(b.db, "localTaskFileLinks");
    expect(link).toMatchObject({ taskId: task.id, fileId: file!.id });
    expect(new TextDecoder().decode((await rows(b.db, "localFileBlobs"))[0]!.bytes as ArrayBuffer)).toBe("hello");
    expect(await waiting(b)).toEqual([]);
    expect(await b.db.outbox.count()).toBe(0);
    expect(await b.engine.listRecovery()).toEqual([]);

    // Delete on B after the Undo window: link and file leave the server, then A.
    await b.repos.taskFiles.remove(task.id, file!.id as string);
    await b.run(1);
    expect(server.files("FILE")).toHaveLength(1);
    await sweepExpiredFileRemovals(b.db, { ...makeRepoContext(), clock: () => Date.now() + 60_000 });
    await b.run();
    await a.run();
    expect(server.files("FILE")).toHaveLength(0);
    expect(server.files("FILE_LINK")).toHaveLength(0);
    expect(await a.db.table("localFiles").count()).toBe(0);
    expect(await a.db.table("localFileBlobs").count()).toBe(0);
    expect(await a.db.table("localTaskFileLinks").count()).toBe(0);
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });

  it("carries a recording's bytes and keeps them while the server refuses uploads", async () => {
    const server = fakeServer();
    const a = await device(server);
    const wav = new Blob([encodeWav(new Int16Array(16000), 16000) as BlobPart], { type: "audio/wav" });
    await createVoiceStore(a.db, makeRepoContext()).save({ blob: wav, durationMs: 1000, sampleRate: 16000 });
    server.fail.initiate = 2;
    await a.on();
    await a.run(2);
    expect(await waiting(a)).toEqual(["FILE upload-blocked:UNSCANNED_FILES_BLOCKED"]);
    expect(await a.db.table("localFileBlobs").count()).toBe(1);
    expect(server.files("FILE")).toHaveLength(0);

    await a.run();
    expect(await waiting(a)).toEqual([]);
    const b = await device(server);
    await b.on();
    await b.run();
    const [voice] = await rows(b.db, "localVoiceCaptures");
    expect(voice).toMatchObject({ durationMs: 1000, sampleRate: 16000 });
    expect((await createVoiceStore(b.db, makeRepoContext()).playbackBlob(voice!.id as string)).size).toBe(wav.size);
  });

  it("never deletes a blob the server has not confirmed", async () => {
    const db = await open();
    const repos = createLocalRepositories(db);
    const task = await repos.tasks.create({ title: "t" });
    const kept = await repos.taskFiles.upload(task.id, text("only here"));
    const [file] = createFileAdapters();
    await db.transaction("rw", [...file!.tables, "syncRecords", "syncIds"].map((n) => db.table(n)), () =>
      file!.remove({ db, now: Date.now, serverId: async (_t, id) => id, localId: async (_t, id) => id, rev: async () => 1 }, kept.fileId),
    );
    expect(await db.table("localFileBlobs").count()).toBe(1);
    expect(await db.table("localFiles").count()).toBe(1);
  });
});

describe("versions of a Personal file (fake server)", () => {
  const contents = async (d: Awaited<ReturnType<typeof device>>) => {
    const [file] = (await rows(d.db, "localFiles")) as { versions: { blobId: string; version: number }[] }[];
    const out: string[] = [];
    for (const v of file!.versions) out.push(new TextDecoder().decode(((await d.db.table("localFileBlobs").get(v.blobId)) as { bytes: ArrayBuffer }).bytes));
    return out;
  };

  // A downloaded file is known by the server's id there.
  const withoutIds = (list: { id: unknown }[]) => list.map(({ id: _id, ...rest }) => rest);

  it("uploads every version, adds them in order and brings all of them to a second device", async () => {
    const server = fakeServer();
    const a = await device(server);
    const task = await a.repos.tasks.create({ title: "With versions" });
    await a.repos.taskFiles.upload(task.id, text("one"));
    const fileId = String((await rows(a.db, "localFiles"))[0]!.id);
    const scope = { ownerType: "task" as const, ownerId: task.id };
    const store = createFileStore(a.db, makeRepoContext());
    await store.put({ scope, name: "notes.txt", blob: text("two"), asNewVersionOf: fileId });
    await a.on();
    server.fail.completeAfterStore = 1;
    await a.run(5);
    expect(await waiting(a)).toEqual([]);
    expect(server.files("FILE")).toHaveLength(2);
    expect(server.calls.filter((c) => c === "FILE_VERSION_ADD")).toHaveLength(1);
    expect((await a.engine.status()).differs).toEqual([]);

    const b = await device(server);
    await b.on();
    await b.run(4);
    expect(await contents(b)).toEqual(["two", "one"]);
    expect(withoutIds(await comparable(b.db))).toEqual(withoutIds(await comparable(a.db)));
    expect(await waiting(b)).toEqual([]);
    expect((await b.engine.status()).unapplied).toEqual([]);

    // A version added later on the second device reaches the first.
    await createFileStore(b.db, makeRepoContext()).put({ scope: { ownerType: "task", ownerId: String((await rows(b.db, "localFiles"))[0]!.ownerId) }, name: "notes.txt", blob: text("three"), asNewVersionOf: String((await rows(b.db, "localFiles"))[0]!.id) });
    await b.run(4);
    await a.run(4);
    expect(await contents(a)).toEqual(["three", "two", "one"]);
    expect(await contents(b)).toEqual(["three", "two", "one"]);
    expect(withoutIds(await comparable(a.db))).toEqual(withoutIds(await comparable(b.db)));
    expect(await waiting(a)).toEqual([]);
    expect(await waiting(b)).toEqual([]);
    expect(server.files("FILE")).toHaveLength(3);
    expect(server.calls.filter((c) => c === "FILE_VERSION_ADD")).toHaveLength(2);
  });

  it("keeps every version's bytes while one of them is not on the server", async () => {
    const server = fakeServer();
    const a = await device(server);
    const task = await a.repos.tasks.create({ title: "With versions" });
    await a.repos.taskFiles.upload(task.id, text("one"));
    const fileId = String((await rows(a.db, "localFiles"))[0]!.id);
    await a.on();
    await a.run(3);
    await createFileStore(a.db, makeRepoContext()).put({ scope: { ownerType: "task", ownerId: task.id }, name: "notes.txt", blob: text("two"), asNewVersionOf: fileId });
    server.fail.initiate = 100;
    await a.run(2);
    expect(await waiting(a)).not.toEqual([]);
    // The server's deletion of the file must not take the version only this device has.
    await createFileAdapters({ files: server.bytes })[0]!.remove(createAdapterCtx(a.db, Date.now), fileId);
    expect(await contents(a)).toEqual(["two", "one"]);
  });
});

describe("versions that collide (fake server)", () => {
  const versionsOf = async (d: Awaited<ReturnType<typeof device>>) => ((await rows(d.db, "localFiles")) as { sha256: string; versions: { sha256: string }[] }[])[0];
  const add = async (d: Awaited<ReturnType<typeof device>>, content: string) => {
    const file = (await rows(d.db, "localFiles"))[0]!;
    await createFileStore(d.db, makeRepoContext()).put({ scope: { ownerType: "task", ownerId: String(file.ownerId) }, name: "notes.txt", blob: text(content), asNewVersionOf: String(file.id) });
  };
  async function shared(server: ReturnType<typeof fakeServer>, versions: string[] = []) {
    const a = await device(server);
    const task = await a.repos.tasks.create({ title: "With versions" });
    await a.repos.taskFiles.upload(task.id, text("one"));
    for (const content of versions) await add(a, content);
    await a.on();
    await a.run(6);
    const b = await device(server);
    await b.on();
    await b.run(5);
    return { a, b };
  }

  it("sends a version again after the file changed under it", async () => {
    const server = fakeServer();
    const { a } = await shared(server);
    const push = server.transport.push.bind(server.transport);
    let stale = true;
    server.transport.push = async (raw) => {
      const { operations } = JSON.parse(raw) as { operations: { clientMutationId: string; operation: string; resourceId: string }[] };
      if (!stale || operations[0]!.operation !== "FILE_VERSION_ADD") return push(raw);
      stale = false;
      const item = server.current.get(`FILE|${operations[0]!.resourceId}`)!;
      item.revision += 1;
      return [{ clientMutationId: operations[0]!.clientMutationId, status: "CONFLICT", originalStatus: null, resultExpired: false, resource: null, error: { code: "STALE_REVISION", server: item, client: null } }];
    };
    await add(a, "two");
    await a.run(4);
    expect(server.calls.filter((c) => c === "FILE_VERSION_ADD")).toHaveLength(1);
    expect(await waiting(a)).toEqual([]);
  });

  it("names a version the server has not added, and keeps it when the file is deleted elsewhere", async () => {
    const server = fakeServer();
    const { a, b } = await shared(server);
    const push = server.transport.push.bind(server.transport);
    server.transport.push = async (raw) => {
      if (raw.includes("FILE_VERSION_ADD")) throw new SyncNetworkError();
      return push(raw);
    };
    await add(a, "two");
    await a.run(3);
    expect(await waiting(a)).toContain("FILE versions-not-synced");
    server.transport.push = push;
    await b.repos.taskFiles.remove(String((await rows(b.db, "localFiles"))[0]!.ownerId), String((await rows(b.db, "localFiles"))[0]!.id));
    await sweepExpiredFileRemovals(b.db, makeRepoContext({ clock: () => Date.now() + 60_000 }));
    await b.run(3);
    await createFileAdapters({ files: server.bytes })[0]!.remove(createAdapterCtx(a.db, Date.now), String((await rows(a.db, "localFiles"))[0]!.id));
    expect((await versionsOf(a))!.versions).toHaveLength(2);
  });

  it("a delete of a file with versions reaches the other device", async () => {
    const server = fakeServer();
    const { a, b } = await shared(server, ["two"]);
    expect((await versionsOf(b))!.versions).toHaveLength(2);
    const [file] = (await rows(a.db, "localFiles")) as { id: string; ownerId: string }[];
    await a.repos.taskFiles.remove(file!.ownerId, file!.id);
    await sweepExpiredFileRemovals(a.db, makeRepoContext({ clock: () => Date.now() + 60_000 }));
    await a.run(4);
    await b.run(4);
    expect(await rows(b.db, "localFiles")).toEqual([]);
  });

  it("two versions made offline end with the server's current one on both devices", async () => {
    const server = fakeServer();
    const { a, b } = await shared(server);
    await add(a, "from a");
    await add(b, "from b");
    await a.run(4);
    await b.run(5);
    await a.run(5);
    await b.run(3);
    expect((await versionsOf(a))!.sha256).toBe((await versionsOf(b))!.sha256);
    expect((await versionsOf(a))!.versions).toHaveLength(3);
    expect((await versionsOf(b))!.versions).toHaveLength(3);
    expect(await waiting(a)).toEqual([]);
    expect(await waiting(b)).toEqual([]);
  });
});

describe("uploads that go wrong (fake server)", () => {
  async function withTaskFile() {
    const server = fakeServer();
    const a = await device(server);
    const task = await a.repos.tasks.create({ title: "t" });
    const kept = await a.repos.taskFiles.upload(task.id, text("content"));
    await a.on();
    return { server, a, task, fileId: kept.fileId };
  }

  it("creates one server file when the initiate answer is lost and the retry is refused", async () => {
    const { server, a } = await withTaskFile();
    server.fail.initiateLost = 1;
    await a.run(1);
    server.fail.initiate = 1;
    await a.run(1);
    await a.run();
    expect(server.files("FILE")).toHaveLength(1);
    expect(await waiting(a)).toEqual([]);
    // The half-made server file seen by the pull was ours: no second local copy.
    expect(await a.db.table("localFiles").count()).toBe(1);
    expect(await a.db.table("localTaskFileLinks").count()).toBe(1);
    expect(server.files("FILE_LINK")).toHaveLength(1);
  });

  it("starts a new Project file when the server rejected the first upload", async () => {
    const server = fakeServer();
    const a = await device(server);
    const project = await a.repos.projectCreate.create({ name: "P", key: "REJ", template: "blank", startDate: "", endDate: "" });
    await a.repos.files.upload(project.id, { name: "p.txt", folderId: null, file: text("p") } as never);
    await a.on();
    server.fail.rejectComplete = 1;
    await a.run(6);
    expect(server.files("PROJECT_FILE").map((f) => (f.data as { status: string }).status).sort()).toEqual(["READY", "REJECTED"]);
    expect(await waiting(a)).toEqual([]);
    const b = await device(server);
    await b.on();
    await b.run();
    expect(await comparable(b.db)).toHaveLength(1);
  });

  it("takes a rename made while the upload was unfinished as an ordinary change", async () => {
    const { server, a, task, fileId } = await withTaskFile();
    server.fail.completeAfterStore = 1;
    await a.run(1);
    const row = (await a.db.table("localFiles").get(fileId))!;
    await a.db.table("localFiles").put({ ...row, name: "renamed.txt", versions: [{ ...row.versions[0], name: "renamed.txt" }] });
    await a.db.outbox.add({ opId: crypto.randomUUID(), entityType: "file", entityId: fileId, op: "update", payload: { id: fileId, ownerType: "task", ownerId: task.id }, status: "pending", createdAt: 1, attempts: 0 });
    await a.run();
    expect(await a.engine.listRecovery()).toEqual([]);
    expect((server.files("FILE")[0]!.data as { filename: string }).filename).toBe("renamed.txt");
  });

  it("sends a delete made while Sync was off, after the link is gone", async () => {
    const { server, a, task, fileId } = await withTaskFile();
    await a.run();
    await a.engine.disable();
    await a.repos.taskFiles.remove(task.id, fileId);
    await sweepExpiredFileRemovals(a.db, { ...makeRepoContext(), clock: () => Date.now() + 60_000 });
    await a.on();
    await a.run(4);
    expect(server.files("FILE_LINK")).toHaveLength(0);
    expect(server.files("FILE")).toHaveLength(0);
    expect(await waiting(a)).toEqual([]);
  });
});

describe("HTTP byte routes (request shapes only, no server)", () => {
  it("calls the personal, voice and project routes with the bytes and the idempotency key", async () => {
    const seen: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    const http = createHttpFileBytes({
      baseUrl: "http://s",
      fetch: async (input, init) => {
        seen.push({ url: String(input), method: init!.method!, headers: init!.headers as Record<string, string>, body: init!.body });
        const path = String(input);
        if (path.includes("download")) return new Response("abc");
        if (path.endsWith("x/complete")) return Response.json({ id: "x", status: "READY", download: { url: "/api/v1/files/voice/x/download?expires=1&signature=s" } });
        return Response.json({ id: "x", status: "INITIATED" });
      },
    });
    const blob = new Blob(["abc"]);
    await http.initiate(false, { filename: "a" }, "k1");
    await http.complete(false, "x", blob);
    await http.download(true, "x");
    await http.initiateProject("p", { id: "x" }, "k2");
    await http.completeProject("p", { kind: "TASK", id: "t" }, "x", null);
    await http.downloadProject("p", "x", "x");
    expect(seen.map((r) => `${r.method} ${r.url.replace("http://s/api/v1/", "")}`)).toEqual([
      "POST files/uploads",
      "POST files/x/complete",
      "POST files/voice/x/complete",
      "GET files/voice/x/download?expires=1&signature=s",
      "POST projects/p/files",
      "POST projects/p/content/TASK/t/files/x/complete",
      "GET projects/p/files/x/versions/x/download",
    ]);
    expect(seen[0]!.headers).toMatchObject({ "Idempotency-Key": "k1", "Content-Type": "application/json" });
    expect(seen[1]!.headers["Content-Type"]).toBe("application/octet-stream");
    expect(seen[1]!.body).toBe(blob);
    expect(seen[5]!.body).toBe("{}");
  });
});

describe("files whose task is gone", () => {
  it("are not treated as Personal files (a project task purged on revoked access)", async () => {
    const server = fakeServer();
    const a = await device(server);
    const project = await a.repos.projectCreate.create({ name: "P", key: "GONE", template: "blank", startDate: "", endDate: "" });
    const phase = (await rows(a.db, "projectPhases"))[0]!.id as string;
    const task = await a.repos.projectTasks.create(project.id, { title: "Task", phaseId: phase });
    await a.repos.taskFiles.upload(task.id, text("project content"));
    for (const table of ["projectTasks", "tasks", "projects"]) await a.db.table(table).clear();
    await a.on();
    await a.run();
    expect(server.files("FILE")).toHaveLength(0);
    expect(await a.db.table("localFileBlobs").count()).toBe(1);
  });
});

describe("individual Project files (fake server)", () => {
  it("uploads library and task files once, downloads them elsewhere, renames and deletes", async () => {
    const server = fakeServer();
    const a = await device(server);
    const project = await a.repos.projectCreate.create({ name: "P", key: "FAKE", template: "blank", startDate: "", endDate: "" });
    const phase = (await rows(a.db, "projectPhases"))[0]!.id as string;
    const task = await a.repos.projectTasks.create(project.id, { title: "Task", phaseId: phase });
    await a.repos.files.upload(project.id, { name: "library.txt", folderId: null, file: text("library") } as never);
    await a.repos.taskFiles.upload(task.id, text("attached"));
    await a.on();
    server.fail.completeAfterStore = 1;
    await a.run(5);
    expect(server.files("PROJECT_FILE")).toHaveLength(2);
    expect(server.calls.filter((c) => c === "complete bytes PROJECT_FILE")).toHaveLength(2);
    expect(server.calls.filter((c) => c === "FILE_LINK_CREATE")).toEqual([]);
    expect(await waiting(a)).toEqual([]);
    // Nothing about the Project task's attached file stays pending.
    expect((await a.engine.runOnce()).state).toBe("synced");

    const b = await device(server);
    await b.on();
    await b.run();
    expect(await comparable(b.db)).toEqual(await comparable(a.db));
    expect(await rows(b.db, "localTaskFileLinks")).toMatchObject([{ taskId: task.id }]);
    expect(await waiting(b)).toEqual([]);

    const library = (await comparable(b.db)).find((f) => f.name === "library.txt")!;
    await b.repos.files.renameFile!(project.id, library.id as string, "renamed.txt");
    await b.run();
    await a.run();
    expect((await comparable(a.db)).map((f) => f.name).sort()).toEqual(["notes.txt", "renamed.txt"]);

    await b.repos.files.remove(project.id, library.id as string);
    await sweepExpiredFileRemovals(b.db, { ...makeRepoContext(), clock: () => Date.now() + 60_000 });
    await b.run();
    await a.run();
    expect(server.calls.filter((c) => c === "PROJECT_FILE_DELETE")).toHaveLength(1);
    expect((await comparable(a.db)).map((f) => f.name)).toEqual(["notes.txt"]);
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });
});

describe("files of a goal and of a document (fake server)", () => {
  it("wait for their record, upload under it and keep it on a second device", async () => {
    const server = fakeServer();
    const a = await device(server);
    const project = await a.repos.projectCreate.create({ name: "P", key: "GOAL", template: "blank", startDate: "", endDate: "" });
    const goal = await a.repos.projectGoals.create(project.id, { title: "G", horizon: "SHORT_TERM", description: "", milestoneId: null });
    const doc = await a.repos.projectWork.createDocument!(project.id, { title: "D", body: "b" });
    expect(a.repos.files.recordTargets).toBe(true);
    await a.repos.files.upload(project.id, { name: "goal.txt", sizeBytes: 4, folderId: null, file: text("goal"), target: { kind: "GOAL", id: goal.id } });
    await a.repos.files.upload(project.id, { name: "doc.txt", sizeBytes: 3, folderId: null, file: text("doc"), target: { kind: "DOCUMENT", id: doc.id } });
    await expect(a.repos.files.upload(project.id, { name: "x.txt", sizeBytes: 1, folderId: null, file: text("x"), target: { kind: "GOAL", id: doc.id } })).rejects.toMatchObject({ code: "not-found" });
    await a.on();
    await a.run(6);

    const sent = server.files("PROJECT_FILE").map((i) => i.data as { filename: string; target: unknown }).sort((x, y) => x.filename.localeCompare(y.filename));
    expect(sent).toMatchObject([
      { filename: "doc.txt", target: { kind: "DOCUMENT", id: server.files("PROJECT_DOCUMENT")[0]!.id } },
      { filename: "goal.txt", target: { kind: "GOAL", id: server.files("PROJECT_GOAL")[0]!.id } },
    ]);
    expect((await a.engine.runOnce()).state).toBe("synced");

    const b = await device(server);
    await b.on();
    await b.run();
    const listed = (await b.repos.files.list(project.id)).files.map((f) => [f.name, f.target]).sort();
    expect(listed).toEqual([["doc.txt", { kind: "DOCUMENT", id: doc.id }], ["goal.txt", { kind: "GOAL", id: goal.id }]]);
    expect(await a.engine.listRecovery()).toEqual([]);
    expect(await b.engine.listRecovery()).toEqual([]);
  });

  it("go to the library when their document was deleted before the upload", async () => {
    const server = fakeServer();
    const a = await device(server);
    const project = await a.repos.projectCreate.create({ name: "P", key: "GONE", template: "blank", startDate: "", endDate: "" });
    const doc = await a.repos.projectWork.createDocument!(project.id, { title: "D", body: "b" });
    await a.repos.files.upload(project.id, { name: "doc.txt", sizeBytes: 3, folderId: null, file: text("doc"), target: { kind: "DOCUMENT", id: doc.id } });
    await a.repos.projectWork.retireDocument!(project.id, doc.id, doc.revision);
    await a.on();
    await a.run(6);
    expect(server.files("PROJECT_FILE").map((i) => i.data)).toMatchObject([{ filename: "doc.txt", target: { kind: "PROJECT" } }]);
    expect((await a.engine.runOnce()).state).toBe("synced");
  });
});

describe("files adapter contract", () => {
  it("passes for all four adapters", async () => {
    const db = await open();
    const repos = createLocalRepositories(db);
    const project = await repos.projectCreate.create({ name: "P", key: "CONT", template: "kanban", startDate: "", endDate: "" });
    const task = await repos.tasks.create({ title: "t" });
    await repos.taskFiles.upload(task.id, text("task"));
    const folder = await repos.files.createFolder(project.id, "Docs");
    await repos.files.upload(project.id, { name: "p.txt", folderId: folder.id, file: text("p") } as never);
    const [file, link, folders, projectFile] = createFileAdapters();
    const base = { attachedAt: new Date(0).toISOString(), createdAt: new Date(0).toISOString(), projectId: project.id };
    await assertAdapterContract(db, file!, (fields, id) => ({ id, ...fields }));
    await assertAdapterContract(db, link!, (fields, id) => ({ id, ...base, ...fields }));
    await assertAdapterContract(db, folders!, (fields, id) => ({ id, ...base, title: fields.name }));
    await assertAdapterContract(db, projectFile!, (fields, id) => ({ id, ...base, ...fields }));
  });
});

describe("one cycle", () => {
  async function withFiles(count: number) {
    const server = fakeServer();
    const a = await device(server);
    const project = await a.repos.projectCreate.create({ name: "Files", key: "FIL", template: "kanban", startDate: "", endDate: "" });
    for (let i = 0; i < count; i++) await a.repos.files.upload(project.id, { name: `f${i}.txt`, folderId: null, file: new File([`content ${i}`], `f${i}.txt`, { type: "text/plain" }) } as never);
    await a.on();
    return { server, a };
  }

  it("takes a new Project and more files than go at a time all the way, without waiting for later cycles", async () => {
    const { server, a } = await withFiles(6);
    expect((await a.engine.runOnce()).state).toBe("synced");
    expect(server.files("PROJECT_FILE").filter((f) => (f.data as { status: string }).status === "READY")).toHaveLength(6);
  });

  it("stops and says how long to wait when an upload is rate limited, and does not go round again", async () => {
    const { server, a } = await withFiles(2);
    let asked = 0;
    server.bytes.initiateProject = async () => {
      asked += 1;
      throw new SyncHttpError(429, "RATE_LIMITED", 17);
    };
    expect(await a.engine.runOnce()).toMatchObject({ state: "backoff", reason: "rate-limited", retryAfterSeconds: 17 });
    expect(asked).toBe(1);
  });

  it("tries a failed upload once in a cycle while others keep moving", async () => {
    const { server, a } = await withFiles(6);
    const send = server.bytes.initiateProject;
    let refused = 0;
    server.bytes.initiateProject = async (projectId, body, key) => {
      if (body.filename !== "f0.txt") return send(projectId, body, key);
      refused += 1;
      throw new SyncHttpError(422, "CONFLICT", undefined);
    };
    await a.engine.runOnce();
    expect(refused).toBe(1);
    expect(server.files("PROJECT_FILE")).toHaveLength(5);
  });

  it("asks anew before a new personal file, so none is made under another account", async () => {
    const server = fakeServer();
    const db = await open();
    let account = "u";
    let made = 0;
    const send = server.bytes.initiate;
    server.bytes.initiate = async (voice, body, key) => {
      made += 1;
      // Signed in elsewhere in a way the stamp did not see (an older page, no storage).
      account = "u2";
      return send(voice, body, key);
    };
    const engine = createSyncEngine({ db, registry: createSyncRegistry({ retentionPolicyVersion: async () => "v", files: server.bytes }), transport: server.transport, sessionAccountId: async () => account, sessionStamp: () => "unchanged" });
    for (const n of [1, 2]) await createVoiceStore(db, makeRepoContext()).save({ blob: new Blob([encodeWav(new Int16Array(n * 8000), 16000) as BlobPart], { type: "audio/wav" }), durationMs: n * 500, sampleRate: 16000 });
    await engine.enable({ accountId: "u", confirm: (await engine.preview("u")).action });
    expect(await engine.runOnce()).toMatchObject({ state: "paused", reason: "account" });
    expect(made).toBe(1);
  });

  it.each(["not found", "wrong bytes"])("asks once for a download that fails (%s) while the other files keep arriving", async (how) => {
    const { server, a } = await withFiles(12);
    await a.run();
    const bad = server.files("PROJECT_FILE").find((f) => (f.data as { filename: string }).filename === "f0.txt")!.id;
    const fetch = server.bytes.downloadProject;
    let asked = 0;
    server.bytes.downloadProject = async (projectId, fileId, id) => {
      if (id !== bad) return fetch(projectId, fileId, id);
      asked += 1;
      if (how === "not found") throw new SyncHttpError(404, "NOT_FOUND", undefined);
      return new Blob(["other"]);
    };
    const b = await device(server);
    await b.on();
    await b.engine.runOnce();
    expect(asked).toBe(1);
    expect(await rows(b.db, "localFiles")).toHaveLength(11);
  });
});
