/* Every type that offers "Recover as new", and the awkward cases around it, against the real server. */
import { describe, expect, it } from "vitest";
// First: it installs IndexedDB before anything loads Dexie.
import { createAccount, createDevice, type Device } from "./device";
import { getPlannerToday } from "@/data/clock";
import { createLocalRemindersRepository } from "@/local/repos/habits/reminders-repo";
import { createLocalJournalRecords } from "@/local/repos/notes/journal-records";
import { createLocalCalendarBlocks } from "@/local/repos/plan/calendar-blocks";
import { createLocalCalendarGap } from "@/local/repos/plan/calendar-gap";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createLocalTaskLabels } from "@/local/repos/tasks/labels-repo";

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const device of devices) await device.run();
};
const today = getPlannerToday();
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
const get = async (d: Device, table: string, id: string): Promise<Row> => d.db.table(table).get(id);
const all = async (d: Device, table: string): Promise<Row[]> => d.db.table(table).toArray();
/** An edit the app makes through a screen this test does not drive: the row and its outbox entry. */
async function touch(d: Device, table: string, id: string, entity: string, change: (row: Row) => void) {
  const row = await get(d, table, id);
  change(row);
  row.rev += 1;
  await d.db.table(table).put(row);
  await d.db.outbox.add({ entityType: entity, entityId: id, op: "update", createdAt: Date.now() } as never);
}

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
const clean = async (d: Device) => {
  // Nothing left planned or queued either.
  expect((await d.run()).state).toBe("synced");
  const s = await d.engine.status();
  expect({ held: s.held, refused: s.refused, waiting: s.waiting, differs: s.differs, unapplied: s.unapplied, conflicts: s.conflicts }).toEqual({ held: [], refused: [], waiting: [], differs: [], unapplied: [], conflicts: 0 });
};
const recover = async (d: Device, type: string) => {
  const found = (await copies(d)).filter((e) => e.type === type);
  expect(found, `one ${type} copy among ${(await copies(d)).map((e) => `${e.kind}:${e.type}`).join()}`).toHaveLength(1);
  const result = await d.engine.recoverAsNew(found[0]!.id);
  expect(result).toMatchObject({ ok: true });
  return (result as { localId: string }).localId;
};

interface Case {
  type: string;
  seed(a: Device): Promise<void>;
  remove(a: Device): Promise<unknown>;
  edit(b: Device): Promise<unknown>;
  /** What a device shows of the live items of this kind; after recovery exactly this. */
  shown(d: Device): Promise<string[]>;
  want: string[];
}

function cases(): Case[] {
  let id = "", pid = "", other = "";
  const project = async (d: Device) => {
    pid = (await d.repos.projectCreate.create({ name: "P", key: `T${Math.floor(Math.random() * 9000) + 1000}`, template: "kanban", startDate: "", endDate: "" })).id;
  };
  const rev = async (d: Device, table: string) => (await get(d, table, id)).rev as number;
  const notes = (d: Device) => createLocalJournalRecords(d.db, makeRepoContext()).journal as any;
  const events = (d: Device) => createLocalCalendarBlocks(d.db, makeRepoContext());
  const labels = (d: Device) => createLocalTaskLabels(d.db, makeRepoContext());
  const timed = { kind: "TIMED", timezone: "Asia/Tehran", localStart: `${today}T08:00`, localEnd: `${today}T08:30` };
  return [
    {
      type: "LABEL",
      seed: async (d) => void (id = (await labels(d).create({ name: "deep" })).id),
      remove: async (d) => labels(d).remove(id),
      edit: async (d) => labels(d).update(id, { color: "#336699" }),
      shown: async (d) => (await all(d, "taskLabels")).map((l) => `${l.name}:${l.color}`),
      want: ["deep:#336699"],
    },
    {
      type: "TIME_BLOCK",
      seed: async (d) => void (id = (await events(d).create({ title: "Block", calendarKind: "TIME_BLOCK", day: today, start: "09:00", durationMinutes: 60 })).id),
      remove: async (d) => events(d).remove(id),
      edit: async (d) => touch(d, "planBlocks", id, "block", (r) => void (r.title = "Block moved")),
      shown: async (d) => (await all(d, "planBlocks")).map((r) => r.title),
      want: ["Block moved"],
    },
    {
      type: "CALENDAR_EVENT",
      seed: async (d) => {
        const gap = createLocalCalendarGap(d.db, makeRepoContext()).calendar;
        id = ((await gap.createEvents({ body: { title: "Standup", schedule: timed, recurrence: { version: 1, startDate: today, endDate: null, localTime: "08:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } } } as never)) as { id: string }).id;
        await gap.createEventsByIdSeries({ path: { id }, header: { "If-Match": `"${await rev(d, "planBlocks")}"` }, body: { scope: "THIS_OCCURRENCE", recurrenceKey: `${today}T08:00`, exceptionRevision: 0, patch: { title: "Just today" } } } as never);
      },
      remove: async (d) => events(d).remove(id),
      edit: async (d) => touch(d, "planBlocks", id, "block", (r) => void (r.title = "Daily sync")),
      shown: async (d) => (await all(d, "planBlocks")).map((r) => `${r.title}|${Object.values(r.calendar.exceptions).map((e: any) => e.title).join()}`),
      want: ["Daily sync|Just today"],
    },
    {
      type: "JOURNAL",
      seed: async (d) => void (id = (await notes(d).create({ body: { content: { format: "MARKDOWN", version: 1, content: "first" } } })).id),
      remove: async (d) => notes(d).removeById({ path: { id }, header: { "If-Match": `"${await rev(d, "notesJournalRecords")}"` } }),
      edit: async (d) => notes(d).updateById({ path: { id }, header: { "If-Match": `"${await rev(d, "notesJournalRecords")}"` }, body: { content: { format: "MARKDOWN", version: 1, content: "second" } } }),
      shown: async (d) => (await all(d, "notesJournalRecords")).filter((r) => !r.deleted).map((r) => r.content),
      want: ["second"],
    },
    {
      type: "CHECKLIST",
      seed: async (d) => {
        id = (await d.repos.tasks.create({ title: "List" })).id;
        other = crypto.randomUUID();
        await d.repos.tasks.update(id, { checklist: [{ id: other, title: "item", done: false }] } as never);
      },
      remove: async (d) => d.repos.tasks.update(id, { checklist: [] } as never),
      edit: async (d) => d.repos.tasks.update(id, { checklist: [{ ...(await get(d, "tasks", id)).checklist[0], title: "item renamed" }] } as never),
      shown: async (d) => ((await get(d, "tasks", id)).checklist ?? []).map((i: Row) => i.title),
      want: ["item renamed"],
    },
    {
      type: "CLIENT_RECORD",
      seed: async (d) => {
        id = (await d.repos.tasks.create({ title: "Noted" })).id;
        await d.repos.tasks.addNote(id, "note");
      },
      remove: async (d) => touch(d, "tasks", id, "task", (r) => void delete r.notes),
      edit: async (d) => touch(d, "tasks", id, "task", (r) => void (r.notes[0].body = "note edited")),
      shown: async (d) => ((await get(d, "tasks", id)).notes ?? []).map((n: Row) => n.body),
      want: ["note edited"],
    },
    {
      type: "PHASE",
      seed: async (d) => {
        await project(d);
        id = (await d.repos.milestones.createPhase(pid, { name: "Extra" } as never)).id;
      },
      remove: async (d) => d.repos.milestones.deletePhase(pid, id),
      edit: async (d) => d.repos.milestones.updatePhase(pid, id, { name: "Extra renamed" } as never),
      shown: async (d) => (await all(d, "projectPhases")).map((p) => p.name).filter((n) => n.startsWith("Extra")),
      want: ["Extra renamed"],
    },
    {
      type: "MILESTONE",
      seed: async (d) => {
        await project(d);
        id = (await d.repos.milestones.createMilestone(pid, { title: "M", due: null, phaseId: null })).id;
      },
      remove: async (d) => d.repos.milestones.deleteMilestone(pid, id),
      edit: async (d) => d.repos.milestones.updateMilestone(pid, id, { title: "M renamed" } as never, await rev(d, "projectMilestones")),
      shown: async (d) => (await all(d, "projectMilestones")).map((m) => m.title),
      want: ["M renamed"],
    },
    {
      type: "PROJECT_DOCUMENT",
      seed: async (d) => {
        await project(d);
        id = (await d.repos.projectWork.createDocument(pid, { title: "Page", body: "one" })).id;
      },
      remove: async (d) => d.repos.projectWork.retireDocument(pid, id, await rev(d, "projectDocuments")),
      edit: async (d) => d.repos.projectWork.saveDocument(pid, id, { title: "Page", body: "two" }, await rev(d, "projectDocuments")),
      shown: async (d) => (await all(d, "projectDocuments")).filter((r) => r.retiredAt === null).map((r) => r.body),
      want: ["two"],
    },
    {
      type: "PROJECT_RISK",
      seed: async (d) => {
        await project(d);
        await d.repos.projectWork.createRegisterItem(pid, { kind: "RISK", title: "Risk", description: "d", severity: "HIGH", mitigation: "m", probability: 60 });
        id = (await all(d, "projectRisks"))[0]!.id;
        await d.repos.projectWork.addRegisterChecklistItem(pid, id, "step");
      },
      remove: async (d) => d.repos.projectWork.deleteRegisterItem(pid, id),
      edit: async (d) => touch(d, "projectRisks", id, "projectRisk", (r) => void (r.title = "Risk renamed")),
      shown: async (d) => (await all(d, "projectRisks")).map((r) => `${r.title}:${(r.checklist ?? []).map((i: Row) => i.text).join()}`),
      want: ["Risk renamed:step"],
    },
    {
      type: "PROJECT_COMMENT",
      seed: async (d) => {
        await project(d);
        const phase = (await d.repos.milestones.listPhases(pid))[0]!;
        other = (await d.repos.projectTasks.create(pid, { title: "work", phaseId: phase.id })).id;
        await d.repos.comments.add(pid, other, "a comment");
        id = (await all(d, "projectTaskComments"))[0]!.id;
      },
      remove: async (d) => d.repos.projectWork.deleteComment(pid, other, id),
      edit: async (d) => d.repos.projectWork.editComment(pid, other, id, "edited comment"),
      shown: async (d) => (await all(d, "projectTaskComments")).map((c) => c.body),
      want: ["edited comment"],
    },
    {
      type: "REMINDER",
      seed: async (d) => {
        const reminders = createLocalRemindersRepository(d.db, makeRepoContext());
        id = (await reminders.create({ title: "Call", body: null, taskId: null, schedule: { kind: "local", day: "2027-03-01", time: "10:00", repeat: null }, channels: ["inApp"], urgent: false } as never)).id;
      },
      remove: async (d) => createLocalRemindersRepository(d.db, makeRepoContext()).remove({ id, revision: await rev(d, "habitReminders") } as never),
      edit: async (d) => touch(d, "habitReminders", id, "reminder", (r) => void (r.title = "Call mum")),
      shown: async (d) => (await all(d, "habitReminders")).map((r) => r.title),
      want: ["Call mum"],
    },
  ];
}

describe("every recoverable type", () => {
  it.each(cases().map((c, i) => [c.type, i] as const))("%s: deleted there, edited here", async (_type, index) => {
    const c = cases()[index]!;
    const { a, b } = await pair(c.seed);
    await c.remove(a);
    await a.run();
    await c.edit(b);
    await settle(b, a);
    await recover(b, c.type);
    await settle(b, a);
    for (const d of [a, b]) {
      expect(await c.shown(d)).toEqual(c.want);
      await clean(d);
    }
  });

  it.each(cases().map((c, i) => [c.type, i] as const))("%s: edited there first, deleted here", async (_type, index) => {
    const c = cases()[index]!;
    const { a, b } = await pair(c.seed);
    await c.edit(b);
    await b.run();
    await c.remove(a);
    await settle(a, b);
    await recover(a, c.type);
    await settle(a, b);
    for (const d of [a, b]) {
      expect(await c.shown(d)).toEqual(c.want);
      await clean(d);
    }
  });
});

const checklisted = async (d: Device) => {
  const task = await d.repos.tasks.create({ title: "Trip", date: today });
  await d.repos.tasks.update(task.id, { checklist: [{ id: crypto.randomUUID(), title: "passport", done: true }] } as never);
  return task.id;
};

describe("around the copy", () => {
  it.each(["title first", "note first"])("title and note both changed there (%s): one copy with both", async (order) => {
    let id = "";
    const { a, b } = await pair(async (d) => void (id = await checklisted(d)));
    const title = () => b.repos.tasks.update(id, { title: "Trip north" });
    const note = () => b.repos.tasks.addNote(id, "added on b");
    await (order === "title first" ? title() : note());
    await b.run();
    await (order === "title first" ? note() : title());
    await b.run();
    await a.repos.tasks.remove([id]);
    await settle(a, b);
    const made = await recover(a, "TASK");
    expect(await copies(a)).toHaveLength(1);
    await settle(a, b);
    const task = await get(b, "tasks", made);
    expect([task.title, task.notes.map((n: Row) => n.body)]).toEqual(["Trip north", ["added on b"]]);
    await clean(a);
  });

  it("deleting an untouched repeating task with a checklist leaves no copy", async () => {
    let id = "";
    const { a, b } = await pair(async (d) => {
      id = await checklisted(d);
      await d.recurrences.create({ taskId: id, definition: { version: 1, startDate: today, endDate: null, localTime: "09:00", timezone: "Asia/Tehran", rule: { kind: "DAILY", interval: 1 }, exclusionDates: [] } });
    });
    const copy = (await all(a, "tasks")).find((t) => t.id !== id && t.recurrenceOccurrenceId);
    await a.repos.tasks.remove([copy ? copy.id : id]);
    await settle(a, b);
    expect(await copies(a)).toEqual([]);
    expect(await copies(b)).toEqual([]);
  });

  it("a Project task comes back with checklist, subtask and comment; only a checklist change is enough for a copy", async () => {
    let pid = "", id = "";
    const { a, b } = await pair(async (d) => {
      pid = (await d.repos.projectCreate.create({ name: "R", key: "RECK", template: "kanban", startDate: "", endDate: "" })).id;
      const phase = (await d.repos.milestones.listPhases(pid))[0]!;
      id = (await d.repos.projectTasks.create(pid, { title: "work", phaseId: phase.id })).id;
      await d.repos.projectWork.addChecklistItem(pid, id, "step");
      await d.repos.taskDetails.addSubtask(pid, id, "sub");
      await d.repos.comments.add(pid, id, "talk");
    });
    await b.repos.projectWork.addChecklistItem(pid, id, "step two");
    await b.run();
    await a.repos.projectTasks.remove(pid, [id]);
    await settle(a, b);
    const made = await recover(a, "PROJECT_TASK");
    await settle(a, b);
    for (const d of [a, b]) {
      expect((await get(d, "projectTaskChecklists", made)).items.map((i: Row) => i.title).sort()).toEqual(["step", "step two"]);
      expect((await get(d, "projectTaskDetails", made)).subtasks.map((i: Row) => i.title)).toEqual(["sub"]);
      expect((await all(d, "projectTaskComments")).filter((c) => c.taskId === made).map((c) => c.body)).toEqual(["talk"]);
      await clean(d);
    }
  });

  it("a deleted project refuses, and nothing is written", async () => {
    let pid = "", id = "";
    const { a, b } = await pair(async (d) => {
      pid = (await d.repos.projectCreate.create({ name: "D", key: "DELP", template: "kanban", startDate: "", endDate: "" })).id;
      id = (await d.repos.milestones.createMilestone(pid, { title: "M", due: null, phaseId: null })).id;
    });
    await a.repos.milestones.deleteMilestone(pid, id);
    await a.run();
    await b.repos.milestones.updateMilestone(pid, id, { title: "edited" } as never, (await get(b, "projectMilestones", id)).rev);
    await settle(b, a);
    const [entry] = await copies(b);
    await b.db.table("projects").update(pid, { deletedAt: Date.now() });
    expect(await b.engine.recoverAsNew(entry!.id)).toEqual({ ok: false, reason: "project" });
    expect(await all(b, "projectMilestones")).toEqual([]);
  });
});
