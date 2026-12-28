/*
 * File and voice bytes through the real Backend with a real ClamAV. Needs a second server started with
 * SYNC_LIVE_SCANNER=clamav and SYNC_LIVE_WITH_SCANNER=1 for this run; skipped otherwise (files.live.ts covers the
 * server that refuses uploads).
 */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, ORIGIN, type Device } from "./device"; // first: it installs IndexedDB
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
});
