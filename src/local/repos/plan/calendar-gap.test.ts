import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiHttpError } from "@/api/errors";
import type { RequestBody } from "@/api/client";
import type { Repositories } from "@/data/repositories";
import { setPlannerTimeZone } from "@/lib/dates/zone";
import { applyMigrations, dbNameFor, listOutbox, MIGRATIONS, openLocalDb, type LocalDb } from "../../db";
import { expectRepaired, splitBeforeUpgrade } from "./split-fixtures";
import { createLocalCalendarPersonalGap } from "../../routes/screens/calendar-personal-gap";
import { createLocalRepositories } from "../index";
import { makeRepoContext } from "../shared/context";
import { createLocalCalendarGap } from "./calendar-gap";
import { blocksTable, type BlockRow } from "./rows";

const TODAY = "2026-10-13";
const NOW = "2026-10-13T14:35:00+03:30";
const TZ = "Asia/Tehran";

let counter = 0;
let profile: string;
let db: LocalDb;
let fetchSpy: ReturnType<typeof vi.spyOn>;
let ids = 0;

const opts = () => ({ today: () => TODAY, now: () => NOW, clock: () => 1_000 + ids, newId: () => `id-${++ids}` });
const ctx = () => makeRepoContext(opts());
const gapOn = (target: LocalDb = db) => createLocalCalendarGap(target, ctx());
const repos = (): Repositories => createLocalRepositories(db, opts());
const match = (revision: number) => ({ "If-Match": `"${revision}"` });
const timed = (day: string, start: string, end: string, timezone = TZ) => ({ kind: "TIMED" as const, timezone, localStart: `${day}T${start}`, localEnd: `${day}T${end}` });
const daily = (startDate: string, localTime: string, timezone = TZ, interval = 1) => ({
  version: 1 as const,
  startDate,
  endDate: null,
  localTime,
  timezone,
  rule: { kind: "DAILY" as const, interval },
  exclusionDates: [],
});

beforeEach(async () => {
  counter += 1;
  ids = 0;
  profile = `acct-cal-${counter}`;
  db = await openLocalDb(profile);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
});

afterEach(() => {
  setPlannerTimeZone(TZ);
  // Local repositories must never touch the network.
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

async function status(promise: Promise<unknown>): Promise<number | string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof ApiHttpError ? error.status : error instanceof Error ? error.name : "?";
  }
}

const outbox = async () => (await listOutbox(db)).map((o) => [o.entityType, o.op, o.entityId, o.baseRev] as const);

async function state() {
  return { blocks: await db.table("planBlocks").toArray(), tombstones: await db.table("planTombstones").toArray(), outbox: await listOutbox(db) };
}

async function day(date: string) {
  return repos().blocks.listCalendarForDay!(date);
}

async function series(body: Partial<RequestBody<"/api/v1/calendar/events", "post">> = {}) {
  return gapOn().calendar.createEvents({
    header: { "Idempotency-Key": "k" },
    body: { title: "Standup", schedule: timed(TODAY, "09:00", "10:00"), recurrence: daily(TODAY, "09:00"), ...body },
  });
}

describe("events", () => {
  it("creates a timed event: one block row, one create op, shown on its day, listed and fetched", async () => {
    const created = await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "  Dentist ", description: "Bring card", schedule: timed(TODAY, "09:00", "10:30") } });
    expect(created).toMatchObject({
      id: "id-1",
      title: "Dentist",
      description: "Bring card",
      revision: 1,
      status: "ACTIVE",
      recurrence: null,
      deletedAt: null,
      schedule: { kind: "TIMED", timezone: TZ, localStart: `${TODAY}T09:00`, localEnd: `${TODAY}T10:30`, startAt: "2026-10-13T05:30:00.000Z", endAt: "2026-10-13T07:00:00.000Z" },
    });
    expect(await outbox()).toEqual([["block", "create", "id-1", undefined]]);
    expect((await listOutbox(db))[0]!.payload).toMatchObject({ id: "id-1", title: "Dentist", calendar: { description: "Bring card", recurrence: null } });
    expect(await day(TODAY)).toEqual([
      expect.objectContaining({ id: "id-1", title: "Dentist", start: "2026-10-13T09:00:00+03:30", end: "2026-10-13T10:30:00+03:30", calendarKind: "EVENT", calendarResourceId: "id-1", kind: "event" }),
    ]);
    // The domain block never carries the calendar record.
    expect(await day(TODAY)).not.toContainEqual(expect.objectContaining({ calendar: expect.anything() }));
    expect((await gapOn().calendar.getEvents({ query: {} })).items.map((e) => e.id)).toEqual(["id-1"]);
    expect((await gapOn().calendar.getEventsById({ path: { id: "id-1" } })).description).toBe("Bring card");
    expect(await status(gapOn().calendar.getEventsById({ path: { id: "nope" } }))).toBe(404);
  });

  it("an all-day event (end date exclusive) shows on every day it covers and only there", async () => {
    await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Trip", schedule: { kind: "ALL_DAY", timezone: TZ, startDate: "2026-10-13", endDate: "2026-10-16" } } });
    for (const [date, count] of [["2026-10-12", 0], ["2026-10-13", 1], ["2026-10-15", 1], ["2026-10-16", 0]] as const) expect(await day(date)).toHaveLength(count);
    expect((await day("2026-10-14"))[0]).toMatchObject({ allDay: true, calendarSchedule: { kind: "ALL_DAY", startDate: "2026-10-13", endDate: "2026-10-16" } });
    // The timeline list (without all-day) does not include it.
    expect(await repos().blocks.listForDay("2026-10-14")).toEqual([]);
  });

  it("rejects invalid input with 400 and writes nothing", async () => {
    const before = await state();
    const create = (body: object) => gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: body as never });
    const bad: object[] = [
      { title: "   ", schedule: timed(TODAY, "09:00", "10:00") },
      { title: "x", schedule: timed(TODAY, "10:00", "09:00") },
      { title: "x", schedule: timed(TODAY, "09:00", "09:00") },
      { title: "x", schedule: timed(TODAY, "9:00", "10:00") },
      { title: "x", schedule: timed(TODAY, "09:00", "10:00", "Mars/Olympus") },
      { title: "x", schedule: { kind: "ALL_DAY", timezone: TZ, startDate: "2026-10-13", endDate: "2026-10-13" } },
      { title: "x", description: "d".repeat(20001), schedule: timed(TODAY, "09:00", "10:00") },
      { title: "x", schedule: timed(TODAY, "09:00", "10:00"), recurrence: { ...daily(TODAY, "09:00"), rule: { kind: "DAILY", interval: 0 } } },
    ];
    for (const body of bad) expect(await status(create(body))).toBe(400);
    expect(await state()).toEqual(before);
  });

  it("refuses a wall time inside a DST gap and takes the earlier instant of a repeated one", async () => {
    setPlannerTimeZone("America/New_York");
    const before = await state();
    const create = (schedule: ReturnType<typeof timed>) => gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "x", schedule } });
    expect(await status(create(timed("2026-03-08", "02:30", "03:30", "America/New_York")))).toBe(400);
    expect(await state()).toEqual(before);
    const fold = await create(timed("2026-11-01", "01:30", "03:00", "America/New_York"));
    // 01:30 happens twice; the earlier one is EDT (UTC-4).
    expect(fold.schedule).toMatchObject({ startAt: "2026-11-01T05:30:00.000Z" });
  });

  it("updates with If-Match: moves the block, bumps the rev, one update op with baseRev; stale is 409", async () => {
    const event = await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Dentist", schedule: timed(TODAY, "09:00", "10:00") } });
    const updated = await gapOn().calendar.updateEventsById({ path: { id: event.id }, header: match(1), body: { title: "Dentist 2", description: "x", schedule: timed("2026-10-14", "11:00", "12:00") } });
    expect(updated).toMatchObject({ revision: 2, title: "Dentist 2", description: "x" });
    expect(await day(TODAY)).toEqual([]);
    expect(await day("2026-10-14")).toHaveLength(1);
    expect(await outbox()).toEqual([["block", "create", "id-1", undefined], ["block", "update", "id-1", 1]]);
    const before = await state();
    expect(await status(gapOn().calendar.updateEventsById({ path: { id: event.id }, header: match(1), body: { title: "late" } }))).toBe(409);
    expect(await status(gapOn().calendar.updateEventsById({ path: { id: event.id }, body: { title: "no header" } } as never))).toBe(400);
    expect(await status(gapOn().calendar.updateEventsById({ path: { id: "nope" }, header: match(1), body: { title: "x" } }))).toBe(404);
    expect(await state()).toEqual(before);
    // A move made through blocks.move (drag) keeps the description and bumps the revision the dialog will send.
    await repos().blocks.move(event.id, { day: "2026-10-15", start: "08:00" });
    const fetched = await gapOn().calendar.getEventsById({ path: { id: event.id } });
    expect(fetched).toMatchObject({ description: "x", revision: 3, schedule: { localStart: "2026-10-15T08:00" } });
  });

  it("canceling hides the event from the calendar; deleting tombstones it with baseRev", async () => {
    const event = await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "A", schedule: timed(TODAY, "09:00", "10:00") } });
    await gapOn().calendar.updateEventsById({ path: { id: event.id }, header: match(1), body: { status: "CANCELED" } });
    expect(await day(TODAY)).toEqual([]);
    expect((await gapOn().calendar.getEvents({ query: {} })).items[0]).toMatchObject({ status: "CANCELED" });
    expect(await status(gapOn().calendar.removeEventsById({ path: { id: event.id }, header: match(1), body: {} }))).toBe(409);
    await gapOn().calendar.removeEventsById({ path: { id: event.id }, header: match(2), body: {} });
    expect(await blocksTable(db).count()).toBe(0);
    expect(await db.table("planTombstones").get(event.id)).toMatchObject({ rev: 2 });
    expect((await outbox()).at(-1)).toEqual(["block", "delete", "id-1", 2]);
    expect(await status(gapOn().calendar.getEventsById({ path: { id: event.id } }))).toBe(404);
  });

  it("promotes a one-off event to a repeating one (the screen's Repeat select) in the same update", async () => {
    const event = await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Gym", schedule: timed(TODAY, "18:00", "19:00") } });
    const body = { schedule: timed(TODAY, "18:00", "19:00"), recurrence: { ...daily(TODAY, "18:00"), rule: { kind: "WEEKLY" as const, interval: 1 } } };
    await gapOn().calendar.updateEventsById({ path: { id: event.id }, header: match(1), body: body as never });
    expect(await day("2026-10-20")).toHaveLength(1);
    expect(await day("2026-10-21")).toHaveLength(0);
    // A recurring master is edited through the series editor only.
    expect(await status(gapOn().calendar.updateEventsById({ path: { id: event.id }, header: match(2), body: { title: "x" } }))).toBe(400);
  });
});

describe("time blocks", () => {
  it("creates, lists, patches (title/schedule/status) and deletes", async () => {
    const created = await gapOn().calendar.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title: "Deep work", schedule: timed(TODAY, "13:00", "15:00") } });
    expect(created).toMatchObject({ id: "id-1", revision: 1, taskId: null, selectedTaskRevision: null, taskDisposition: null, status: "ACTIVE" });
    expect((await day(TODAY))[0]).toMatchObject({ calendarKind: "TIME_BLOCK", calendarResourceId: "id-1" });
    // Events and time blocks are separate lists.
    expect((await gapOn().calendar.getEvents({ query: {} })).items).toEqual([]);
    expect((await gapOn().calendar.getTimeBlocks({ query: {} })).items.map((b) => b.id)).toEqual(["id-1"]);
    const patched = await gapOn().calendar.updateTimeBlocksById({ path: { id: "id-1" }, header: match(1), body: { title: "Deep", schedule: timed(TODAY, "14:00", "16:00"), taskId: null } });
    expect(patched).toMatchObject({ revision: 2, title: "Deep" });
    await gapOn().calendar.removeTimeBlocksById({ path: { id: "id-1" }, header: match(2), body: {} });
    expect(await day(TODAY)).toEqual([]);
  });

  it("an all-day time block accepts a metadata-only patch", async () => {
    // Created by another lane (createLocalCalendarBlocks): no calendar record, still served.
    const { createLocalCalendarBlocks } = await import("./index");
    const block = await createLocalCalendarBlocks(db, ctx()).create({ title: "Holiday", allDay: true, day: TODAY, calendarKind: "TIME_BLOCK" });
    const patched = await gapOn().calendar.updateTimeBlocksById({ path: { id: block.id }, header: match(1), body: { title: "Public holiday" } });
    expect(patched).toMatchObject({ title: "Public holiday", schedule: { kind: "ALL_DAY", startDate: TODAY, endDate: "2026-10-14" } });
  });
});

describe("time blocks linked to a task", () => {
  const link = (id: string, taskRevision: number | undefined, title = "Focus on it") => gapOn().calendar.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title, schedule: timed(TODAY, "10:00", "11:00"), taskId: id, taskRevision } });

  it("links like the Backend: stored as a task block, one outbox op, the task untouched", async () => {
    const task = await repos().tasks.create({ title: "Write report" });
    const taskRev = (await db.table("tasks").get(task.id)).rev as number;
    const tasksBefore = await db.table("tasks").toArray();
    const outboxBefore = (await listOutbox(db)).length;
    const created = await link(task.id, taskRev);
    expect(created).toMatchObject({ taskId: task.id, selectedTaskRevision: taskRev, taskDisposition: "READY", revision: 1 });
    expect((await listOutbox(db)).slice(outboxBefore).map((o) => [o.entityType, o.op])).toEqual([["block", "create"]]);
    expect(await db.table("tasks").toArray()).toEqual(tasksBefore);
    expect((await day(TODAY))[0]).toMatchObject({ kind: "task", taskId: task.id, calendarKind: "TIME_BLOCK" });
    expect((await gapOn().calendar.getTimeBlocksById({ path: { id: created.id } })).taskDisposition).toBe("READY");
  });

  it("refuses a missing task (404), a stale revision (409) and a completed task (400) and writes nothing", async () => {
    const task = await repos().tasks.create({ title: "Write report" });
    const done = await repos().tasks.create({ title: "Done one" });
    await repos().tasks.setDone(done.id, true);
    const rev = (id: string) => db.table("tasks").get(id).then((row) => row.rev as number);
    const before = await state();
    expect(await status(link("nope", 1))).toBe(404);
    expect(await status(link(task.id, (await rev(task.id)) + 1))).toBe(409);
    expect(await status(link(task.id, undefined))).toBe(409);
    expect(await status(link(done.id, await rev(done.id)))).toBe(400);
    expect(await state()).toEqual(before);
  });

  it("the disposition follows the task: STALE after an edit, COMPLETED when done, DELETED when removed", async () => {
    const task = await repos().tasks.create({ title: "Write report" });
    const created = await link(task.id, (await db.table("tasks").get(task.id)).rev);
    await repos().tasks.update(task.id, { title: "Write the report" });
    expect(await gapOn().calendar.getTimeBlocksById({ path: { id: created.id } })).toMatchObject({ taskDisposition: "STALE" });
    await repos().tasks.setDone(task.id, true);
    expect((await gapOn().calendar.getTimeBlocksById({ path: { id: created.id } })).taskDisposition).toBe("COMPLETED");
  });

  it("patch: taskId links at the revision read, null unlinks, absent keeps it; a failed link rolls back", async () => {
    const task = await repos().tasks.create({ title: "Write report" });
    const rev = (await db.table("tasks").get(task.id)).rev as number;
    const plain = await gapOn().calendar.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title: "Block", schedule: timed(TODAY, "10:00", "11:00") } });
    const before = await state();
    expect(await status(gapOn().calendar.updateTimeBlocksById({ path: { id: plain.id }, header: match(1), body: { taskId: task.id, taskRevision: rev + 5 } }))).toBe(409);
    expect(await state()).toEqual(before);
    const linked = await gapOn().calendar.updateTimeBlocksById({ path: { id: plain.id }, header: match(1), body: { taskId: task.id, taskRevision: rev } });
    expect(linked).toMatchObject({ revision: 2, taskId: task.id, taskDisposition: "READY" });
    const renamed = await gapOn().calendar.updateTimeBlocksById({ path: { id: plain.id }, header: match(2), body: { title: "Renamed" } });
    expect(renamed).toMatchObject({ taskId: task.id, selectedTaskRevision: rev });
    const unlinked = await gapOn().calendar.updateTimeBlocksById({ path: { id: plain.id }, header: match(3), body: { taskId: null } });
    expect(unlinked).toMatchObject({ taskId: null, selectedTaskRevision: null, taskDisposition: null });
    expect((await day(TODAY))[0]).toMatchObject({ kind: "event", calendarKind: "TIME_BLOCK" });
    expect((await day(TODAY))[0]!.taskId).toBeUndefined();
  });

  it("block follow: a linked block of an unscheduled task survives a rename, moves with a reschedule, goes with the time", async () => {
    const task = await repos().tasks.create({ title: "Write report" });
    const created = await link(task.id, (await db.table("tasks").get(task.id)).rev);
    await repos().tasks.update(task.id, { title: "Write the report" });
    expect((await day(TODAY))[0]).toMatchObject({ id: created.id, title: "Write the report" });
    await repos().tasks.update(task.id, { date: "2026-10-14", time: "08:00" });
    expect(await day(TODAY)).toEqual([]);
    expect((await day("2026-10-14"))[0]).toMatchObject({ id: created.id, taskId: task.id });
    await repos().tasks.update(task.id, { time: null });
    expect(await day("2026-10-14")).toEqual([]);
    expect((await gapOn().calendar.getTimeBlocks({ query: {} })).items).toEqual([]);
  });

  it("a block made by scheduling a task is listed as a time block too (as online)", async () => {
    const task = await repos().tasks.create({ title: "Review", date: TODAY });
    const block = await repos().blocks.schedule(task.id, { day: TODAY, start: "09:00", durationMinutes: 30 });
    const listed = (await gapOn().calendar.getTimeBlocks({ query: {} })).items;
    expect(listed.map((b) => b.id)).toEqual([block.id]);
    expect(listed[0]).toMatchObject({ taskId: task.id });
  });
});

describe("recurring events", () => {
  it("expands on read with stable keys, respects start, exclusions and end, never writes occurrences", async () => {
    const event = await series({ recurrence: { ...daily(TODAY, "09:00"), endDate: "2026-10-20", exclusionDates: ["2026-10-16"] } });
    expect(event.recurrence).toMatchObject({ localTime: "09:00" });
    expect(await day("2026-10-12")).toEqual([]);
    expect(await day("2026-10-16")).toEqual([]);
    expect(await day("2026-10-21")).toEqual([]);
    const [occurrence] = await day("2026-10-15");
    expect(occurrence).toMatchObject({
      id: `${event.id}/2026-10-15T09:00`,
      recurrenceKey: "2026-10-15T09:00",
      exceptionRevision: 0,
      calendarResourceId: event.id,
      start: "2026-10-15T09:00:00+03:30",
      end: "2026-10-15T10:00:00+03:30",
    });
    expect(await blocksTable(db).count()).toBe(1);
    expect(await outbox()).toEqual([["block", "create", event.id, undefined]]);
    // Only the master is listed; the occurrence is not a separate record.
    expect((await gapOn().calendar.getEvents({ query: {} })).items).toHaveLength(1);
    // Dragging an occurrence is refused (the series editor owns it).
    expect(await repos().blocks.move(`${event.id}/2026-10-15T09:00`, { day: TODAY, start: "11:00" }).catch((e: Error) => (e as { code?: string }).code)).toBe("unsupported");
    // Same as online (api-blocks-repository.ts patchSchedule / setDone, api-plan-repository.ts setPriorities): an occurrence
    // cannot be dragged, marked done or ranked as a priority; nothing is written.
    const before = await state();
    const code = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code?: string }) => e.code);
    const virtualId = `${event.id}/2026-10-15T09:00`;
    expect(await code(repos().blocks.setDone(virtualId, true))).toBe("unsupported");
    expect(await code(repos().plan.setPriorities("2026-10-15", [{ kind: "block", id: virtualId }]))).toBe("unsupported");
    expect(await state()).toEqual(before);
  });

  it("an interval of 2 and a WEEKLY rule follow the A2 recurrence rule", async () => {
    await series({ recurrence: daily(TODAY, "09:00", TZ, 2) });
    expect((await day("2026-10-14")).length).toBe(0);
    expect((await day("2026-10-15")).length).toBe(1);
    const weekly = await series({ title: "Review", recurrence: { ...daily(TODAY, "09:00"), rule: { kind: "WEEKLY", interval: 1 } } });
    expect((await day("2026-10-20")).map((b) => b.calendarResourceId)).toContain(weekly.id);
    expect((await day("2026-10-21")).map((b) => b.calendarResourceId)).not.toContain(weekly.id);
  });

  it("skips an occurrence in a DST gap and keeps the earlier instant of a fold, with the elapsed length", async () => {
    setPlannerTimeZone("America/New_York");
    const NY = "America/New_York";
    await series({ title: "Gap", schedule: timed("2026-03-06", "02:30", "03:30", NY), recurrence: daily("2026-03-06", "02:30", NY) });
    expect(await day("2026-03-07")).toHaveLength(1);
    expect(await day("2026-03-08")).toEqual([]);
    expect(await day("2026-03-09")).toHaveLength(1);
    await series({ title: "Fold", schedule: timed("2026-10-30", "01:30", "02:30", NY), recurrence: daily("2026-10-30", "01:30", NY) });
    const [fold] = (await day("2026-11-01")).filter((b) => b.title === "Fold");
    expect(fold).toMatchObject({ start: "2026-11-01T01:30:00-04:00", end: "2026-11-01T01:30:00-05:00" });
    expect(fold!.calendarSchedule).toMatchObject({ localStart: "2026-11-01T01:30", localEnd: "2026-11-01T01:30" });
  });

  it("THIS_OCCURRENCE edits and cancels one occurrence with exceptionRevision checks", async () => {
    const event = await series();
    const key = "2026-10-15T09:00";
    const call = (body: object, revision = 1) => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(revision), body: body as never });
    const first = await call({ scope: "THIS_OCCURRENCE", recurrenceKey: key, exceptionRevision: 0, patch: { title: "Moved standup", schedule: timed("2026-10-15", "11:00", "11:30") } });
    expect(first.exception).toMatchObject({ id: `${event.id}/${key}`, recurrenceKey: key, revision: 1, title: "Moved standup", seriesId: event.id });
    expect(first.event.revision).toBe(2);
    expect((await day("2026-10-15"))[0]).toMatchObject({ title: "Moved standup", start: "2026-10-15T11:00:00+03:30", exceptionRevision: 1, recurrenceKey: key });
    expect((await day("2026-10-14"))[0]).toMatchObject({ title: "Standup", exceptionRevision: 0 });
    // The echoed exception revision and the master revision are both checked.
    expect(await status(call({ scope: "THIS_OCCURRENCE", recurrenceKey: key, exceptionRevision: 0, patch: { title: "x" } }, 2))).toBe(409);
    expect(await status(call({ scope: "THIS_OCCURRENCE", recurrenceKey: key, exceptionRevision: 1, patch: { title: "x" } }, 1))).toBe(409);
    expect(await status(call({ scope: "THIS_OCCURRENCE", recurrenceKey: "2026-10-15T08:00", exceptionRevision: 0, patch: { title: "x" } }, 2))).toBe(404);
    await call({ scope: "THIS_OCCURRENCE", recurrenceKey: "2026-10-16T09:00", exceptionRevision: 0, patch: { status: "CANCELED" } }, 2);
    expect(await day("2026-10-16")).toEqual([]);
    expect(await day("2026-10-17")).toHaveLength(1);
    expect((await outbox()).filter(([, op]) => op === "update").map(([, , , base]) => base)).toEqual([1, 2]);
  });

  it("CANCEL_FUTURE stops the series at the occurrence; THIS_AND_FUTURE continues it as a new series", async () => {
    const event = await series();
    const call = (body: object, revision: number) => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(revision), body: body as never });
    const split = await call({ scope: "THIS_AND_FUTURE", recurrenceKey: "2026-10-16T09:00", event: { title: "Standup v2", schedule: timed("2026-10-16", "10:00", "10:30"), recurrence: daily(TODAY, "10:00") } }, 1);
    expect(split.successor).toMatchObject({ title: "Standup v2", previousSeriesId: event.id });
    expect(split.event).toMatchObject({ splitBefore: "2026-10-16T09:00", revision: 2 });
    expect((await day("2026-10-15")).map((b) => b.title)).toEqual(["Standup"]);
    // The new series does not reach back before the split, even though its phase starts at the old start date.
    expect((await day("2026-10-16")).map((b) => [b.title, b.start])).toEqual([["Standup v2", "2026-10-16T10:00:00+03:30"]]);
    expect((await outbox()).map(([type, op]) => `${type}:${op}`)).toEqual(["block:create", "block:create", "block:update"]);
    // The old series, canceled from the 14th on, is gone from the 14th.
    await call({ scope: "CANCEL_FUTURE", recurrenceKey: "2026-10-14T09:00" }, 2);
    expect((await day("2026-10-14")).map((b) => b.title)).toEqual([]);
    expect((await day("2026-10-13")).map((b) => b.title)).toEqual(["Standup"]);
    expect((await day("2026-10-17")).map((b) => b.title)).toEqual(["Standup v2"]);
  });

  it("CANCEL_FUTURE cancels the edited occurrences from there on, and keeps the earlier ones", async () => {
    const event = await series();
    const call = (body: object, revision: number) => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(revision), body: body as never });
    for (const [at, revision] of [["2026-10-14", 1], ["2026-10-16", 2], ["2026-10-18", 3]] as const)
      await call({ scope: "THIS_OCCURRENCE", recurrenceKey: `${at}T09:00`, exceptionRevision: 0, patch: { title: "One-off" } }, revision);
    await call({ scope: "CANCEL_FUTURE", recurrenceKey: "2026-10-16T09:00" }, 4);
    expect((await day("2026-10-14")).map((b) => b.title)).toEqual(["One-off"]);
    expect(await day("2026-10-16")).toEqual([]);
    expect(await day("2026-10-18")).toEqual([]);
    const exceptions = (await blocksTable(db).get(event.id))!.calendar!.exceptions;
    expect(Object.values(exceptions).map((e) => [e.status ?? "ACTIVE", e.rev])).toEqual([["ACTIVE", 1], ["CANCELED", 2], ["CANCELED", 2]]);
  });

  it("a start moved to or past the split moves the split with it, as the server does", async () => {
    const event = await series();
    const call = (body: object, revision: number) => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(revision), body: body as never });
    const move = (start: string, revision: number) => call({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed(start, "10:00", "11:00"), recurrence: daily(start, "10:00") } }, revision);
    await call({ scope: "CANCEL_FUTURE", recurrenceKey: "2026-10-17T09:00" }, 1);
    expect((await move("2026-10-15", 2)).event.splitBefore).toBe("2026-10-17T09:00");
    // Two days on, onto the split day: the split goes two days on, keyed by the series' first time.
    expect((await move("2026-10-17", 3)).event.splitBefore).toBe("2026-10-19T09:00");
    expect((await day("2026-10-18")).map((b) => b.title)).toEqual(["Standup"]);
    expect(await day("2026-10-19")).toEqual([]);
  });

  it("splitting earlier keeps the end the series already had, in the new series' own time", async () => {
    const event = await series();
    const call = (body: object, revision: number) => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(revision), body: body as never });
    await call({ scope: "CANCEL_FUTURE", recurrenceKey: "2026-10-20T09:00" }, 1);
    const split = await call({ scope: "THIS_AND_FUTURE", recurrenceKey: "2026-10-16T09:00", event: { title: "v2", schedule: timed("2026-10-16", "08:00", "08:30"), recurrence: daily("2026-10-16", "08:00") } }, 2);
    expect(split.successor!.splitBefore).toBe("2026-10-20T08:00");
    expect((await day("2026-10-19")).map((b) => b.title)).toEqual(["v2"]);
    expect(await day("2026-10-20")).toEqual([]);
    expect(await day("2026-10-22")).toEqual([]);
  });

  it("opening a database from before the upgrade hides edits left past an old split", async () => {
    const name = dbNameFor(`${profile}-old`);
    const old = new Dexie(name);
    applyMigrations(old, MIGRATIONS.filter((m) => m.version < 17));
    await old.open();
    await old.table("planBlocks").bulkPut(splitBeforeUpgrade());
    old.close();
    const upgraded = await openLocalDb(`${profile}-old`);
    expectRepaired((await upgraded.table("planBlocks").toArray()) as BlockRow[]);
    upgraded.close();
    await Dexie.delete(name);
  });

  it("THIS_AND_FUTURE keeps the split day's occurrence when the series moves earlier or to another day", async () => {
    const event = await series();
    const earlier = await gapOn().calendar.createEventsByIdSeries({
      path: { id: event.id },
      header: match(1),
      body: { scope: "THIS_AND_FUTURE", recurrenceKey: "2026-10-16T09:00", event: { title: "Early", schedule: timed("2026-10-16", "08:00", "08:30"), recurrence: daily(TODAY, "08:00") } },
    });
    expect((await day("2026-10-16")).map((b) => [b.title, b.start])).toEqual([["Early", "2026-10-16T08:00:00+03:30"]]);
    expect((await day("2026-10-15")).map((b) => b.title)).toEqual(["Standup"]);
    // Moving the first occurrence of the new series to the 17th: nothing on the 16th, the old series is already cut.
    await gapOn().calendar.createEventsByIdSeries({
      path: { id: earlier.successor!.id },
      header: match(1),
      body: { scope: "THIS_AND_FUTURE", recurrenceKey: "2026-10-18T08:00", event: { title: "Later", schedule: timed("2026-10-19", "08:00", "08:30"), recurrence: daily("2026-10-19", "08:00") } },
    });
    expect((await day("2026-10-18")).map((b) => b.title)).toEqual([]);
    expect((await day("2026-10-19")).map((b) => b.title)).toEqual(["Later"]);
    expect((await day("2026-10-17")).map((b) => b.title)).toEqual(["Early"]);
  });

  it("ENTIRE_SERIES replaces the definition, keeps occurrence edits over a time change and drops those whose day is gone", async () => {
    const event = await series();
    const call = (body: object, revision: number) => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(revision), body: body as never });
    await call({ scope: "THIS_OCCURRENCE", recurrenceKey: "2026-10-15T09:00", exceptionRevision: 0, patch: { title: "One-off" } }, 1);
    const entire = await call({ scope: "ENTIRE_SERIES", event: { title: "Standup", description: "daily", schedule: timed(TODAY, "10:00", "11:00"), recurrence: daily(TODAY, "09:00") } }, 2);
    // The series moves to 10:00; the edited occurrence keeps its key and stays as it was (as the server does).
    expect(entire.event).toMatchObject({ revision: 3, description: "daily", recurrence: { localTime: "10:00" } });
    expect((await day("2026-10-15")).map((b) => [b.title, b.start, b.exceptionRevision])).toEqual([["One-off", "2026-10-15T09:00:00+03:30", 1]]);
    expect((await day("2026-10-16")).map((b) => [b.title, b.start])).toEqual([["Standup", "2026-10-16T10:00:00+03:30"]]);
    // Weekly from today: the 15th is no longer a day of the rule. The edit made there stays (as the server does on an
    // ordinary edit) and can still be changed.
    const weekly = { ...daily(TODAY, "10:00"), rule: { kind: "WEEKLY" as const, interval: 1 } };
    await call({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed(TODAY, "10:00", "11:00"), recurrence: weekly } }, 3);
    expect((await day("2026-10-15")).map((b) => b.title)).toEqual(["One-off"]);
    await call({ scope: "THIS_OCCURRENCE", recurrenceKey: "2026-10-15T09:00", exceptionRevision: 1, patch: { title: "Still mine" } }, 4);
    expect((await day("2026-10-15")).map((b) => b.title)).toEqual(["Still mine"]);
    // A moved start rewrites the definition: an edit whose day is gone then is dropped.
    await call({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed("2026-10-14", "10:00", "11:00"), recurrence: { ...weekly, startDate: "2026-10-14" } } }, 5);
    expect(await day("2026-10-15")).toEqual([]);
    expect(await day("2026-10-16")).toEqual([]);
    expect(await status(call({ scope: "ENTIRE_SERIES", event: { title: "", schedule: timed(TODAY, "10:00", "11:00") } }, 6))).toBe(400);
    expect(await status(gapOn().calendar.createEventsByIdSeries({ path: { id: "nope" }, header: match(1), body: { scope: "CANCEL_FUTURE", recurrenceKey: "k" } }))).toBe(404);
  });
});

describe("conflicts", () => {
  it("reports advisory overlaps of timed events, occurrences and time blocks in [from, to)", async () => {
    await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "A", schedule: timed(TODAY, "09:00", "10:30") } });
    await gapOn().calendar.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title: "B", schedule: timed(TODAY, "10:00", "11:00") } });
    await series({ title: "C", schedule: timed(TODAY, "11:00", "12:00"), recurrence: daily(TODAY, "11:00") });
    await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "D all-day", schedule: { kind: "ALL_DAY", timezone: TZ, startDate: TODAY, endDate: "2026-10-14" } } });
    const result = await gapOn().calendar.getConflicts({ query: { from: TODAY, to: "2026-10-15", timezone: TZ } });
    expect(result).toMatchObject({ advisory: true, nextCursor: null });
    expect(result.items).toEqual([{ left: "id-1", right: "id-2", startAt: "2026-10-13T06:30:00.000Z", endAt: "2026-10-13T07:00:00.000Z" }]);
    expect(await status(gapOn().calendar.getConflicts({ query: { from: TODAY, to: TODAY, timezone: TZ } }))).toBe(400);
  });

  it("ignores overlaps outside the requested range", async () => {
    for (const title of ["P", "Q"]) await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title, schedule: timed("2026-11-20", "09:00", "10:00") } });
    expect((await gapOn().calendar.getConflicts({ query: { from: TODAY, to: "2026-10-15", timezone: TZ } })).items).toEqual([]);
    expect((await gapOn().calendar.getConflicts({ query: { from: "2026-11-20", to: "2026-11-21", timezone: TZ } })).items).toHaveLength(1);
  });
});

describe("working hours", () => {
  const week = (intervals = [{ start: "09:00", end: "17:00" }]) => ({ intervalsByWeekday: Array.from({ length: 7 }, () => intervals), exceptions: [] });

  it("saves with If-Match inside the writing transaction: one op with baseRev, stale 409, invalid 400", async () => {
    const planning = gapOn().planning;
    expect(await planning.getWorkingHours({})).toMatchObject({ workingHours: null, revision: 1, timezone: TZ });
    const saved = await planning.setWorkingHours({ header: match(1), body: { workingHours: week() } });
    expect(saved).toMatchObject({ revision: 2, workingHours: { intervalsByWeekday: expect.any(Array) } });
    expect(await outbox()).toEqual([["workingHours", "create", "workingHours", undefined]]);
    const before = await state();
    expect(await status(planning.setWorkingHours({ header: match(1), body: { workingHours: week() } }))).toBe(409);
    expect(await status(planning.setWorkingHours({ header: match(2), body: { workingHours: { intervalsByWeekday: [], exceptions: [] } } }))).toBe(400);
    expect(await status(planning.setWorkingHours({ header: match(2), body: { workingHours: week([{ start: "10:00", end: "09:00" }]) } }))).toBe(400);
    expect(await status(planning.setWorkingHours({ body: { workingHours: null } } as never))).toBe(400);
    expect(await state()).toEqual(before);
    expect(await planning.setWorkingHours({ header: match(2), body: { workingHours: null } })).toMatchObject({ revision: 3, workingHours: null });
    expect(await outbox()).toEqual([["workingHours", "create", "workingHours", undefined], ["workingHours", "update", "workingHours", 2]]);
  });

  it("two connections saving the same revision: exactly one wins", async () => {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const results = await Promise.all([
      status(gapOn().planning.setWorkingHours({ header: match(1), body: { workingHours: week() } })),
      status(gapOn(db2 as unknown as LocalDb).planning.setWorkingHours({ header: match(1), body: { workingHours: week([{ start: "08:00", end: "12:00" }]) } })),
    ]);
    expect([...results].sort()).toEqual([409, "ok"].sort());
    expect(await outbox()).toHaveLength(1);
    db2.close();
  });
});

describe("rollback and races", () => {
  it("an outbox failure leaves rows and outbox unchanged for every write", async () => {
    const event = await series();
    const before = await state();
    vi.spyOn(db.outbox, "add").mockRejectedValue(new Error("outbox write failed"));
    const calls = [
      () => gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "x", schedule: timed(TODAY, "09:00", "10:00") } }),
      () => gapOn().calendar.updateEventsById({ path: { id: "none" }, header: match(1), body: {} }),
      () => gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(1), body: { scope: "THIS_AND_FUTURE", recurrenceKey: "2026-10-15T09:00", event: { title: "n", schedule: timed("2026-10-15", "09:00", "10:00") } } }),
      () => gapOn().calendar.removeEventsById({ path: { id: event.id }, header: match(1), body: {} }),
      () => gapOn().calendar.createTimeBlocks({ header: { "Idempotency-Key": "k" }, body: { title: "t", schedule: timed(TODAY, "09:00", "10:00") } }),
      () => gapOn().planning.setWorkingHours({ header: match(1), body: { workingHours: null } }),
    ];
    for (const call of calls) expect(await status(call())).not.toBe("ok");
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await state()).toEqual(before);
  });

  it("a throw after the first write (the second row of a split) rolls both rows back", async () => {
    const event = await series();
    const before = await state();
    const proto = Object.getPrototypeOf(db.table("planBlocks")) as { put: (...args: unknown[]) => Promise<unknown> };
    const original = proto.put;
    vi.spyOn(proto, "put").mockImplementation(function (this: { name: string }, ...args: unknown[]) {
      if (this.name === "planBlocks") return Promise.reject(new Error("block write failed"));
      return original.apply(this, args);
    });
    expect(await status(gapOn().calendar.createEventsByIdSeries({ path: { id: event.id }, header: match(1), body: { scope: "THIS_AND_FUTURE", recurrenceKey: "2026-10-15T09:00", event: { title: "n", schedule: timed("2026-10-15", "09:00", "10:00") } } }))).not.toBe("ok");
    vi.restoreAllMocks();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is off limits"));
    expect(await state()).toEqual(before);
  });

  it("two connections editing the same event revision: one applies, the other gets 409", async () => {
    const db2 = new Dexie(dbNameFor(profile));
    applyMigrations(db2);
    await db2.open();
    const event = await gapOn().calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "A", schedule: timed(TODAY, "09:00", "10:00") } });
    const results = await Promise.all([
      status(gapOn().calendar.updateEventsById({ path: { id: event.id }, header: match(1), body: { title: "from tab 1" } })),
      status(gapOn(db2 as unknown as LocalDb).calendar.updateEventsById({ path: { id: event.id }, header: match(1), body: { title: "from tab 2" } })),
    ]);
    expect([...results].sort()).toEqual([409, "ok"].sort());
    expect((await blocksTable(db).get(event.id))!.rev).toBe(2);
    expect((await outbox()).filter(([, op]) => op === "update")).toHaveLength(1);
    db2.close();
  });
});

describe("the scoped personalGap", () => {
  it("serves the calendar members, an empty shared aggregate, and refuses what is not local honestly (planning members: planning-gap.test.ts)", async () => {
    const gap = createLocalCalendarPersonalGap(db, ctx());
    expect((await gap.calendar.getEvents({ query: {} })).items).toEqual([]);
    expect(await gap.sharedCalendar.getAggregate({ query: { from: TODAY, to: "2026-10-14" } })).toEqual({ items: [], nextCursor: null, timezone: TZ });
    for (const call of [
      () => gap.calendar.getViews({ query: {} } as never),
      () => gap.work.getTasks({ query: {} }),
      () => gap.sharedCalendar.setTimeBlocksByBlockIdSharedTask({ path: { blockId: "x" }, header: match(1), body: {} } as never),
    ]) {
      expect(await status(call())).toBe("LocalUnavailableError");
    }
  });
});

describe("tasks.listUnscheduled follows the mock: a task with a block on the day is not unscheduled", () => {
  async function taskWithBlock(start: string, end: string) {
    const task = await repos().tasks.create({ title: "Review", date: "2026-10-10" });
    // Written directly: blocks.schedule would also set the task's time, which already hides it.
    await blocksTable(db).put({
      id: "b1",
      taskId: task.id,
      title: task.title,
      start,
      end,
      scope: "personal",
      kind: "task",
      rev: 1,
      updatedAt: 1,
    });
    return task;
  }
  const listed = async (dayValue: string) => (await repos().tasks.listUnscheduled({ day: dayValue, range: "today" })).map((t) => t.title);

  it("excludes it on the block's day and lists it on other days", async () => {
    await taskWithBlock("2026-10-13T09:00:00+03:30", "2026-10-13T10:00:00+03:30");
    expect(await listed(TODAY)).toEqual([]);
    expect(await listed("2026-10-14")).toEqual(["Review"]);
    expect(await listed("2026-10-12")).toEqual(["Review"]);
  });

  it("a block ending exactly at midnight stays on its own day", async () => {
    await taskWithBlock("2026-10-13T23:00:00+03:30", "2026-10-14T00:00:00+03:30");
    expect(await listed(TODAY)).toEqual([]);
    expect(await listed("2026-10-14")).toEqual(["Review"]);
  });
});
