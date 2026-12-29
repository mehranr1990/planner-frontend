/* Coverage gaps of individual Projects, two devices against the real server, every field of the rows compared. */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, PASSWORD, type Device } from "./device"; // first: it installs IndexedDB
import { createProjectLifecycle } from "@/local/sync/project-lifecycle";
import { createHttpTransport } from "@/local/sync/transport";
import { restoreRemovedProjectTasks } from "@/local/repos/projects/tasks";
import { makeRepoContext } from "@/local/repos/shared/context";
import { LOCAL_PERSON } from "@/local/repos/projects/core/rows";
import { ORIGIN } from "./device";

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};
const clean = async (device: Device) => {
  const status = await device.engine.status();
  expect({ held: status.held, refused: status.refused, conflicts: status.conflicts, recovery: await device.engine.listRecovery() }).toEqual({ held: [], refused: [], conflicts: 0, recovery: [] });
  return status.waiting.map((w) => `${w.record} ${w.reason}`);
};

type Row = Record<string, unknown>;
/** Local bookkeeping, and what the registry calls derived or device-only. */
const LOCAL = ["rev", "updatedAt", "modifiedAt", "statusBeforeDone", "openedAt", "syncColor", "remote", "serverDeleted"];
const TABLES = [
  "projects", "projectPhases", "projectMilestones", "projectTasks", "projectTaskDetails", "projectTaskComments", "projectTaskDeps", "projectTaskChecklists",
  "projectRisks", "projectFields", "projectDocuments", "projectDocumentVersions", "projectGoals", "projectAllocations", "projectWorkflows",
];
/** Who did it is the server's actor on the other device; a publish count is per device. */
const DIFFERS: Record<string, string[]> = { projectDocumentVersions: ["actorId"], projectRisks: ["seq", "raisedById"], projectTaskComments: ["authorId"] };

async function rows(device: Device, table: string): Promise<Row[]> {
  const all = (await device.db.table(table).toArray()) as Row[];
  const drop = [...LOCAL, ...(DIFFERS[table] ?? [])];
  return all
    .map((row) => {
      const out: Row = Object.fromEntries(Object.entries(row).filter(([key, value]) => !drop.includes(key) && value !== undefined));
      // The instant of a status note is not carried (the server stamps its own change).
      if (table === "projects" && out.statusNote) out.statusNote = (out.statusNote as { text: string }).text;
      if (table === "projectWorkflows") {
        const w = row.workflow as { statuses: { id: string; name: string; category: string }[]; wipLimits?: object; transitionRoles?: object };
        out.workflow = { statuses: w.statuses.map((s) => [s.id, s.name, s.category]).sort(), wipLimits: w.wipLimits ?? {}, transitionRoles: w.transitionRoles ?? {} };
      }
      return out;
    })
    .sort((a, b) => String(a.id ?? a.projectId).localeCompare(String(b.id ?? b.projectId)));
}
async function same(a: Device, b: Device) {
  for (const table of TABLES) {
    // A link or planned time sent again is a new record on the server: only the device that changed it keeps the old local id.
    const comparable = async (device: Device) => {
      const found = await rows(device, table);
      if (table !== "projectTaskDeps" && table !== "projectAllocations") return found;
      return found.map(({ id: _id, ...row }) => row).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
    };
    expect.soft(await comparable(b), table).toEqual(await comparable(a));
  }
}
const personal = async (device: Device, id: string) => {
  const row = (await device.db.table("tasks").get(id)) as Row;
  return Object.fromEntries(["title", "energy", "context", "category", "labels", "checklist", "date", "time", "durationMinutes", "status"].map((key) => [key, row[key] ?? null]));
};
const rev = async (device: Device, table: string, id: string) => (await device.db.table(table).get(id))!.rev as number;

async function seeded(key: string) {
  const account = await createAccount();
  const a = await createDevice(account);
  const project = await a.repos.projectCreate.create({ name: "Gaps", key, template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
  const pid = project.id;
  const phase = (await a.repos.milestones.listPhases(pid))[0]!;
  const milestone = await a.repos.milestones.createMilestone(pid, { title: "M", due: "2027-02-01", phaseId: phase.id });
  const one = await a.repos.projectTasks.create(pid, { title: "one", phaseId: phase.id, priority: "high" });
  const two = await a.repos.projectTasks.create(pid, { title: "two", phaseId: phase.id, due: "2027-01-10" });
  return { account, a, pid, phase, milestone, one, two };
}
const join = async (account: Awaited<ReturnType<typeof createAccount>>) => {
  const b = await createDevice(account);
  await b.turnOn();
  await settle(b);
  return b;
};

describe("Project gaps against the real server", () => {
  it("carries the client attributes, planned time, saved pages and links to a second device", async () => {
    const s = await seeded("ATTR");
    const { a, pid } = s;
    await a.repos.projects.setStatus(pid, { health: "at-risk", note: "careful" });
    await a.repos.settings.update(pid, { initials: "GP" } as never);
    await a.repos.tasks.update(s.one.id, { energy: "high", labels: ["deep"], checklist: [{ id: crypto.randomUUID(), title: "mine", done: true }] } as never);
    await a.repos.tasks.update(s.two.id, { date: null } as never);
    await a.repos.taskDetails.setShowInCalendar(pid, s.two.id, false);
    await a.repos.milestones.createMilestone(pid, { title: "Other", due: null, phaseId: null });
    await a.repos.fields!.save(pid, [{ id: "", name: "Link", type: "url", appliesTo: ["tasks", "risks"], required: true, valueCount: 0 }] as never);
    await a.repos.projectWork.createRegisterItem(pid, { kind: "RISK", title: "Risk", description: "d", severity: "HIGH", mitigation: "m", probability: 60 });
    const risk = (await a.db.table("projectRisks").where("projectId").equals(pid).first())!.id as string;
    await a.repos.projectWork.addRegisterChecklistItem(pid, risk, "step");
    await a.repos.risks.update(pid, risk, { trigger: "late", reviewBy: "2027-01-05" } as never, await rev(a, "projectRisks", risk));
    await a.repos.comments.add(pid, s.one.id, "a comment");
    await a.repos.projectGoals.create(pid, { title: "Aim", horizon: "SHORT_TERM", description: "d", milestoneId: s.milestone.id });
    const page = await a.repos.projectWork.createDocument(pid, { title: "Page", body: "one" });
    await a.repos.projectWork.saveDocument(pid, page.id, { title: "Page", body: "two" }, await rev(a, "projectDocuments", page.id));
    await a.repos.projectWork.saveDocument(pid, page.id, { title: "Page", body: "three" }, await rev(a, "projectDocuments", page.id));
    await a.repos.projectWork.saveAllocation(pid, { taskId: s.one.id, accessId: LOCAL_PERSON.id, date: "2027-01-04", plannedMinutes: 90 } as never);
    await a.repos.schedule.addLink(pid, { predecessorId: s.one.id, successorId: s.two.id, type: "SS", lagDays: 1 });
    await a.repos.schedule.addLink(pid, { predecessorId: s.two.id, successorId: s.milestone.id, type: "FS", lagDays: 0 });
    await a.turnOn();
    await settle(a);
    const waiting = await clean(a);
    // Only the activity entries this device wrote itself stay behind.
    expect(waiting.filter((line) => !line.endsWith("not-synced:activity-log"))).toEqual([]);

    const b = await join(s.account);
    await settle(a, b);
    await clean(b);
    await clean(a);
    await same(a, b);
    expect(await personal(b, s.one.id)).toEqual(await personal(a, s.one.id));
    expect(await personal(b, s.two.id)).toEqual(await personal(a, s.two.id));

    // Changes made on B reach A.
    await b.repos.projects.setStatus(pid, { health: "off-track", note: "late" });
    await b.repos.tasks.update(s.one.id, { energy: "low" } as never);
    await b.repos.projectTasks.update(pid, s.two.id, { milestoneId: s.milestone.id } as never, await rev(b, "projectTasks", s.two.id));
    const link = (await b.db.table("projectTaskDeps").toArray()).find((row) => row.successorId === s.two.id)!;
    await b.repos.schedule.updateLink(pid, link.id as string, { type: "FF", lagDays: 0 });
    await b.repos.projectWork.saveAllocation(pid, { taskId: s.one.id, accessId: LOCAL_PERSON.id, date: "2027-01-04", plannedMinutes: 30 } as never);
    await settle(b, a);
    await settle(a, b);
    await clean(b);
    await clean(a);
    await same(a, b);
    expect((await a.db.table("projects").get(pid))!.health).toBe("off-track");
    expect((await personal(a, s.one.id)).energy).toBe("low");
    expect((await a.db.table("projectTasks").get(s.two.id))!.milestoneId).toBe(s.milestone.id);
    expect((await a.db.table("projectTaskDeps").toArray()).find((row) => row.successorId === s.two.id)?.type).toBe("FF");
    expect((await a.db.table("projectAllocations").toArray()).map((row) => row.plannedMinutes)).toEqual([30]);

    // A third device starting fresh gets the same.
    const c = await join(s.account);
    await settle(c);
    await clean(c);
    await same(a, c);
  });

  it("sends an Undo of a task delete as a restore, keeping what hangs under it on both devices", async () => {
    const s = await seeded("UNDO");
    const { a, pid } = s;
    await a.repos.tasks.update(s.one.id, { energy: "high" } as never);
    await a.repos.comments.add(pid, s.one.id, "kept");
    await a.repos.projectWork.addChecklistItem(pid, s.one.id, "step");
    await a.repos.taskDetails.addSubtask(pid, s.one.id, "sub");
    await a.repos.schedule.addLink(pid, { predecessorId: s.one.id, successorId: s.two.id, type: "FS", lagDays: 0 });
    await a.repos.projectWork.saveAllocation(pid, { taskId: s.one.id, accessId: LOCAL_PERSON.id, date: "2027-01-04", plannedMinutes: 60 } as never);
    await a.turnOn();
    await settle(a);
    const b = await join(s.account);
    await settle(a, b);

    await a.repos.projectTasks.remove(pid, [s.one.id]);
    await settle(a, b);
    await clean(a);
    await clean(b);
    expect(await b.db.table("projectTasks").get(s.one.id)).toBeUndefined();

    await restoreRemovedProjectTasks(a.db, makeRepoContext(), pid, [s.one.id]);
    await settle(a, b);
    await settle(a, b);
    await clean(a);
    await clean(b);
    for (const device of [a, b]) {
      expect((await device.db.table("projectTasks").get(s.one.id))?.title).toBe("one");
      expect((await personal(device, s.one.id)).energy).toBe("high");
      expect((await device.db.table("projectTaskComments").toArray()).map((row) => row.body)).toEqual(["kept"]);
      expect((await device.db.table("projectTaskChecklists").get(s.one.id))?.items).toHaveLength(1);
      expect(await device.db.table("projectTaskDeps").count()).toBe(1);
      expect((await device.db.table("projectTaskDetails").get(s.one.id))?.subtasks).toMatchObject([{ title: "sub", done: false }]);
      expect((await device.db.table("projectAllocations").toArray()).map((row) => row.plannedMinutes)).toEqual([60]);
    }
    await same(a, b);
    const c = await join(s.account);
    await settle(c);
    await clean(c);
    await same(a, c);
  });

  it("sends every text of a comment edited between two syncs", async () => {
    const s = await seeded("HIST");
    const { a, pid } = s;
    await a.repos.comments.add(pid, s.one.id, "first");
    const id = (await a.db.table("projectTaskComments").toArray())[0]!.id as string;
    await a.repos.projectWork.editComment(pid, s.one.id, id, "second");
    await a.turnOn();
    await settle(a);
    await a.repos.projectWork.editComment(pid, s.one.id, id, "third");
    await a.repos.projectWork.editComment(pid, s.one.id, id, "fourth");
    await settle(a);
    await clean(a);
    const b = await join(s.account);
    await settle(a, b);
    await clean(b);
    for (const device of [a, b]) {
      const row = (await device.db.table("projectTaskComments").get(id)) as { body: string; versions: { revision: number; body: string }[] };
      expect(row.body).toBe("fourth");
      expect(row.versions.map((v) => `${v.revision}:${v.body}`)).toEqual(["1:first", "2:second", "3:third", "4:fourth"]);
    }
  });

  it("deletes and restores a Project with the password, which is stored nowhere", async () => {
    const s = await seeded("DELP");
    const { a, pid } = s;
    await a.repos.projects.setStatus(pid, { health: "on-track", note: "" });
    await a.repos.projectWork.saveAllocation(pid, { taskId: s.one.id, accessId: LOCAL_PERSON.id, date: "2027-01-04", plannedMinutes: 60 } as never);
    await a.turnOn();
    await settle(a);
    const b = await join(s.account);
    await settle(a, b);
    const lifecycle = (device: Device) =>
      createProjectLifecycle({
        db: device.db,
        engine: device.engine,
        transport: createHttpTransport({
          baseUrl: `http://127.0.0.1:${process.env.SYNC_LIVE_PORT}`,
          fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: s.account.cookie } }),
        }),
        sessionAccountId: async () => s.account.id,
      });

    await expect(lifecycle(a).remove(pid, "wrong-password-123!")).rejects.toThrow();
    expect((await a.db.table("projects").get(pid))!.deletedAt).toBeUndefined();
    await lifecycle(a).remove(pid, PASSWORD);
    await settle(a, b);
    for (const device of [a, b]) expect((await device.db.table("projects").get(pid))!.deletedAt).toBeDefined();

    await lifecycle(a).restore(pid, PASSWORD);
    await settle(a, b);
    await settle(a, b);
    for (const device of [a, b]) {
      expect((await device.db.table("projects").get(pid))!.deletedAt).toBeUndefined();
      expect(await device.db.table("projectTasks").count()).toBe(2);
      expect((await device.db.table("projects").get(pid))!.health).toBe("on-track");
    }
    await clean(a);
    await clean(b);
    // Planned time can be changed again, under the new seat.
    await a.repos.projectWork.saveAllocation(pid, { taskId: s.one.id, accessId: LOCAL_PERSON.id, date: "2027-01-04", plannedMinutes: 45 } as never);
    await settle(a, b);
    await clean(a);
    expect((await b.db.table("projectAllocations").toArray()).map((row) => row.plannedMinutes)).toEqual([45]);
    await same(a, b);

    // Moving the planned time to another day leaves nothing counting on the old one.
    const planned = (await a.db.table("projectAllocations").toArray())[0]!;
    await a.repos.projectWork.saveAllocation(pid, { id: planned.id, taskId: s.one.id, accessId: LOCAL_PERSON.id, date: "2027-01-06", plannedMinutes: 45 } as never);
    await settle(a, b);
    await settle(a, b);
    await clean(a);
    await clean(b);
    const counting = async (device: Device) => (await device.db.table("projectAllocations").toArray()).filter((row) => row.plannedMinutes > 0).map((row) => [row.date, row.plannedMinutes]);
    expect(await counting(a)).toEqual([["2027-01-06", 45]]);
    expect(await counting(b)).toEqual([["2027-01-06", 45]]);
    const c = await join(s.account);
    expect(await counting(c)).toEqual([["2027-01-06", 45]]);

    for (const device of [a, b]) {
      for (const table of device.db.tables) expect(JSON.stringify(await table.toArray()), table.name).not.toContain(PASSWORD);
    }
  });
});

