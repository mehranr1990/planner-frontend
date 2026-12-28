/*
 * Files domain against the real backend. That backend runs with MALWARE_SCANNER disabled, so it refuses every upload
 * and download (403 UNSCANNED_FILES_BLOCKED): no FILE, FILE_LINK or PROJECT_FILE can exist on it. Proven here:
 * PROJECT_FILE_FOLDER end to end, and what the other three do while uploads are refused. NOT proven here: a successful
 * upload, download, or any command on a server file.
 */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, ORIGIN, rest, type Account, type Device } from "./device"; // first: it installs IndexedDB
import { createVoiceStore } from "@/local/files/voice/voice-store";
import { encodeWav } from "@/local/files/voice/wav";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createHttpFileBytes } from "@/local/sync/adapters/file-bytes";
import { createSyncEngine } from "@/local/sync/engine";
import { createSyncRegistry } from "@/local/sync/registry";
import { createHttpTransport } from "@/local/sync/transport";

const API = `http://127.0.0.1:${process.env.SYNC_LIVE_PORT}`;
const project = (key: string) => ({ name: "Files project", key, template: "kanban" as const, startDate: "", endDate: "" });
const text = (content: string) => new File([content], "notes.txt", { type: "text/plain" });

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 2; round++) for (const device of devices) await device.run();
};
const UNCARRIED_FOLDER = ["rev", "createdAt", "updatedAt"];
const folderRows = async (device: Device) =>
  ((await device.db.table("localFileFolders").toArray()) as Record<string, unknown>[])
    .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !UNCARRIED_FOLDER.includes(key)).sort()))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const serverFolders = async (account: Account, projectId: string) =>
  ((await rest(account, "GET", `projects/${projectId}/file-folders?limit=100`)) as unknown as { items: { id: string; title: string; archivedAt: string | null }[] }).items
    .filter((f) => !f.archivedAt)
    .map((f) => f.title)
    .sort();

/** Two devices with the same synced project. */
async function pair(key: string) {
  const account = await createAccount();
  const a = await createDevice(account);
  const b = await createDevice(account);
  const made = await a.repos.projectCreate.create(project(key));
  await a.turnOn();
  await a.run();
  await b.turnOn();
  await b.run();
  return { account, a, b, projectId: made.id };
}

const clean = async (...devices: Device[]) => {
  for (const device of devices) {
    expect(await device.engine.listRecovery()).toEqual([]);
    expect((await device.engine.status()).refused).toEqual([]);
  }
};

/** Folder changes made while Sync was on and still not acknowledged. */
const unsent = async (device: Device) => {
  const link = (await device.db.table("syncState").get("link")) as { watermark: number };
  return (await device.db.outbox.where(":id").above(link.watermark).toArray()).filter((o) => o.entityType === "file-folder").map((o) => o.op);
};

describe("Project file folders against the real server", () => {
  it("uploads pre-existing folders, creates once despite a lost response, renames and deletes on both devices", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const made = await a.repos.projectCreate.create(project("FOLD"));
    const early = await a.repos.files.createFolder(made.id, "Made before sync");
    await a.turnOn();
    expect((await a.run()).state).toBe("synced");
    expect(await serverFolders(account, made.id)).toEqual(["Made before sync"]);

    const lost = await a.repos.files.createFolder(made.id, "Lost response");
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    a.restart();
    expect((await a.run()).state).toBe("synced");
    expect(await serverFolders(account, made.id)).toEqual(["Lost response", "Made before sync"]);

    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    expect(await folderRows(b)).toEqual(await folderRows(a));
    expect(await b.db.outbox.count()).toBe(0);

    await b.repos.files.renameFolder(made.id, early.id, "Renamed on B");
    await settle(b, a);
    expect(await folderRows(a)).toEqual(await folderRows(b));

    await a.repos.files.removeFolder(made.id, lost.id);
    a.state.fault = "drop-push-response";
    expect((await a.run()).state).toBe("offline");
    await a.run();
    await settle(a, b);
    expect(await serverFolders(account, made.id)).toEqual(["Renamed on B"]);
    expect((await folderRows(b)).map((f) => f.name)).toEqual(["Renamed on B"]);
    expect(await folderRows(a)).toEqual(await folderRows(b));
    await clean(a, b);
    expect((await a.engine.status()).waiting).toEqual([]);
    expect(await unsent(a)).toEqual([]);
  });

  it("deletes one folder and creates another in the same cycle without a false refusal or a lost row", async () => {
    const { account, a, b, projectId } = await pair("SAME");
    const old = await a.repos.files.createFolder(projectId, "Old");
    await settle(a, b);
    await a.repos.files.removeFolder(projectId, old.id);
    await a.repos.files.createFolder(projectId, "New");
    await a.run();
    expect((await folderRows(a)).map((f) => f.name)).toEqual(["New"]);
    await settle(a, b);
    expect(await serverFolders(account, projectId)).toEqual(["New"]);
    expect((await folderRows(a)).map((f) => f.name)).toEqual(["New"]);
    expect(await folderRows(b)).toEqual(await folderRows(a));
    await clean(a, b);
    expect(await unsent(a)).toEqual([]);
  });

  it("keeps a waiting file in its new folder when another folder is deleted in the same cycle", async () => {
    const { a, projectId } = await pair("MOVE");
    const old = await a.repos.files.createFolder(projectId, "Old");
    await a.run();
    const fresh = await a.repos.files.createFolder(projectId, "New");
    await a.repos.files.upload(projectId, { name: "kept.txt", folderId: fresh.id, file: text("x") } as never);
    await a.repos.files.removeFolder(projectId, old.id);
    await a.run();
    await a.run();
    expect((await a.db.table("localFiles").toArray()).map((f) => f.folderId)).toEqual([fresh.id]);
    expect((await folderRows(a)).map((f) => f.name)).toEqual(["New"]);
    await clean(a);
  });

  it("first upload of an archived project keeps its folders", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const made = await a.repos.projectCreate.create(project("ARCH"));
    await a.repos.files.createFolder(made.id, "In archive");
    await a.repos.settings.archive(made.id);
    await a.turnOn();
    await a.run();
    await a.run();
    await clean(a);
    expect((await folderRows(a)).map((f) => f.name)).toEqual(["In archive"]);
  });

  it("keeps both names of a two-sided rename for the person to decide", async () => {
    const { account, a, b, projectId } = await pair("BOTH");
    const made = await a.repos.files.createFolder(projectId, "Start");
    await settle(a, b);
    await a.repos.files.renameFolder(projectId, made.id, "From A");
    await b.repos.files.renameFolder(projectId, made.id, "From B");
    await a.run();
    await b.run();
    expect((await folderRows(b))[0]!.name).toBe("From B");
    const [entry] = await b.engine.listRecovery();
    expect(entry).toMatchObject({ kind: "conflict", local: { name: "From B" }, remote: { name: "From A" } });
    await b.engine.resolve(entry!.id, "mine");
    await settle(b, a);
    expect(await serverFolders(account, projectId)).toEqual(["From B"]);
    expect((await folderRows(a))[0]!.name).toBe("From B");
  });
});

/** An engine with the byte transport wired (the shared device helper has none). */
function withFiles(device: Device) {
  const requests: string[] = [];
  const cookieFetch: typeof fetch = async (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${String(input).replace(`${API}/api/v1/`, "")}`);
    return fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: device.state.account.cookie } });
  };
  const engine = createSyncEngine({
    db: device.db,
    registry: createSyncRegistry({ retentionPolicyVersion: async () => "synthetic-p18-project", files: createHttpFileBytes({ baseUrl: API, fetch: cookieFetch }) }),
    transport: createHttpTransport({ baseUrl: API, fetch: cookieFetch }),
    sessionAccountId: async () => device.state.account.id,
  });
  return { engine, requests };
}

describe("uploads against a server without a malware scanner", () => {
  it("keeps every file and recording on the device, says so, and syncs everything else", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const made = await a.repos.projectCreate.create(project("SCAN"));
    const folder = await a.repos.files.createFolder(made.id, "Docs");
    await a.repos.files.upload(made.id, { name: "plan.txt", folderId: folder.id, file: text("project bytes") } as never);
    const task = await a.repos.tasks.create({ title: "Has a file" });
    await a.repos.taskFiles.upload(task.id, text("task bytes"));
    await createVoiceStore(a.db, makeRepoContext()).save({ blob: new Blob([encodeWav(new Int16Array(16000), 16000) as BlobPart], { type: "audio/wav" }), durationMs: 1000, sampleRate: 16000 });

    const { engine, requests } = withFiles(a);
    const preview = await engine.preview(account.id);
    await engine.enable({ accountId: account.id, confirm: preview.action });
    // The engine does not count `waiting` records as pending: the cycle reports "synced" and `status().waiting`
    // is where the files show. Asserted so that a change of that behaviour is noticed.
    for (let cycle = 0; cycle < 3; cycle++) expect((await engine.runOnce()).state).toBe("synced");

    const status = await engine.status();
    expect(status.link?.status).toBe("linked");
    expect(status.refused).toEqual([]);
    const waiting = status.waiting.map((w) => `${w.record.split("|")[0]} ${w.reason}`).sort();
    expect(waiting.filter((w) => w.startsWith("FILE "))).toHaveLength(2);
    expect(waiting.filter((w) => w.startsWith("PROJECT_FILE "))).toHaveLength(1);
    expect(waiting.filter((w) => w.startsWith("FILE_LINK "))).toEqual(["FILE_LINK file-not-uploaded"]);
    expect(waiting.some((w) => w.includes("upload-blocked:UNSCANNED_FILES_BLOCKED"))).toBe(true);
    // Refused at initiate: no bytes ever left, and nothing was deleted here.
    expect(requests.filter((r) => r.includes("/complete"))).toEqual([]);
    expect(requests.some((r) => /^POST files\/(voice\/)?uploads$/.test(r))).toBe(true);
    expect(requests.some((r) => /^POST projects\/[^/]+\/files$/.test(r))).toBe(true);
    expect(await a.db.table("localFiles").count()).toBe(3);
    expect(await a.db.table("localFileBlobs").count()).toBe(3);

    // The rest of the account is on the server.
    const b = await createDevice(account);
    await b.turnOn();
    await b.run();
    expect((await b.db.table("tasks").get(task.id))?.title).toBe("Has a file");
    expect((await folderRows(b)).map((f) => f.name)).toEqual(["Docs"]);
    expect(await b.db.table("localFiles").count()).toBe(0);
  });
});
