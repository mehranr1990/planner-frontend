/* "Recover as new" (AT-B23) with two devices against the real server. */
import { describe, expect, it } from "vitest";
// First: it installs IndexedDB before anything loads Dexie.
import { createAccount, createDevice, type Device } from "./device";
import { getPlannerToday } from "@/data/clock";
import { createLocalNotesRepository } from "@/local/repos/notes/notes-repo";
import { createLocalCalendarBlocks } from "@/local/repos/plan/calendar-blocks";
import { makeRepoContext } from "@/local/repos/shared/context";

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const device of devices) await device.run();
};
const today = getPlannerToday();
type Row = Record<string, never>;
const rows = async (d: Device, table: string) => (await d.db.table(table).toArray()) as Row[];
const titled = async (d: Device, table: string, title: string) => (await rows(d, table)).filter((r) => (r as { title?: string }).title === title);

async function pair(seed: (a: Device) => Promise<void>) {
  const account = await createAccount();
  const a = await createDevice(account);
  await seed(a);
  await a.turnOn();
  await a.run();
  const b = await createDevice(account);
  await b.turnOn();
  await settle(b, a);
  return { a, b };
}
const copies = async (d: Device) => (await d.engine.listRecovery()).filter((e) => e.kind !== "conflict" && e.kind !== "refused");
const only = async (d: Device) => {
  const all = await copies(d);
  expect(all.map((e) => `${e.kind}:${e.type}`)).toHaveLength(1);
  return all[0]!;
};
const clean = async (d: Device) => {
  // Nothing left planned or queued either.
  expect((await d.run()).state).toBe("synced");
  const s = await d.engine.status();
  expect({ held: s.held, refused: s.refused, waiting: s.waiting, differs: s.differs, unapplied: s.unapplied, conflicts: s.conflicts }).toEqual({ held: [], refused: [], waiting: [], differs: [], unapplied: [], conflicts: 0 });
};

const richTask = async (d: Device) => {
  const task = await d.repos.tasks.create({ title: "Trip", date: today });
  await d.repos.tasks.update(task.id, { labels: ["travel"], checklist: [{ id: crypto.randomUUID(), title: "passport", done: true }] } as never);
  await d.repos.tasks.addNote(task.id, "window seat");
  return task.id;
};
const expectRich = async (d: Device, id: string, title: string, items: string[]) => {
  const task = (await d.db.table("tasks").get(id)) as { title: string; checklist?: { id: string; title: string; done: boolean }[]; notes?: { body: string }[]; labels?: string[] };
  expect(task.title).toBe(title);
  expect((task.checklist ?? []).map((i) => `${i.title}:${i.done}`).sort()).toEqual(items);
  expect((task.notes ?? []).map((n) => n.body)).toContain("window seat");
  expect(task.labels).toEqual(["travel"]);
};

describe("Recover as new against the real server", () => {
  it("deleted there, edited here: one new task with its checklist and note, however often it is clicked; the original stays deleted", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await richTask(d)));
    await a.repos.tasks.remove([id]);
    await b.repos.tasks.update(id, { title: "Trip to Shiraz", checklist: [...((await b.db.table("tasks").get(id)) as { checklist: never[] }).checklist, { id: crypto.randomUUID(), title: "tickets", done: false }] } as never);
    await settle(a, b);
    const entry = await only(b);
    expect(entry.kind).toBe("deleted-elsewhere");
    expect(await b.db.table("tasks").get(id)).toBeUndefined();

    const [one, two] = await Promise.all([b.engine.recoverAsNew(entry.id), b.engine.recoverAsNew(entry.id)]);
    const three = await b.engine.recoverAsNew(entry.id);
    expect(one).toMatchObject({ ok: true });
    const made = (one as { localId: string }).localId;
    expect([two, three].map((r) => (r as { localId: string }).localId)).toEqual([made, made]);
    expect(made).not.toBe(id);
    await settle(b, a);
    for (const d of [a, b]) {
      expect(await d.db.table("tasks").get(id)).toBeUndefined();
      expect((await rows(d, "tasks")).length).toBe(1);
      await expectRich(d, made, "Trip to Shiraz", ["passport:true", "tickets:false"]);
      await clean(d);
    }
  });

  it("deleted here, edited there: recovered with a lost response and a restart, once", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await richTask(d)));
    await b.repos.tasks.update(id, { title: "Trip north" });
    await b.run();
    await a.repos.tasks.remove([id]);
    await settle(a, b);
    const entry = await only(a);
    expect(entry.kind).toBe("delete-kept-remote");
    const made = (await a.engine.recoverAsNew(entry.id)) as { ok: true; localId: string };
    expect(made.ok).toBe(true);
    a.state.fault = "drop-push-response";
    await a.run().catch(() => undefined);
    a.restart();
    await settle(a, b);
    for (const d of [a, b]) {
      expect((await rows(d, "tasks")).length).toBe(1);
      await expectRich(d, made.localId, "Trip north", ["passport:true"]);
      await clean(d);
    }
  });

  it("a deletion of an item nobody else touched leaves no copy on either device", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await richTask(d)));
    await a.repos.tasks.remove([id]);
    await settle(a, b);
    expect(await copies(a)).toEqual([]);
    expect(await copies(b)).toEqual([]);
    expect(await b.db.table("tasks").get(id)).toBeUndefined();
  });

  it("only a checklist item was added to a task deleted elsewhere: it is kept, not lost with the deletion", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await richTask(d)));
    await a.repos.tasks.remove([id]);
    await a.run();
    await b.repos.tasks.update(id, { checklist: [...((await b.db.table("tasks").get(id)) as { checklist: never[] }).checklist, { id: crypto.randomUUID(), title: "only new", done: false }] } as never);
    await settle(b, a);
    const entry = await only(b);
    const made = (await b.engine.recoverAsNew(entry.id)) as { ok: true; localId: string };
    expect(made.ok).toBe(true);
    await settle(b, a);
    await expectRich(a, made.localId, "Trip", ["only new:false", "passport:true"]);
    await clean(a);
    await clean(b);
  });

  it("deleted here while only a note was added there: the deleting device is offered the task with that note", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await richTask(d)));
    await b.repos.tasks.addNote(id, "added on b");
    await b.run();
    await a.repos.tasks.remove([id]);
    await settle(a, b);
    const entry = await only(a);
    const made = (await a.engine.recoverAsNew(entry.id)) as { ok: true; localId: string };
    expect(made.ok).toBe(true);
    await settle(a, b);
    const task = (await b.db.table("tasks").get(made.localId)) as { notes: { body: string }[] };
    expect(task.notes.map((n) => n.body).sort()).toEqual(["added on b", "window seat"]);
    await clean(a);
  });

  it("a crash inside the recovery leaves nothing; the next click makes one copy", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await richTask(d)));
    await a.repos.tasks.remove([id]);
    await a.run();
    await b.repos.tasks.update(id, { title: "edited" });
    await settle(b, a);
    const entry = await only(b);
    const boom = () => {
      throw new Error("killed");
    };
    // The last write of the transaction fails: everything before it must go with it.
    b.db.table("syncRecovery").hook("updating", boom);
    await expect(b.engine.recoverAsNew(entry.id)).rejects.toThrow();
    b.db.table("syncRecovery").hook("updating").unsubscribe(boom);
    expect(await rows(b, "tasks")).toEqual([]);
    expect((await copies(b))[0]!.recoveredAs).toBeUndefined();
    b.restart();
    expect(await b.engine.recoverAsNew(entry.id)).toMatchObject({ ok: true });
    await settle(b, a);
    expect((await titled(a, "tasks", "edited")).length).toBe(1);
    await clean(b);
  });

  it("note, event and label", async () => {
    let note = "", event = "", task = "";
    const notes = (d: Device) => createLocalNotesRepository(d.db, makeRepoContext());
    const { a, b } = await pair(async (d) => {
      note = (await notes(d).notes.create({ body: { title: "Plan", content: { format: "MARKDOWN", version: 1, content: "first" } } } as never)).id;
      event = (await createLocalCalendarBlocks(d.db, makeRepoContext()).create({ title: "Talk", day: today, start: "15:00", durationMinutes: 30 })).id;
      task = (await d.repos.tasks.create({ title: "Holder", labels: ["travel"] } as never)).id;
    });
    const rev = async (table: string, id: string, d: Device) => ((await d.db.table(table).get(id)) as { rev: number }).rev;
    await notes(a).notes.removeById({ path: { id: note }, header: { "If-Match": `"${await rev("notesNotes", note, a)}"` } } as never);
    await createLocalCalendarBlocks(a.db, makeRepoContext()).remove(event);
    await a.run();
    await notes(b).notes.updateById({ path: { id: note }, header: { "If-Match": `"${await rev("notesNotes", note, b)}"` }, body: { content: { format: "MARKDOWN", version: 1, content: "second" } } } as never);
    const block = (await b.db.table("planBlocks").get(event)) as Record<string, unknown>;
    await b.db.table("planBlocks").put({ ...block, title: "Talk moved", rev: (block.rev as number) + 1 });
    await b.db.outbox.add({ entityType: "block", entityId: event, operation: "update", createdAt: Date.now() } as never);
    await settle(b, a);
    const all = await copies(b);
    expect(all.map((e) => e.type).sort()).toEqual(["CALENDAR_EVENT", "NOTE"]);
    for (const entry of all) expect(await b.engine.recoverAsNew(entry.id)).toMatchObject({ ok: true });
    await settle(b, a);
    for (const d of [a, b]) {
      const live = (await rows(d, "notesNotes")) as unknown as { id: string; note: { state: string; content: { content: string } } }[];
      expect(live.filter((r) => r.note.state !== "DELETED").map((r) => r.note.content.content)).toEqual(["second"]);
      expect(live.find((r) => r.id === note)!.note.state).toBe("DELETED");
      expect((await rows(d, "planBlocks")).map((r) => (r as unknown as { title: string }).title)).toEqual(["Talk moved"]);
      expect(await d.db.table("planBlocks").get(event)).toBeUndefined();
      await clean(d);
    }
    expect(task).toBeTruthy();
  });

  it("a project task and its checklist; a deleted project is a refusal, a missing task too", async () => {
    let pid = "", taskId = "", loose = "";
    const { a, b } = await pair(async (d) => {
      const project = await d.repos.projectCreate.create({ name: "R", key: "RECV", template: "kanban", startDate: "", endDate: "" });
      pid = project.id;
      const phase = (await d.repos.milestones.listPhases(pid))[0]!;
      taskId = (await d.repos.projectTasks.create(pid, { title: "work", phaseId: phase.id })).id;
      await d.repos.projectWork.addChecklistItem(pid, taskId, "step");
      loose = (await d.repos.tasks.create({ title: "Loose", checklist: [] } as never)).id;
      await d.repos.tasks.update(loose, { checklist: [{ id: crypto.randomUUID(), title: "one", done: false }] } as never);
    });
    await a.repos.projectTasks.remove(pid, [taskId]);
    await a.run();
    await b.repos.projectTasks.update(pid, taskId, { title: "work edited" }, ((await b.db.table("projectTasks").get(taskId)) as { rev: number }).rev);
    await settle(b, a);
    const entry = (await copies(b)).find((e) => e.type === "PROJECT_TASK")!;
    const made = (await b.engine.recoverAsNew(entry.id)) as { ok: true; localId: string };
    expect(made).toMatchObject({ ok: true });
    await settle(b, a);
    expect((await rows(a, "projectTasks")).map((r) => (r as unknown as { title: string }).title)).toEqual(["work edited"]);
    expect(((await a.db.table("projectTaskChecklists").get(made.localId)) as { items: { title: string }[] }).items.map((i) => i.title)).toEqual(["step"]);
    await clean(a);
    await clean(b);

    // A checklist item of a task that no longer exists anywhere: refused, and nothing is written.
    const item = ((await a.db.table("tasks").get(loose)) as { checklist: { id: string }[] }).checklist[0]!;
    await a.db.table("syncRecovery").put({ id: "orphan", recordKey: `CHECKLIST|${item.id}`, kind: "deleted-elsewhere", type: "CHECKLIST", localId: `gone/${item.id}`, at: 0, local: { taskId: crypto.randomUUID(), title: "one", done: false, position: 0 }, remote: null, base: null });
    const count = (await rows(a, "tasks")).length;
    expect(await a.engine.recoverAsNew("orphan")).toEqual({ ok: false, reason: "parent" });
    expect((await rows(a, "tasks")).length).toBe(count);
  });
});
