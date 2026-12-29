/*
 * File and voice bytes through the real Backend with a real ClamAV. Needs a second server started with
 * SYNC_LIVE_SCANNER=clamav and SYNC_LIVE_WITH_SCANNER=1 for this run; skipped otherwise (files.live.ts covers the
 * server that refuses uploads).
 */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, ORIGIN, rest, type Device } from "./device"; // first: it installs IndexedDB
import { createFileStore } from "@/local/files/file-store";
import { createVoiceStore } from "@/local/files/voice/voice-store";
import { encodeWav } from "@/local/files/voice/wav";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createHttpFileBytes } from "@/local/sync/adapters/file-bytes";
import { createSyncEngine } from "@/local/sync/engine";
import { createSyncRegistry } from "@/local/sync/registry";
import { createHttpTransport } from "@/local/sync/transport";

const API = `http://127.0.0.1:${process.env.SYNC_LIVE_PORT}`;
// Harmless marker that only the test clamd flags (db/planexa-test.ndb: Planexa.Test.Marker). Not EICAR: the
// desktop antivirus removes an EICAR upload from disk before the server's scanner ever reads it.
const INFECTED = "PLANEXA-HARMLESS-SCANNER-TEST-MARKER-7f3a";

function withFiles(device: Device) {
  const cookieFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: device.state.account.cookie } });
  return createSyncEngine({
    db: device.db,
    registry: createSyncRegistry({ retentionPolicyVersion: async () => "synthetic-p18-project", files: createHttpFileBytes({ baseUrl: API, fetch: cookieFetch }) }),
    transport: createHttpTransport({ baseUrl: API, fetch: cookieFetch }),
    sessionAccountId: async () => device.state.account.id,
  });
}
const turnOn = async (device: Device) => {
  const engine = withFiles(device);
  const preview = await engine.preview(device.state.account.id);
  await engine.enable({ accountId: device.state.account.id, confirm: preview.action });
  return engine;
};
/** Stored bytes of a device, as text per blob, sorted. */
const contents = async (device: Device) =>
  (await Promise.all(((await device.db.table("localFileBlobs").toArray()) as { bytes: Blob | ArrayBuffer }[]).map(async (row) =>
    Buffer.from(row.bytes instanceof Blob ? await row.bytes.arrayBuffer() : row.bytes).toString("base64")))).sort();

describe.skipIf(!process.env.SYNC_LIVE_WITH_SCANNER)("file bytes with a real scanner", () => {
  it("moves a task file, a project file and a voice recording to a second device unchanged", { timeout: 300_000 }, async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const made = await a.repos.projectCreate.create({ name: "Scanned", key: "SCND", template: "kanban", startDate: "", endDate: "" });
    await a.repos.files.upload(made.id, { name: "plan.txt", file: new File(["project bytes"], "plan.txt", { type: "text/plain" }) } as never);
    const task = await a.repos.tasks.create({ title: "Has a file" });
    await a.repos.taskFiles.upload(task.id, new File(["task bytes"], "notes.txt", { type: "text/plain" }));
    await createVoiceStore(a.db, makeRepoContext()).save({ blob: new Blob([encodeWav(new Int16Array(16000), 16000) as BlobPart], { type: "audio/wav" }), durationMs: 1000, sampleRate: 16000 });
    const sent = await contents(a);
    expect(sent).toHaveLength(3);

    const engineA = await turnOn(a);
    let state = "";
    for (let cycle = 0; cycle < 4 && state !== "synced"; cycle++) state = (await engineA.runOnce()).state;
    const status = await engineA.status();
    expect({ state, waiting: status.waiting, refused: status.refused }).toEqual({ state: "synced", waiting: [], refused: [] });

    const b = await createDevice(account);
    const engineB = await turnOn(b);
    for (let cycle = 0; cycle < 3; cycle++) await engineB.runOnce();
    expect(await contents(b)).toEqual(sent);
  });

  /** Runs until the device says synced (or the cycles run out) and returns what is left. */
  const drain = async (engine: ReturnType<typeof withFiles>) => {
    let state = "";
    for (let cycle = 0; cycle < 6; cycle++) state = (await engine.runOnce()).state;
    const status = await engine.status();
    return { state, waiting: status.waiting, refused: status.refused, unapplied: status.unapplied };
  };
  const DONE = { state: "synced", waiting: [], refused: [], unapplied: [] };
  const versionsOf = async (device: Device) => {
    const out: string[] = [];
    const [file] = (await device.db.table("localFiles").toArray()) as { versions: { blobId: string; version: number }[] }[];
    for (const v of file?.versions ?? []) {
      const row = (await device.db.table("localFileBlobs").get(v.blobId)) as { bytes: Blob | ArrayBuffer };
      out.push(`${v.version}:${Buffer.from(row.bytes instanceof Blob ? await row.bytes.arrayBuffer() : row.bytes).toString()}`);
    }
    return out;
  };
  const txt = (content: string) => new File([content], "notes.txt", { type: "text/plain" });

  it("brings every version of a Personal file to a second device, and a version added there back", { timeout: 300_000 }, async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Versions" });
    await a.repos.taskFiles.upload(task.id, txt("version one"));
    const store = createFileStore(a.db, makeRepoContext());
    const scope = { ownerType: "task" as const, ownerId: task.id };
    const fileId = String(((await a.db.table("localFiles").toArray()) as { id: string }[])[0]!.id);
    await store.put({ scope, name: "notes.txt", blob: txt("version two"), asNewVersionOf: fileId });
    const engineA = await turnOn(a);
    expect(await drain(engineA)).toEqual(DONE);
    await store.put({ scope, name: "notes.txt", blob: txt("version three"), asNewVersionOf: fileId });
    expect(await drain(engineA)).toEqual(DONE);

    const b = await createDevice(account);
    const engineB = await turnOn(b);
    expect(await drain(engineB)).toEqual(DONE);
    expect(await versionsOf(b)).toEqual(["3:version three", "2:version two", "1:version one"]);

    const [there] = (await b.db.table("localFiles").toArray()) as { id: string; ownerId: string }[];
    await createFileStore(b.db, makeRepoContext()).put({ scope: { ownerType: "task", ownerId: there!.ownerId }, name: "notes.txt", blob: txt("version four"), asNewVersionOf: there!.id });
    expect(await drain(engineB)).toEqual(DONE);
    expect(await drain(engineA)).toEqual(DONE);
    expect(await versionsOf(a)).toEqual(["4:version four", "3:version three", "2:version two", "1:version one"]);
  });

  it("attaches a library file to a Project task, shows it once on a second device and takes it off again", { timeout: 300_000 }, async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const made = await a.repos.projectCreate.create({ name: "Attach", key: "ATCH", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.repos.milestones.listPhases(made.id))[0]!;
    const work = await a.repos.projectTasks.create(made.id, { title: "Gets a file", phaseId: phase.id });
    const own = await a.repos.tasks.create({ title: "Library" });
    await a.repos.taskFiles.upload(own.id, txt("library bytes"));
    const fileId = String(((await a.db.table("localFiles").toArray()) as { id: string }[])[0]!.id);
    await createFileStore(a.db, makeRepoContext()).attach({ ownerType: "task", ownerId: own.id }, work.id, fileId);

    const engineA = await turnOn(a);
    expect(await drain(engineA)).toEqual(DONE);
    const onServer = async () =>
      ((await rest(account, "GET", `projects/${made.id}/content/TASK/${work.id}/files?limit=50`)) as unknown as { items: { filename: string; status?: string }[] }).items.filter((f) => f.status !== "DELETED");
    expect(await onServer()).toHaveLength(1);

    const b = await createDevice(account);
    const engineB = await turnOn(b);
    expect(await drain(engineB)).toEqual(DONE);
    const linksOf = async (device: Device) => ((await device.db.table("localTaskFileLinks").toArray()) as { taskId: string }[]).filter((l) => l.taskId === work.id);
    expect(await b.db.table("localFiles").count()).toBe(1);
    expect(await linksOf(b)).toHaveLength(1);

    const [there] = (await b.db.table("localFiles").toArray()) as { id: string; ownerId: string }[];
    await createFileStore(b.db, makeRepoContext()).detach({ ownerType: "task", ownerId: there!.ownerId }, work.id, there!.id);
    expect(await drain(engineB)).toEqual(DONE);
    expect(await onServer()).toHaveLength(0);
    expect(await drain(engineA)).toEqual(DONE);
    expect(await linksOf(a)).toHaveLength(0);
    // The library file itself stays on both.
    expect(await a.db.table("localFiles").count()).toBe(1);
    expect(await b.db.table("localFiles").count()).toBe(1);
  });

  it("never reports an infected file as synced and never hands it to another device", { timeout: 300_000 }, async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Infected" });
    await a.repos.taskFiles.upload(task.id, new File([INFECTED], "infected.txt", { type: "text/plain" }));

    const engineA = await turnOn(a);
    let state = "";
    for (let cycle = 0; cycle < 3; cycle++) state = (await engineA.runOnce()).state;
    expect(state).not.toBe("synced");
    const status = await engineA.status();
    // The server answers a failed scan like any invalid upload (400): refused for good, not a transient failure.
    expect(status.waiting.map((w) => w.reason)).toContain("upload-blocked:BAD_REQUEST");
    expect(await a.db.table("localFileBlobs").count()).toBe(1);

    const b = await createDevice(account);
    const engineB = await turnOn(b);
    for (let cycle = 0; cycle < 3; cycle++) await engineB.runOnce();
    expect(await b.db.table("localFileBlobs").count()).toBe(0);
  });

  it("links a library file of a Project to a task, takes a task's own file off, on both devices", { timeout: 300_000 }, async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "Links", key: "LNK", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.repos.milestones.listPhases(project.id))[0]!;
    const task = await a.repos.projectTasks.create(project.id, { title: "with files", phaseId: phase.id });
    const own = await createFileStore(a.db, makeRepoContext()).put({ scope: { ownerType: "task", ownerId: task.id }, name: "own.txt", blob: new Blob(["own bytes"], { type: "text/plain" }), attachToTaskId: task.id } as never);
    const library = await createFileStore(a.db, makeRepoContext()).put({ scope: { ownerType: "project", ownerId: project.id }, name: "lib.txt", blob: new Blob(["library bytes"], { type: "text/plain" }) } as never);
    const engineA = await turnOn(a);
    expect(await drain(engineA)).toEqual(DONE);
    const b = await createDevice(account);
    const engineB = await turnOn(b);
    expect(await drain(engineB)).toEqual(DONE);

    const linked = async (device: Device) => ((await device.db.table("localTaskFileLinks").toArray()) as { fileId: string }[]).map((l) => l.fileId).sort();
    await a.db.table("localTaskFileLinks").put({ id: `${task.id}:${library.id}`, taskId: task.id, fileId: library.id, attachedAt: Date.now(), rev: 1 });
    await a.db.table("localTaskFileLinks").delete(`${task.id}:${own.id}`);
    await a.db.tombstones.put({ id: `${task.id}:${own.id}`, entityType: "task-file-link", rev: 1, updatedAt: Date.now() });
    await a.db.table("outbox").add({ opId: crypto.randomUUID(), entityType: "task-file-link", entityId: `${task.id}:${own.id}`, op: "delete", payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 } as never);
    expect(await drain(engineA)).toEqual(DONE);
    expect(await drain(engineB)).toEqual(DONE);
    expect(await linked(a)).toEqual([library.id]);
    expect(await linked(b)).toEqual([library.id]);
    // The file taken off is still there.
    expect(await b.db.table("localFiles").count()).toBe(2);
  });
});
