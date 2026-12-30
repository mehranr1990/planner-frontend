/*
 * Several versions of a Project file, and files of a goal and a document, between two devices against the real
 * Backend with a real ClamAV (SYNC_LIVE_SCANNER=clamav server, SYNC_LIVE_WITH_SCANNER=1 for this run).
 */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, ORIGIN, rest, type Account } from "./device"; // first: it installs IndexedDB
import { createFileStore, sweepExpiredFileRemovals } from "@/local/files/file-store";
import { projectScope } from "@/local/repos/files-slots/scopes";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createHttpFileBytes, type ProjectTarget } from "@/local/sync/adapters/file-bytes";
import { dropUploadedFile } from "@/local/sync/adapters/files";
import { createSyncEngine } from "@/local/sync/engine";
import { createSyncRegistry } from "@/local/sync/registry";
import { createHttpTransport } from "@/local/sync/transport";

const API = `http://127.0.0.1:${process.env.SYNC_LIVE_PORT}`;
// Harmless marker that only the test clamd flags. Not EICAR (see scanner.live.ts).
const INFECTED = "PLANEXA-HARMLESS-SCANNER-TEST-MARKER-7f3a";

const cookieFetch =
  (account: Account): typeof fetch =>
  (input, init) =>
    fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: account.cookie } });

async function device(account: Account) {
  const base = await createDevice(account);
  /** The next response of a request matching this is dropped after the server has handled it. */
  const lose: { match: RegExp | null } = { match: null };
  const inner = cookieFetch(account);
  const faulty: typeof fetch = async (input, init) => {
    const response = await inner(input, init);
    if (lose.match?.test(`${init?.method ?? "GET"} ${String(input)}`)) {
      lose.match = null;
      await response.arrayBuffer();
      throw new TypeError("fetch failed (response lost)");
    }
    return response;
  };
  const engine = createSyncEngine({
    db: base.db,
    registry: createSyncRegistry({ retentionPolicyVersion: async () => "synthetic-p18-project", files: createHttpFileBytes({ baseUrl: API, fetch: faulty }) }),
    transport: createHttpTransport({ baseUrl: API, fetch: inner }),
    sessionAccountId: async () => account.id,
  });
  const turnOn = async () => {
    const preview = await engine.preview(account.id);
    await engine.enable({ accountId: account.id, confirm: preview.action });
  };
  return { ...base, engine, lose, turnOn };
}
type Dev = Awaited<ReturnType<typeof device>>;

const drain = async (d: Dev, cycles = 8) => {
  let state = "";
  for (let cycle = 0, waits = 0; cycle < cycles; cycle++) {
    const report = await d.engine.runOnce();
    state = report.state;
    // Only the rate limit is waited out (as device.run does); any other backoff is a result the test must see.
    if (report.state === "backoff" && report.reason === "rate-limited" && waits++ < 5) {
      await new Promise((resolve) => setTimeout(resolve, (report.retryAfterSeconds ?? 5) * 1000));
      cycle--;
    } else if (report.state === "backoff") console.log("backoff", report.reason);
  }
  const status = await d.engine.status();
  return { state, waiting: status.waiting, refused: status.refused, unapplied: status.unapplied, conflicts: status.conflicts };
};
const DONE = { state: "synced", waiting: [], refused: [], unapplied: [], conflicts: 0 };
const txt = (content: string, name = "notes.txt") => new File([content], name, { type: "text/plain" });
const store = (d: Dev) => createFileStore(d.db, makeRepoContext());
type Row = { id: string; ownerType: string; ownerId: string; name: string; version: number; versions: { blobId: string; version: number; note?: string }[] };
const rows = async (d: Dev) => (await d.db.table("localFiles").toArray()) as Row[];
const textOf = async (d: Dev, blobId: string) => {
  const row = (await d.db.table("localFileBlobs").get(blobId)) as { bytes: Blob | ArrayBuffer };
  return Buffer.from(row.bytes instanceof Blob ? await row.bytes.arrayBuffer() : row.bytes).toString();
};
/** Contents of a file's versions, sorted (local numbers differ between devices that each added offline). */
const contents = async (d: Dev, fileId: string) => {
  const [row] = (await rows(d)).filter((r) => r.id === fileId);
  return (await Promise.all((row?.versions ?? []).map((v) => textOf(d, v.blobId)))).sort();
};
const current = async (d: Dev, fileId: string) => {
  const [row] = (await rows(d)).filter((r) => r.id === fileId);
  return textOf(d, row!.versions.find((v) => v.version === row!.version)!.blobId);
};
/** Note -> content: a note must stay on the bytes it was written about. */
const notes = async (d: Dev, fileId: string) => {
  const [row] = (await rows(d)).filter((r) => r.id === fileId);
  return Object.fromEntries(await Promise.all((row?.versions ?? []).filter((v) => v.note).map(async (v) => [v.note!, await textOf(d, v.blobId)])));
};
const serverVersions = async (account: Account, projectId: string, fileId: string) =>
  ((await rest(account, "GET", `projects/${projectId}/files/${fileId}/versions`)) as unknown as { items: { id: string; status: string }[]; currentVersionId: string | null }).items.map((v) => v.status);

async function pair(key: string) {
  const account = await createAccount();
  const a = await device(account);
  const project = await a.repos.projectCreate.create({ name: key, key, template: "kanban", startDate: "", endDate: "" });
  return { account, a, pid: project.id };
}
const library = (d: Dev, pid: string) => projectScope(d.db, pid);
const sweep = async (d: Dev) => {
  // The Undo window of a deletion.
  await new Promise((resolve) => setTimeout(resolve, 11_000));
  await sweepExpiredFileRemovals(d.db, makeRepoContext());
};
const add = (d: Dev, pid: string, fileId: string, content: string, note?: string) => store(d).put({ scope: library(d, pid), name: "notes.txt", blob: txt(content), asNewVersionOf: fileId, ...(note ? { note } : {}) });

describe.skipIf(!process.env.SYNC_LIVE_WITH_SCANNER)("Project file versions", () => {
  it("uploads offline versions, brings them to a second device and converges after both add one offline", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("VERS");
    const first = await store(a).put({ scope: library(a, pid), name: "notes.txt", blob: txt("one") });
    await add(a, pid, first.id, "two", "about two");
    await add(a, pid, first.id, "three");
    await a.turnOn();
    expect(await drain(a)).toEqual(DONE);
    expect(await serverVersions(account, pid, first.id)).toEqual(["READY", "READY", "READY"]);

    const b = await device(account);
    await b.turnOn();
    expect(await drain(b)).toEqual(DONE);
    expect(await contents(b, first.id)).toEqual(["one", "three", "two"]);
    expect(await current(b, first.id)).toBe("three");
    expect(await notes(b, first.id)).toEqual({ "about two": "two" });

    // Each adds a version while the other is away.
    await add(a, pid, first.id, "from A");
    await add(b, pid, first.id, "from B", "B's note");
    expect(await drain(a)).toEqual(DONE);
    expect(await drain(b)).toEqual(DONE);
    expect(await drain(a)).toEqual(DONE);
    expect(await drain(b)).toEqual(DONE);
    const all = ["from A", "from B", "one", "three", "two"];
    expect(await contents(a, first.id)).toEqual(all);
    expect(await contents(b, first.id)).toEqual(all);
    // B's was uploaded last: it is the current one on both.
    expect([await current(a, first.id), await current(b, first.id)]).toEqual(["from B", "from B"]);
    expect(await notes(a, first.id)).toEqual({ "about two": "two", "B's note": "from B" });
    expect(await notes(b, first.id)).toEqual({ "about two": "two", "B's note": "from B" });
    expect(await serverVersions(account, pid, first.id)).toHaveLength(5);

    // A restore is a new version with the old bytes.
    await store(a).restoreVersion(library(a, pid), first.id, 1);
    expect(await drain(a)).toEqual(DONE);
    expect(await drain(b)).toEqual(DONE);
    expect(await current(b, first.id)).toBe("one");
    expect(await serverVersions(account, pid, first.id)).toHaveLength(6);

    // Renamed here, then deleted there: every version goes.
    await store(a).rename(library(a, pid), first.id, "renamed.txt");
    expect(await drain(a)).toEqual(DONE);
    expect(await drain(b)).toEqual(DONE);
    expect((await rows(b))[0]!.name).toBe("renamed.txt");
    await store(b).remove(library(b, pid), first.id);
    await sweep(b);
    expect((await drain(b)).refused).toEqual([]);
    expect((await drain(a)).refused).toEqual([]);
    expect(await rows(a)).toEqual([]);
    expect(await a.db.table("localFileBlobs").count()).toBe(0);
  });

  it("creates one version each despite a lost initiate and a lost upload answer", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("LOST");
    const first = await store(a).put({ scope: library(a, pid), name: "notes.txt", blob: txt("one") });
    await a.turnOn();
    expect(await drain(a)).toEqual(DONE);
    await add(a, pid, first.id, "two");
    a.lose.match = /^POST .*\/versions$/;
    await a.engine.runOnce();
    expect(a.lose.match).toBeNull();
    expect(await drain(a)).toEqual(DONE);
    await add(a, pid, first.id, "three");
    a.lose.match = /^POST .*\/complete$/;
    await a.engine.runOnce();
    expect(a.lose.match).toBeNull();
    expect(await drain(a)).toEqual(DONE);
    expect(await serverVersions(account, pid, first.id)).toEqual(["READY", "READY", "READY"]);
    const b = await device(account);
    await b.turnOn();
    expect(await drain(b)).toEqual(DONE);
    expect(await contents(b, first.id)).toEqual(["one", "three", "two"]);
  });

  it("never claims synced for a refused version and still hands the others to a new device", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("BAD");
    const first = await store(a).put({ scope: library(a, pid), name: "notes.txt", blob: txt("one") });
    await add(a, pid, first.id, "two");
    await add(a, pid, first.id, INFECTED);
    await a.turnOn();
    const left = await drain(a, 5);
    expect(left.state).not.toBe("synced");
    expect(left.waiting.map((w) => w.reason)).toContain("upload-blocked:BAD_REQUEST");
    expect(await contents(a, first.id)).toEqual([INFECTED, "one", "two"]);

    const b = await device(account);
    await b.turnOn();
    const there = await drain(b);
    expect(await contents(b, first.id)).toEqual(["one", "two"]);
    expect(await current(b, first.id)).toBe("two");
    // The refused one is still named, not silently complete.
    expect(there.state).not.toBe("synced");
  });

  it("still uploads the versions after a refused one, and their notes", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("MIDL");
    const first = await store(a).put({ scope: library(a, pid), name: "notes.txt", blob: txt("one") });
    await add(a, pid, first.id, INFECTED);
    await add(a, pid, first.id, "three", "good one");
    await a.turnOn();
    const left = await drain(a, 6);
    expect(left.state).not.toBe("synced");
    expect(left.waiting.map((w) => w.reason)).toContain("upload-blocked:BAD_REQUEST");

    const b = await device(account);
    await b.turnOn();
    const there = await drain(b);
    expect(await contents(b, first.id)).toEqual(["one", "three"]);
    expect(await current(b, first.id)).toBe("three");
    expect(await notes(b, first.id)).toEqual({ "good one": "three" });
    expect(there.state).not.toBe("synced");
  });

  it("keeps a version not yet sent when the file is deleted on the other device", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("GONE");
    const first = await store(a).put({ scope: library(a, pid), name: "notes.txt", blob: txt("one") });
    await a.turnOn();
    expect(await drain(a)).toEqual(DONE);
    const b = await device(account);
    await b.turnOn();
    expect(await drain(b)).toEqual(DONE);
    await add(a, pid, first.id, "only here");
    await store(b).remove(library(b, pid), first.id);
    await sweep(b);
    expect((await drain(b)).refused).toEqual([]);
    const left = await drain(a);
    expect(left.state).not.toBe("synced");
    expect([...left.waiting.map((w) => w.record), ...left.refused.map((r) => r.record)].join()).toContain(first.id);
    expect(await contents(a, first.id)).toContain("only here");
  });

  it("drops a fully uploaded file when access ends, and keeps one with an unsent version", { timeout: 600_000 }, async () => {
    const { a, pid } = await pair("DROP");
    const sent = await store(a).put({ scope: library(a, pid), name: "notes.txt", blob: txt("one") });
    await add(a, pid, sent.id, "two");
    const kept = await store(a).put({ scope: library(a, pid), name: "other.txt", blob: txt("alpha", "other.txt") });
    await a.turnOn();
    expect(await drain(a)).toEqual(DONE);
    await store(a).put({ scope: library(a, pid), name: "other.txt", blob: txt("beta", "other.txt"), asNewVersionOf: kept.id });
    expect(await dropUploadedFile(a.db, sent.id)).toBe(true);
    expect(await dropUploadedFile(a.db, kept.id)).toBe(false);
    expect((await rows(a)).map((r) => r.id)).toEqual([kept.id]);
    expect(await contents(a, kept.id)).toEqual(["alpha", "beta"]);
  });

  it("carries the versions of a task's file", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("TASK");
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const task = await a.repos.projectTasks.create(pid, { title: "with a file", phaseId: phase.id });
    const scope = { ownerType: "task" as const, ownerId: task.id };
    const first = await store(a).put({ scope, name: "own.txt", blob: txt("one", "own.txt"), attachToTaskId: task.id } as never);
    await a.turnOn();
    expect(await drain(a)).toEqual(DONE);
    await store(a).put({ scope, name: "own.txt", blob: txt("two", "own.txt"), asNewVersionOf: first.id });
    expect(await drain(a)).toEqual(DONE);
    expect(await serverVersions(account, pid, first.id)).toEqual(["READY", "READY"]);
    const b = await device(account);
    await b.turnOn();
    expect(await drain(b)).toEqual(DONE);
    expect(await contents(b, first.id)).toEqual(["one", "two"]);
    const [there] = await rows(b);
    await store(b).put({ scope: { ownerType: "task", ownerId: there!.ownerId }, name: "own.txt", blob: txt("three", "own.txt"), asNewVersionOf: first.id });
    expect(await drain(b)).toEqual(DONE);
    expect(await drain(a)).toEqual(DONE);
    expect(await current(a, first.id)).toBe("three");
  });
});

describe.skipIf(!process.env.SYNC_LIVE_WITH_SCANNER)("files of a goal and a document", () => {
  it("appear in the Project's files on a second device, open there, take a new version and can be deleted", { timeout: 600_000 }, async () => {
    const { account, a, pid } = await pair("TGT");
    const goal = await a.repos.projectGoals.create(pid, { title: "Aim", horizon: "SHORT_TERM", description: "d", milestoneId: null });
    const doc = await a.repos.projectWork.createDocument(pid, { title: "Page", body: "body" });
    await a.turnOn();
    expect(await drain(a)).toEqual(DONE);

    // Made online: this app never creates them.
    const web = createHttpFileBytes({ baseUrl: API, fetch: cookieFetch(account) });
    const targets: ProjectTarget[] = [
      { kind: "GOAL", id: goal.id },
      { kind: "DOCUMENT", id: doc.id },
    ];
    const made: string[] = [];
    for (const target of targets) {
      const bytes = txt(`of the ${target.kind}`, `${target.kind}.txt`);
      const file = await web.initiateProject(pid, { id: crypto.randomUUID(), filename: bytes.name, mimeType: "text/plain", expectedSize: bytes.size, target }, crypto.randomUUID());
      await web.completeProject(pid, target, file.id, bytes);
      made.push(file.id);
    }
    expect(await drain(a)).toEqual(DONE);
    const b = await device(account);
    await b.turnOn();
    expect(await drain(b)).toEqual(DONE);
    for (const d of [a, b]) {
      const listed = (await d.repos.files.list(pid)).files;
      expect(listed.map((f) => f.name).sort()).toEqual(["DOCUMENT.txt", "GOAL.txt"]);
      expect(await (await d.repos.files.download(pid, made[0]!)).text()).toBe("of the GOAL");
    }

    // A version added here stays the goal's file.
    for (const id of made) await add(b, pid, id, "newer");
    expect(await drain(b)).toEqual(DONE);
    expect(await drain(a)).toEqual(DONE);
    for (const [i, target] of targets.entries()) {
      expect(await current(a, made[i]!)).toBe("newer");
      const onServer = (await rest(account, "GET", `projects/${pid}/content/${target.kind}/${target.id}/files?limit=50`)) as unknown as { items: { id: string }[] };
      expect(onServer.items.map((f) => f.id)).toEqual([made[i]]);
    }

    for (const id of made) await store(b).remove(library(b, pid), id);
    await sweep(b);
    expect((await drain(b)).refused).toEqual([]);
    expect((await drain(a)).refused).toEqual([]);
    expect(await rows(a)).toEqual([]);
    for (const target of targets) {
      const onServer = (await rest(account, "GET", `projects/${pid}/content/${target.kind}/${target.id}/files?limit=50`)) as unknown as { items: { status: string }[] };
      expect(onServer.items.filter((f) => f.status !== "DELETED")).toEqual([]);
    }
  });
});
