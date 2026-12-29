/* The last coverage gaps, two devices against the real server: the device-only history, board, log and link data. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import { createAccount, createDevice, ORIGIN, PASSWORD, type Device } from "./device";
import { describe, expect, it } from "vitest";
import { getPlannerToday } from "@/data/clock";
import { createProjectLifecycle } from "@/local/sync/project-lifecycle";
import { createHttpTransport } from "@/local/sync/transport";
import { LOCAL_PERSON } from "@/local/repos/projects/core/rows";

const today = getPlannerToday();
type Row = Record<string, unknown>;
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.run();
};
const clean = async (device: Device) => {
  const status = await device.engine.status();
  expect({ held: status.held, refused: status.refused, conflicts: status.conflicts, waiting: status.waiting, stays: status.stays ?? [], recovery: await device.engine.listRecovery() }).toEqual({
    held: [], refused: [], conflicts: 0, waiting: [], stays: [], recovery: [],
  });
};
const rows = async (device: Device, table: string): Promise<Row[]> => (await device.db.table(table).toArray()) as Row[];
const one = async (device: Device, table: string, id: string) => (await device.db.table(table).get(id)) as Row;
const second = async (account: Awaited<ReturnType<typeof createAccount>>) => {
  const b = await createDevice(account);
  await b.turnOn();
  await settle(b);
  return b;
};
const content = (list: Row[]) =>
  list
    .map((row) => JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => !["rev", "updatedAt", "id"].includes(k)).sort(([a], [b]) => a.localeCompare(b)))))
    .sort();

const setLinks = async (device: Device, id: string, links: unknown[]) => {
  const row = (await one(device, "tasks", id)) as Row & { rev: number };
  await device.db.transaction("rw", [device.db.table("tasks"), device.db.table("outbox")], async () => {
    await device.db.table("tasks").put({ ...row, links, rev: row.rev + 1 });
    await device.db.table("outbox").add({ opId: crypto.randomUUID(), entityType: "task", entityId: id, op: "update", baseRev: row.rev, payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 } as never);
  });
};

describe("closed gaps", () => {
  it("un-sorts a capture, and archives one sorted into something deleted before it was sent", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const gone = await a.repos.inbox.capture({ text: "becomes a task that is deleted" });
    const kept = await a.repos.inbox.capture({ text: "sorted then taken back" });
    const task = await a.repos.tasks.create({ title: "Doomed" });
    const other = await a.repos.tasks.create({ title: "Stays" });
    const rev = async (table: string, id: string) => (await one(a, table, id)).rev as number;
    await a.repos.inbox.convert!(gone.id, { action: "LINK_TASK", targetId: task.id, targetRevision: await rev("tasks", task.id) } as never);
    await a.repos.tasks.remove([task.id]);
    await a.turnOn();
    await settle(a);
    await clean(a);

    await a.repos.inbox.convert!(kept.id, { action: "LINK_TASK", targetId: other.id, targetRevision: await rev("tasks", other.id) } as never);
    await settle(a);
    const b = await second(account);
    expect((await one(b, "captureInbox", kept.id)).state).toBe("processed");
    expect((await one(b, "captureInbox", gone.id)).state).toBe("archived");
    await a.repos.inbox.restore([kept.id]);
    a.state.fault = "drop-push-response";
    await a.run();
    await settle(a, b);
    await clean(a);
    await clean(b);
    for (const device of [a, b]) expect((await one(device, "captureInbox", kept.id)).state).toBe("untriaged");
    expect(await one(b, "tasks", other.id)).toBeDefined();
  });

  it("keeps link order, journal history and a status note's time on both devices", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const task = await a.repos.tasks.create({ title: "Links" });
    const link = (id: string) => ({ id, kind: "url", label: id.slice(0, 1), url: `https://example.test/${id}` });
    const ids = ["ffffffff-0000-4000-8000-000000000001", "11111111-0000-4000-8000-000000000002"];
    // Links have no local writer: written as the app's row shape.
    await setLinks(a, task.id, ids.map(link));
    await a.repos.journal.saveEntry(today, { text: "first words" });
    await a.repos.journal.saveEntry(today, { text: "second words" });
    await a.repos.journal.checkIn(today, { mood: 4, energy: "high" });
    const project = await a.repos.projectCreate.create({ name: "Note", key: "NOTE", template: "blank", startDate: "", endDate: "" });
    await a.repos.projects.setStatus(project.id, { health: "on-track", note: "on plan" });
    const written = (await one(a, "projects", project.id)).statusNote as { at: string };
    await a.turnOn();
    await settle(a);
    const b = await second(account);
    await settle(a, b);
    await clean(a);
    await clean(b);

    for (const device of [a, b]) expect(((await one(device, "tasks", task.id)).links as Row[]).map((l) => l.id)).toEqual(ids);
    const history = async (device: Device) => (await rows(device, "notesJournalRevisions")).sort((x, y) => (x.rev as number) - (y.rev as number)).map((r) => [(r.entry as Row).text, (r.entry as Row).mood, r.at]);
    expect((await history(a)).map((h) => h[0])).toContain("first words");
    expect(await history(b)).toEqual(await history(a));
    expect((await one(b, "projects", project.id)).statusNote).toMatchObject({ text: "on plan", at: written.at });

    // A new order chosen on the second device reaches the first.
    await setLinks(b, task.id, [...ids].reverse().map(link));
    await b.repos.journal.saveEntry(today, { text: "third, on b" });
    await settle(b, a);
    await clean(a);
    expect(((await one(a, "tasks", task.id)).links as Row[]).map((l) => l.id)).toEqual([...ids].reverse());
    expect((await history(a)).map((h) => h[0])).toContain("third, on b");
  });

  it("carries a goal review's own time and figures", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const goal = await a.repos.goals.create({ title: "Reviewed" });
    await a.repos.goals.addMilestone(goal.id, { title: "half", dueDay: null });
    const written = "2026-11-01T08:00:00.000Z";
    await a.db.table("captureGoalLog").put({
      id: crypto.randomUUID(), goalId: goal.id, kind: "REVIEW", reflection: "went well", percentage: "25.00", goalRevision: 1, targetText: null, createdAt: written, rev: 1, updatedAt: Date.parse(written),
    });
    // The row the review screen writes, with its outbox entry.
    const row = (await rows(a, "captureGoalLog")).find((r) => r.kind === "REVIEW")!;
    await a.db.outbox.add({ opId: crypto.randomUUID(), entityType: "goalLog", entityId: row.id as string, op: "create", payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 } as never);
    await a.turnOn();
    await settle(a);
    const b = await second(account);
    await settle(a, b);
    await clean(a);
    await clean(b);
    const theirs = (await rows(b, "captureGoalLog")).find((r) => r.kind === "REVIEW")!;
    expect(theirs).toMatchObject({ reflection: "went well", percentage: "25.00", createdAt: written });
  });

  it("carries a Project's device-only logs, board draft and column, closed-task planned time and a task reminder", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    const project = await a.repos.projectCreate.create({ name: "Board", key: "BRD", template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
    const pid = project.id;
    const phase = (await a.repos.milestones.listPhases(pid))[0]!;
    const task = await a.repos.projectTasks.create(pid, { title: "work", phaseId: phase.id, due: "2027-02-01" });
    const closed = await a.repos.projectTasks.create(pid, { title: "done already", phaseId: phase.id });
    const workflow = (await one(a, "projectWorkflows", pid)).workflow as { statuses: { id: string; name: string; category: string }[]; transitions: Record<string, string[]> };
    const done = workflow.statuses.find((s) => s.category === "done")!;
    await a.repos.projectWork.saveAllocation(pid, { taskId: closed.id, accessId: LOCAL_PERSON.id, date: "2027-01-04", plannedMinutes: 40 } as never);
    await a.db.table("projectTasks").update(closed.id, { statusId: done.id });
    await a.repos.workflowDrafts.saveDraft(pid, {
      statuses: [...workflow.statuses, { id: "qa", name: "QA", category: "active" }] as never,
      transitions: { ...workflow.transitions, qa: [done.id] },
    });
    await a.repos.projects.setStatus(pid, { health: "at-risk", note: "late" });
    await a.repos.projectWork.createRegisterItem(pid, { kind: "RISK", title: "Risk", description: "d", severity: "HIGH", mitigation: "m", probability: 60 });
    const reminder = await a.repos.reminders.create({ title: "before due", body: null, taskId: task.id, schedule: { kind: "task", field: "due", offsetMinutes: -60, time: null }, channels: ["inApp"], urgent: false } as never);
    expect((await rows(a, "projectActivity")).length).toBeGreaterThan(0);
    await a.turnOn();
    await settle(a);
    const b = await second(account);
    await settle(a, b);
    await settle(a, b);
    await clean(a);
    await clean(b);

    expect(content(await rows(b, "projectActivity"))).toEqual(content(await rows(a, "projectActivity")));
    expect((await rows(b, "projectRiskHistory")).length).toBe((await rows(a, "projectRiskHistory")).length);
    const draft = async (device: Device) => ((await one(device, "projectWorkflowDrafts", pid)).draft as { statuses: { name: string; category: string }[] }).statuses.map((s) => [s.name, s.category]);
    expect(await draft(b)).toEqual(await draft(a));
    expect((await rows(b, "projectAllocations")).map((r) => [r.taskId, r.date, r.plannedMinutes])).toEqual([[closed.id, "2027-01-04", 40]]);
    expect(await one(b, "habitReminders", reminder.id)).toMatchObject({ title: "before due", taskId: task.id, schedule: { kind: "task", field: "due", offsetMinutes: -60 } });

    // Discarding the draft and removing the reminder on the second device reaches the first.
    await b.db.table("projectWorkflowDrafts").delete(pid);
    await b.db.outbox.add({ opId: crypto.randomUUID(), entityType: "projectWorkflowDraft", entityId: pid, op: "delete", payload: {}, status: "pending", createdAt: Date.now(), attempts: 0 } as never);
    await b.repos.reminders.remove((await b.repos.reminders.list()).find((r) => r.id === reminder.id)!);
    await settle(b, a);
    await clean(a);
    await clean(b);
    expect(await one(a, "projectWorkflowDrafts", pid)).toBeUndefined();
    expect(await one(a, "habitReminders", reminder.id)).toBeUndefined();

    // Deleting the Project waits for the password, offered by the lifecycle the Sync screen uses.
    const lifecycle = (device: Device) =>
      createProjectLifecycle({
        db: device.db,
        engine: device.engine,
        transport: createHttpTransport({
          baseUrl: `http://127.0.0.1:${process.env.SYNC_LIVE_PORT}`,
          fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: ORIGIN, Cookie: account.cookie } }),
        }),
        sessionAccountId: async () => account.id,
      });
    await a.repos.settings.remove(pid, { name: "Board", password: PASSWORD });
    await settle(a);
    expect((await a.engine.status()).waiting.map((w) => w.reason)).toContain("project-delete-needs-password");
    expect(await lifecycle(a).pending()).toEqual([{ projectId: pid, name: "Board", action: "delete" }]);
    await lifecycle(a).remove(pid, PASSWORD);
    await settle(a, b);
    // Deleted in the cloud: the only way back is there, and it is offered.
    expect(await lifecycle(a).pending()).toEqual([{ projectId: pid, name: "Board", action: "restore" }]);
    expect(await lifecycle(b).pending()).toEqual([{ projectId: pid, name: "Board", action: "restore" }]);
    expect((await one(b, "projects", pid)).deletedAt).toBeDefined();
    // The second device restores it, though it did not delete it.
    await lifecycle(b).restore(pid, PASSWORD);
    await settle(a, b);
    await settle(a, b);
    expect((await one(b, "projects", pid)).deletedAt).toBeUndefined();
    await clean(a);
    await clean(b);
  });
});
