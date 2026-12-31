/* Seeded randomized convergence: three devices, random edits, offline windows, lost responses, kills. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, snapshot, type Device, type Fault } from "./device";
import { getPlannerToday } from "@/data/clock";

const daily = (today: string) => ({ version: 1 as const, startDate: today, endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] });

function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
}

async function step(device: Device, pick: (n: number) => number, label: string) {
  // Personal tasks only: what a person changes on a Project task's Personal projection is not synced (reported gap).
  const tasks = (await device.repos.tasks.list()).filter((t) => t.scope === "personal");
  const goals = await device.repos.goals.list("active");
  const task = tasks.length ? tasks[pick(tasks.length)]! : null;
  const goal = goals.length ? goals[pick(goals.length)]! : null;
  const kind = pick(11);
  if (kind === 9) {
    const series = (await device.recurrences.list()).items;
    if (!series.length) return void (task && task.status === "open" && !task.recurrenceSeriesId && (await device.recurrences.create({ taskId: task.id, definition: daily(getPlannerToday()) })));
    const pending = (await device.recurrences.listOccurrences(series[pick(series.length)]!.id)).items.filter((o) => o.state === "PENDING");
    if (pending.length) await device.recurrences.act(pending[pick(pending.length)]!.id, pick(2) ? "complete" : "skip");
    return;
  }
  if (kind === 10) {
    const rows = await device.db.table("projectTasks").toArray();
    if (!rows.length) return;
    const row = rows[pick(rows.length)]!;
    return void (await device.repos.projectTasks.update(row.projectId, row.id, { title: `project task ${label}` }, row.rev));
  }
  if (kind === 0 || !task) return void (await device.repos.tasks.create({ title: `task ${label}` }));
  if (kind === 1) return void (await device.repos.tasks.update(task.id, { title: `title ${label}` }));
  if (kind === 2) return void (await device.repos.tasks.update(task.id, { description: `text ${label}` }));
  if (kind === 3) return void (await device.repos.tasks.setDone(task.id, task.status !== "done"));
  if (kind === 4) return void (await device.repos.tasks.remove([task.id]));
  if (kind === 5 || !goal) return void (await device.repos.goals.create({ title: `goal ${label}` }));
  if (kind === 6) return void (await device.repos.goals.update(goal.id, { title: `goal title ${label}` }));
  if (kind === 7) return void (await device.repos.goals.addMilestone(goal.id, { title: `ms ${label}`, dueDay: null }));
  return void (await device.repos.tasks.update(task.id, { priority: "urgent" }));
}

describe("three devices converge", () => {
  for (const seed of process.env.SYNC_LIVE_SEEDS?.split(",").map(Number) ?? [7, 2026]) {
    it(`seed ${seed}`, async () => {
      const pick = random(seed);
      const account = await createAccount();
      const devices = [await createDevice(account), await createDevice(account), await createDevice(account)];
      await devices[0]!.repos.tasks.create({ title: "seed task" });
      const project = await devices[0]!.repos.projectCreate.create({ name: "Shared by three devices", key: "THREE", template: "kanban", startDate: "", endDate: "" });
      const phaseId = (await devices[0]!.db.table("projectPhases").where("projectId").equals(project.id).first())!.id as string;
      for (const title of ["p1", "p2"]) await devices[0]!.repos.projectTasks.create(project.id, { title, phaseId });
      for (const device of devices) {
        await device.turnOn();
        await device.run();
      }
      const faults: Fault[] = ["none", "none", "none", "offline", "drop-push-response", "fail-before-push"];
      const offlineFor = [0, 0, 0];
      const titlesEverDeleted = new Set<string>();
      for (let i = 0; i < 45; i++) {
        const n = pick(3);
        const device = devices[n]!;
        const before = new Set((await device.repos.tasks.list()).map((t) => t.title));
        await step(device, pick, `${seed}-${i}`);
        const after = new Set((await device.repos.tasks.list()).map((t) => t.title));
        for (const title of before) if (!after.has(title)) titlesEverDeleted.add(title);
        if (offlineFor[n]!) offlineFor[n]! -= 1;
        else {
          const fault = faults[pick(faults.length)]!;
          if (fault === "offline") offlineFor[n] = 1 + pick(5);
          device.state.fault = fault;
          await device.run();
          if (fault === "drop-push-response" || fault === "fail-before-push") device.restart();
          device.state.fault = "none";
        }
      }
      // Heal: everybody online, every open decision answered with "mine".
      let open = 1;
      for (let round = 0; round < 6 && open; round++) {
        open = 0;
        for (const device of devices) {
          device.state.fault = "none";
          await device.run();
          for (const entry of await device.engine.listRecovery()) {
            if (entry.kind === "conflict") await device.engine.resolve(entry.id, "mine");
            // A change the server refuses (e.g. editing what became a repeat's template): take the cloud version.
            if (entry.kind === "refused") await device.engine.resolve(entry.id, "theirs");
          }
          const report = await device.run();
          if (report.state !== "synced") open += 1;
        }
      }
      for (const device of devices) await device.run();
      if (open) {
        for (const [n, device] of devices.entries()) {
          const link = (await device.db.table("syncState").get("link")) as { watermark: number };
          const rows = await device.db.outbox.where(":id").above(link.watermark).toArray();
          const records = (await device.db.table("syncRecords").toArray()) as { key: string; planned: number; shadow?: unknown; blocked?: string }[];
          console.log("DEVICE", n, JSON.stringify(await device.engine.status()), JSON.stringify({
            outbox: rows.map((r) => [r.entityType, r.op, r.entityId]),
            records: records.filter((r) => r.planned || r.shadow || r.blocked),
            ops: await device.db.table("syncOps").toArray(),
          }).slice(0, 3000));
        }
      }
      if (open)
        for (const [n, device] of devices.entries()) {
          for (const entry of await device.engine.listRecovery()) console.log("REC", n, entry.kind, entry.type, entry.localId, entry.code ?? "", JSON.stringify(entry.local)?.slice(0, 150));
          for (const series of await device.db.table("taskRecurrences").toArray()) {
            const record = (await device.db.table("syncRecords").where("localKey").equals(`TASK|${series.taskId}`).first()) as { deleted?: boolean; rev?: number } | undefined;
            console.log("SERIES", n, series.id, "master", series.taskId, "row", !!(await device.db.table("tasks").get(series.taskId)), "serverDeleted", record?.deleted, record?.rev);
          }
        }
      {
        const views = await Promise.all(devices.map(snapshot));
        for (const [n, view] of views.entries())
          for (const task of view.tasks) {
            const first = views[0]!.tasks.find((t) => t.id === task.id);
            if (first && JSON.stringify(first) !== JSON.stringify(task)) {
              for (const [m, device] of devices.entries()) {
                const record = (await device.db.table("syncRecords").where("localKey").equals(`TASK|${String(task.id)}`).first()) as Record<string, unknown> | undefined;
                console.log("DIFF dev", n, "from dev", m, JSON.stringify((await snapshot(device)).tasks.find((t) => t.id === task.id)), "rec", JSON.stringify({ rev: record?.rev, base: record?.base, planned: record?.planned, shadow: !!record?.shadow, blocked: record?.blocked, cmd: record?.lastCommand }), "occ", JSON.stringify((await device.db.table("taskRecurrenceOccurrences").where("taskId").equals(String(task.id)).first())?.exception));
              }
              break;
            }
          }
      }
      expect(open).toBe(0);
      const [a, b, c] = [await snapshot(devices[0]!), await snapshot(devices[1]!), await snapshot(devices[2]!)];
      expect(b).toEqual(a);
      expect(c).toEqual(a);
      expect(a.tasks.length + a.goals.length).toBeGreaterThan(5);
      expect(a.projectTasks).toHaveLength(2);
      // Exactly once: no goal title and no plain task title appears twice.
      for (const list of [a.tasks.filter((t) => !t.series), a.goals]) expect(new Set(list.map((r) => `${r.title}|${"date" in r ? r.date : ""}`)).size).toBe(list.length);
      for (const device of devices) {
        expect((await device.engine.status()).refused).toEqual([]);
        expect((await device.engine.status()).held).toEqual([]);
      }
    });
  }
});
