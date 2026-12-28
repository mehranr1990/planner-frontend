/* Second review round: each case lost data, diverged or misreported before its fix. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, invite, ORIGIN, PASSWORD, rest, snapshot, type Device } from "./device"; // first: it installs IndexedDB
import { createApiClient } from "@/api/client";
import { getPlannerToday } from "@/data/clock";
import { openLocalDb } from "@/local/db";
import { createLocalRepositories } from "@/local/repos/create";
import { createAppSyncEngine } from "@/local/sync";

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const device of devices) await device.run();
};
const titles = async (device: Device) => (await snapshot(device)).tasks.map((t) => t.title).sort();
const daily = (today: string) => ({ version: 1 as const, startDate: today, endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] });

async function two() {
  const account = await createAccount();
  return { account, a: await createDevice(account), b: await createDevice(account) };
}
const join = async (device: Device) => {
  await device.turnOn();
  await device.run();
};

describe("project deletion", () => {
  it("never turns into task deletions on the server, and restoring leaves nothing refused", async () => {
    const { a, b } = await two();
    const project = await a.repos.projectCreate.create({ name: "Doomed", key: "DOOM", template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.db.table("projectPhases").where("projectId").equals(project.id).first())!.id as string;
    await a.repos.projectTasks.create(project.id, { title: "Keeps living", phaseId: phase });
    await join(a);
    await join(b);
    await a.repos.settings.remove(project.id, { name: "Doomed", password: "" });
    await a.run();
    await b.run();
    expect((await snapshot(b)).projectTasks.map((t) => t.title)).toEqual(["Keeps living"]);
    expect((await a.engine.status()).waiting.map((w) => w.reason)).toContain("project-delete-needs-password");
    const idle = await a.run();
    // Nothing is sent or refused, and a change that cannot be sent is never reported as synced.
    expect(idle).toMatchObject({ state: "pending", pushed: 0 });
    expect(idle.waiting).toBeGreaterThan(0);

    await a.repos.projects.restore(project.id);
    await settle(a, b);
    expect((await snapshot(a)).projectTasks.map((t) => t.title)).toEqual(["Keeps living"]);
    expect((await a.engine.status()).refused).toEqual([]);
    expect((await a.engine.status()).waiting).toEqual([]);
    expect(await a.engine.listRecovery()).toEqual([]);
  });
});

describe("turning off", () => {
  it("stays off when switched off while a cycle is running", async () => {
    const { a } = await two();
    await a.repos.tasks.create({ title: "x" });
    await a.turnOn();
    const original = a.requests.push.bind(a.requests);
    let off: Promise<void> | undefined;
    a.requests.push = (...urls: string[]) => {
      off ??= a.engine.disable();
      return original(...urls);
    };
    await a.run();
    await off;
    a.requests.push = original;
    expect((await a.engine.status()).link?.status).toBe("off");
    const before = a.requests.length;
    expect((await a.run()).state).toBe("off");
    expect(a.requests.length).toBe(before);
  });
});

describe("recurrence identity", () => {
  it("two devices making the same task repeat offline end with one series and no duplicate tasks", async () => {
    const { a, b } = await two();
    const today = getPlannerToday();
    const master = await a.repos.tasks.create({ title: "Water plants", date: today });
    await join(a);
    await join(b);
    await a.recurrences.create({ taskId: master.id, definition: daily(today) });
    await b.recurrences.create({ taskId: master.id, definition: daily(today) });
    await settle(a, b);
    const [x, y] = [await snapshot(a), await snapshot(b)];
    expect(x.series).toHaveLength(1);
    expect(y.series).toHaveLength(1);
    expect(x.tasks).toHaveLength(9);
    // B keeps its own local ids (mapped to the server's): the same tasks, not copies.
    const view = (s: Awaited<ReturnType<typeof snapshot>>) => s.tasks.map((t) => `${t.title}|${t.date}|${t.status}`).sort();
    expect(view(y)).toEqual(view(x));
    expect((await b.engine.status()).refused).toEqual([]);
    const pending = (await b.recurrences.listOccurrences((await b.recurrences.list()).items[0]!.id)).items.find((o) => o.state === "PENDING")!;
    await b.recurrences.act(pending.id, "complete");
    await settle(b, a);
    expect(view(await snapshot(a))).toEqual(view(await snapshot(b)));
    expect((await snapshot(a)).tasks).toHaveLength(9);
  });

  it("maps a series with a non-UUID local id, then syncs its edit and cancel", async () => {
    const { a, b } = await two();
    const today = getPlannerToday();
    const master = await a.repos.tasks.create({ title: "Legacy repeat", date: today });
    const series = await a.recurrences.create({ taskId: master.id, definition: daily(today) });
    // Old data: the series id is not a UUID.
    await a.db.transaction("rw", ["taskRecurrences", "taskRecurrenceOccurrences", "tasks"], async () => {
      const row = (await a.db.table("taskRecurrences").get(series.id))!;
      await a.db.table("taskRecurrences").delete(series.id);
      await a.db.table("taskRecurrences").add({ ...row, id: "series-1" });
      for (const o of await a.db.table("taskRecurrenceOccurrences").toArray()) {
        await a.db.table("taskRecurrenceOccurrences").delete(o.id);
        await a.db.table("taskRecurrenceOccurrences").add({ ...o, id: `series-1@${o.localDate}`, seriesId: "series-1" });
        const task = (await a.db.table("tasks").get(o.taskId))!;
        await a.db.table("tasks").put({ ...task, recurrenceSeriesId: "series-1", recurrenceOccurrenceId: `series-1@${o.localDate}` });
      }
      await a.db.table("tasks").update(master.id, { recurrenceSeriesId: "series-1" });
    });
    await join(a);
    expect((await a.run()).state).toBe("synced");
    expect((await snapshot(a)).tasks).toHaveLength(9);
    await join(b);
    expect((await snapshot(b)).tasks).toHaveLength(9);

    await a.recurrences.updateDefinition("series-1", { ...daily(today), rule: { kind: "DAILY", interval: 2 } });
    await settle(a, b);
    expect(await titles(b)).toEqual(await titles(a));
    expect((await snapshot(b)).series[0]).toMatchObject({ rule: { rule: { interval: 2 } } });
    await a.recurrences.cancel("series-1");
    await settle(a, b);
    expect((await snapshot(b)).series[0]).toMatchObject({ retired: true });
    expect(await titles(b)).toEqual(await titles(a));
    expect((await a.engine.status()).refused).toEqual([]);
  });
});

describe("the wiring the app uses", () => {
  it("syncs through createAppSyncEngine with the real session probe and retention catalogue", async () => {
    const account = await createAccount();
    const jar: typeof fetch = (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: account.cookie } });
    const original = globalThis.fetch;
    const db = await openLocalDb(`dev-app-${account.id}`);
    const repos = createLocalRepositories(db);
    await repos.projectCreate.create({ name: "Through the app", key: "APP", template: "blank", startDate: "", endDate: "" });
    // The transport uses the global fetch: give it the session cookie for the duration.
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      globalThis.fetch = original;
      const result = jar(input, init);
      globalThis.fetch = wrapped;
      return result;
    }) as typeof fetch;
    const wrapped = globalThis.fetch;
    try {
      const engine = createAppSyncEngine({ db, profileId: "device", client: createApiClient({ origin: ORIGIN, fetch: jar }), apiOrigin: ORIGIN });
      const preview = await engine.preview(account.id);
      await engine.enable({ accountId: account.id, confirm: preview.action });
      expect((await engine.runOnce()).state).toBe("synced");
      expect((await engine.status()).refused).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("third review round", () => {
  it("never binds two unrelated repeats by their title", async () => {
    const { a, b } = await two();
    const today = getPlannerToday();
    await join(a);
    await join(b);
    for (const device of [a, b]) {
      const master = await device.repos.tasks.create({ title: "Stretch", date: today });
      await device.recurrences.create({ taskId: master.id, definition: daily(today) });
    }
    await settle(a, b);
    for (const device of [a, b]) {
      const view = await snapshot(device);
      expect(view.series).toHaveLength(2);
      expect(view.tasks).toHaveLength(18);
      expect(view.occurrences).toHaveLength(16);
      expect((await device.engine.status()).refused).toEqual([]);
    }
  });

  async function syncedProject(key: string) {
    const account = await createAccount();
    const a = await createDevice(account);
    const b = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "Gone soon", key, template: "kanban", startDate: "", endDate: "" });
    const phase = (await a.db.table("projectPhases").where("projectId").equals(project.id).first())!.id as string;
    const task = await a.repos.projectTasks.create(project.id, { title: "Inside", phaseId: phase });
    await join(a);
    await join(b);
    return { account, a, b, project, task };
  }

  it("a Project deleted on the server leaves no tasks in Personal lists and cannot be revived from the device", async () => {
    const { account, a, b, project } = await syncedProject("RDEL");
    const current = (await rest(account, "GET", `projects/${project.id}`)) as unknown as { revision: number };
    await rest(account, "POST", `projects/${project.id}/deletion-request`, { password: PASSWORD }, { "If-Match": `"${current.revision}"` });
    await b.run();
    await b.run();
    expect((await b.repos.tasks.list()).map((t) => t.title)).toEqual([]);
    expect((await snapshot(b)).projects).toEqual([]);
    expect((await b.engine.status()).waiting).toEqual([]);
    await expect(b.repos.projects.restore(project.id)).rejects.toThrow("restore-online-only");
    expect((await b.run()).state).toBe("synced");
    expect((await a.run()).state).toBe("synced");
  });

  it("revocation keeps personal planning written on a Project task's projection", async () => {
    const { account, a, project, task } = await syncedProject("RREV");
    const memberAccount = await createAccount();
    const scopeId = ((await a.engine.status()).scopes.find((s) => s.scopeId)!).scopeId;
    const membership = await invite(account, scopeId, memberAccount);
    const m = await createDevice(memberAccount);
    await join(m);
    // Written on the Personal projection, which no adapter syncs.
    const row = (await m.db.table("tasks").get(task.id))!;
    await m.db.table("tasks").put({ ...row, description: "my own notes" });
    await rest(account, "PATCH", `spaces/${scopeId}/memberships/${membership.id}`, { state: "REVOKED", memberRole: "MEMBER" }, { "If-Match": `"${membership.revision}"` });
    await m.run();
    expect(await m.db.table("projects").get(project.id)).toBeUndefined();
    const entry = (await m.engine.listRecovery()).find((e) => e.kind === "access-revoked")!;
    expect((entry.local as { tasks?: { description?: string }[] }).tasks?.map((t) => t.description)).toEqual(["my own notes"]);
  });
});

describe("keep only on this device", () => {
  it("never sends a refused new item again until the person shares it", async () => {
    const { a, b } = await two();
    await join(a);
    await join(b);
    const big = await a.repos.tasks.create({ title: "Too big" });
    await a.db.table("tasks").update(big.id, { description: "x".repeat(130 * 1024) });
    await a.run();
    const [entry] = await a.engine.listRecovery();
    expect(entry).toMatchObject({ kind: "refused", localId: big.id });
    await a.engine.resolve(entry!.id, "theirs");
    await a.db.table("tasks").update(big.id, { description: "short now" });
    await settle(a, b);
    expect(await titles(b)).toEqual([]);
    expect(await titles(a)).toEqual(["Too big"]);
    const status = await a.engine.status();
    expect(status.keptLocal).toHaveLength(1);
    expect(status.refused).toEqual([]);
    await a.engine.shareAgain(status.keptLocal[0]!);
    await settle(a, b);
    expect(await titles(b)).toEqual(["Too big"]);
  });
});

describe("the account's week", () => {
  it("is set to Saturday before a weekly plan of this device is uploaded", async () => {
    const account = await createAccount();
    const jar: typeof fetch = (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: account.cookie } });
    const { createSaturdayWeek } = await import("@/local/sync/week-start");
    let checks = 0;
    expect((await rest(account, "GET", "me/settings")).firstDayOfWeek).not.toBe(6);
    await createSaturdayWeek({ baseUrl: ORIGIN.replace("localhost", "127.0.0.1"), fetch: jar })(async () => void (checks += 1));
    expect((await rest(account, "GET", "me/settings")).firstDayOfWeek).toBe(6);
    expect(checks).toBe(2);
  });
});
