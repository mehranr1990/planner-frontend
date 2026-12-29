/*
 * Coverage gaps (focus, file folders): count-only sessions, cycle numbers, a task link the server entry cannot name, and
 * a folder's own creation instant. Uploaded files are not reachable here (this server refuses uploads without a scanner).
 */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, type Device } from "./device"; // first: it installs IndexedDB
import { getPlannerToday } from "@/data/clock";
import { createFocusPlanPart } from "@/local/repos/focus";
import { makeRepoContext } from "@/local/repos/shared/context";

type Row = Record<string, unknown>;
const today = getPlannerToday();
const focus = (d: Device) => createFocusPlanPart(d.db, makeRepoContext());
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const d of devices) await d.run();
};
const clean = async (d: Device) => {
  const status = await d.engine.status();
  expect([status.conflicts, status.refused, status.waiting]).toEqual([0, [], []]);
  expect((await d.run()).state).toBe("synced");
};
const count = async (d: Device) => (await focus(d).focusToday(today)).sessionsCompleted;
const entries = async (d: Device) => ((await d.db.table("timeEntry").toArray()) as Row[]).map((e) => [e.startAt, e.endAt, e.cycle, e.taskId]).sort();

describe("focus and folder extras", () => {
  it("count-only sessions of two offline devices add up; cycles, a closed task's link and folder instants travel", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Repeating", date: today });
    await a.recurrences.create({ taskId: task.id, definition: { version: 1, timezone: "Asia/Tehran", startDate: today, localTime: "09:00", endDate: null, rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } });
    await focus(a).recordFocusSessions(today, { count: 1, cycle: 3, spans: [{ endAt: Date.parse(`${today}T06:00:00.000Z`), ms: 1_500_000, taskId: task.id }] as never });
    await focus(a).recordFocusSessions(today, { count: 2, cycle: 2 });
    const project = await a.repos.projectCreate.create({ name: "P", key: "PBF", template: "kanban", startDate: "", endDate: "" });
    const folder = await a.repos.files.createFolder(project.id, "Docs");
    await a.db.table("localFileFolders").update(folder.id, { createdAt: Date.parse("2026-01-02T03:04:05.000Z") });

    const b = await createDevice(account);
    await focus(b).recordFocusSessions(today, { count: 1, cycle: 1 });

    await a.turnOn();
    await settle(a);
    await clean(a);
    await b.turnOn();
    await settle(b, a);
    await clean(a);
    await clean(b);
    expect([await count(a), await count(b)]).toEqual([4, 4]);
    expect(await entries(b)).toEqual(await entries(a));
    expect((await entries(a))[0]!.slice(2)).toEqual([3, task.id]);
    expect((await b.db.table("localFileFolders").get(folder.id))!.createdAt).toBe(Date.parse("2026-01-02T03:04:05.000Z"));

    // Added on the second device, then one taken away on the first.
    await focus(b).recordFocusSessions(today, { count: 1, cycle: 4 });
    await settle(b, a);
    expect([await count(a), await count(b)]).toEqual([5, 5]);
    const row = (await a.db.table("focusDay").get(today)) as { extra: number };
    await a.db.table("focusDay").update(today, { extra: row.extra - 1 });
    await settle(a, b);
    await clean(a);
    await clean(b);
    expect([await count(a), await count(b)]).toEqual([4, 4]);
  });
});
