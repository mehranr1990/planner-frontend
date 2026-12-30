/*
 * Regressions of the P18 review, run through whole sync cycles. The server here is a FAKE written for this file: it
 * copies the Backend rules these cases depend on and proves the client's own logic only.
 */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { openLocalDb, type LocalDb } from "../db";
import { createLocalRepositories } from "../repos/create";
import { hideSplitEdits } from "../repos/plan/series-exceptions";
import { splitBeforeUpgrade } from "../repos/plan/split-fixtures";
import { createLocalCalendarGap } from "../repos/plan/calendar-gap";
import { createLocalInboxRepository } from "../repos/capture/inbox-repo";
import { makeRepoContext } from "../repos/shared/context";
import { matchesDate, type RecurrenceDefinition } from "../rules/recurrence";
import { pageDayOf } from "@/features/brain-dump/domain/brain-dump";
import { addDaysToDay } from "@/lib/dates/clock-time";
import { createSyncEngine } from "./engine";
import { createSyncRegistry } from "./registry";
import { SyncNetworkError, type PullPage, type PushResult, type SyncTransport } from "./transport";
import type { ServerItem } from "./types";

type Data = Record<string, unknown>;
type Op = { clientMutationId: string; operation: string; resourceId?: string; parentId?: string; clientEntryId?: string; baseRevision: number; body: Data };

const AT = "2026-01-01T00:00:00.000Z";
let seq = 0;
const uuid = () => crypto.randomUUID();

function fakeServer() {
  const log: ServerItem[] = [];
  const current = new Map<string, ServerItem>();
  const sent: Op[] = [];
  const get = (entity: string, id: string) => current.get(`${entity}|${id}`)!;
  const data = (entity: string, id: string) => get(entity, id).data as Data;
  const all = (entity: string) => [...current.values()].filter((i) => i.entity === entity && !i.deleted);
  const put = (entity: string, id: string, value: Data | null, sameRevision = false) => {
    const item: ServerItem = { entity, id, revision: (get(entity, id)?.revision ?? 0) + (sameRevision ? 0 : 1), deleted: value === null, data: value };
    current.set(`${entity}|${id}`, item);
    log.push(item);
    return item;
  };
  const exceptionsOf = (id: string) => all("CALENDAR_EVENT").filter((i) => (i.data as Data).seriesId === id);
  const event = (body: Data, extra: Data): Data => {
    const recurrence = (body.recurrence ?? null) as RecurrenceDefinition | null;
    return {
      title: body.title, description: body.description ?? null, status: "ACTIVE", schedule: body.schedule, recurrence, splitBefore: null,
      previousSeriesId: null, seriesId: null, recurrenceKey: null, createdAt: AT,
      versions: recurrence ? [{ identityTime: recurrence.localTime, fromKey: `${recurrence.startDate}T${recurrence.localTime}` }] : [],
      ...extra,
    };
  };

  function series(op: Op): Partial<PushResult> {
    const id = op.resourceId!;
    const master = data("CALENDAR_EVENT", id);
    const body = op.body as Data & { recurrenceKey: string; event: Data; patch: Data; scope: string };
    if (op.operation === "CALENDAR_EVENT_SERIES_REPLACE") {
      const before = (master.recurrence as RecurrenceDefinition).startDate;
      const after = (body.event.recurrence as RecurrenceDefinition).startDate;
      const delta = (Date.parse(after) - Date.parse(before)) / 86_400_000;
      const identity = (master.versions as { identityTime: string }[])[0]!.identityTime;
      let splitBefore = master.splitBefore as string | null;
      const continued = all("CALENDAR_EVENT").some((i) => (i.data as Data).previousSeriesId === id);
      const asked = body.splitBefore as string | undefined;
      if (splitBefore && !continued) {
        if (asked && asked >= splitBefore && asked.slice(11) === identity) splitBefore = asked;
        else if (delta > 0 && after >= splitBefore.slice(0, 10)) splitBefore = `${addDaysToDay(splitBefore.slice(0, 10), delta)}T${identity}`;
      }
      return { resource: put("CALENDAR_EVENT", id, { ...master, ...body.event, description: body.event.description ?? null, splitBefore, versions: [{ identityTime: identity, fromKey: `${after}T${identity}` }] }) };
    }
    if (body.scope === "CANCEL_FUTURE" && master.splitBefore && body.recurrenceKey >= (master.splitBefore as string)) return { status: "REJECTED", error: { code: "CONFLICT" } as never };
    if (body.scope === "ENTIRE_SERIES") return { resource: put("CALENDAR_EVENT", id, { ...master, ...body.event, description: body.event.description ?? null }) };
    const key = body.recurrenceKey;
    const own = exceptionsOf(id).find((i) => (i.data as Data).recurrenceKey === key);
    const rule = master.recurrence as RecurrenceDefinition;
    const bound = master.splitBefore as string | null;
    const past = !!bound && key >= bound && (body.scope !== "THIS_OCCURRENCE" || !own);
    if ((!own && !matchesDate(rule, key.slice(0, 10))) || past) return { status: "REJECTED", error: { code: "NOT_FOUND" } as never };
    if (body.scope === "THIS_OCCURRENCE") {
      const made = put("CALENDAR_EVENT", own?.id ?? op.clientEntryId!, event({ ...body.patch }, { status: body.patch.status, seriesId: id, recurrenceKey: key }));
      return { resource: made, affected: [put("CALENDAR_EVENT", id, master)] };
    }
    const updated = put("CALENDAR_EVENT", id, { ...master, splitBefore: key });
    if (body.scope === "CANCEL_FUTURE") return { resource: updated };
    const next = body.event.recurrence as RecurrenceDefinition;
    const exclusionDates = [...new Set([...next.exclusionDates, ...exceptionsOf(id).map((i) => (i.data as Data).recurrenceKey as string).filter((k) => k >= key).map((k) => k.slice(0, 10))])].sort();
    put("CALENDAR_EVENT", op.clientEntryId!, event({ ...body.event, recurrence: { ...next, exclusionDates } }, { previousSeriesId: id, splitBefore: bound ? `${bound.slice(0, 10)}T${next.localTime}` : null }));
    return { resource: updated, affected: [get("CALENDAR_EVENT", op.clientEntryId!)] };
  }

  const habitEntry = (habitId: string, id: string, body: Data, before?: Data): ServerItem =>
    put("HABIT_ENTRY", id, {
      habitId,
      localDate: body.localDate ?? before!.localDate,
      kind: body.action === "LOG" || body.value !== undefined ? "QUANTITY" : before!.kind,
      value: body.value ?? before?.value ?? null,
      ...(body.measure ? { measure: body.measure } : before?.measure ? { measure: before.measure } : {}),
    });

  function apply(op: Op): Partial<PushResult> {
    const { operation, body } = op;
    const id = op.resourceId ?? uuid();
    switch (operation) {
      case "CALENDAR_EVENT_CREATE":
        return { resource: put("CALENDAR_EVENT", id, event(body, {})) };
      case "CALENDAR_EVENT_SERIES_EDIT":
      case "CALENDAR_EVENT_SERIES_REPLACE":
        return series(op);
      case "HABIT_CREATE":
        return {
          resource: put("HABIT", id, {
            title: body.title, icon: body.icon ?? "DEFAULT", category: body.category ?? null, unitLabel: body.unitLabel ?? null, timeOfDay: body.timeOfDay ?? "ANYTIME", preferredTime: body.preferredTime ?? null,
            reminder: body.reminder ?? null, type: body.type, unit: body.unit,
            schedules: [{ revision: 1, effectiveFrom: (body.schedule as Data | undefined)?.startDate ?? "2026-01-01", target: body.target, status: "ACTIVE", schedule: body.schedule }],
          }),
        };
      case "HABIT_MEASURE_SET": {
        const habit = data("HABIT", id);
        const latest = (habit.schedules as Data[]).at(-1)!;
        // Past entries keep what they were counted in: same revision, more data.
        for (const entry of all("HABIT_ENTRY"))
          if ((entry.data as Data).habitId === id && !(entry.data as Data).measure)
            put("HABIT_ENTRY", entry.id, { ...(entry.data as Data), measure: { type: habit.type, unit: habit.unit, unitLabel: habit.unitLabel, target: latest.target } }, true);
        const revision = get("HABIT", id).revision + 1;
        return { resource: put("HABIT", id, { ...habit, type: body.type, unit: body.unit, unitLabel: body.unitLabel, measureRevision: revision, schedules: [{ ...latest, revision, target: body.target }] }) };
      }
      case "HABIT_LOG":
      case "HABIT_ENTRY_LOG_MEASURED":
        return { resource: habitEntry(op.parentId!, id, body) };
      case "HABIT_CORRECT":
      case "HABIT_ENTRY_CORRECT_MEASURED":
        return { resource: body.void ? put("HABIT_ENTRY", id, null) : habitEntry(op.parentId!, id, body, data("HABIT_ENTRY", id)) };
      case "TASK_CREATE":
        return { resource: put("TASK", id, { title: body.title, description: null, priority: "NONE", energy: null, context: null, parentTaskId: null, scheduledDate: null, plannedStartAt: null, dueAt: body.dueAt ?? null, status: "TODO" }) };
      case "REMINDER_CREATE":
        return { resource: put("REMINDER", id, { ...body, taskId: body.taskId ?? null, state: "ACTIVE", habitId: null, routineId: null }) };
      case "REMINDER_PATCH":
        return { resource: put("REMINDER", id, { ...data("REMINDER", id), ...body }) };
      case "REMINDER_MOVE": {
        const record = put("CLIENT_RECORD", body.recordId as string, { id: body.recordId, slot: "", kind: "REMINDER_LOCAL", key: id, value: body.value });
        return { resource: put("REMINDER", id, { ...data("REMINDER", id), state: "CANCELED", reason: "MOVED" }), affected: [record] };
      }
      case "REMINDER_RETURN": {
        const resource = put("REMINDER", id, { ...data("REMINDER", id), ...(body.patch as Data), state: body.state, reason: null });
        // The server answers revision 1 for a row it no longer has; the feed carries the real one.
        return { resource, affected: [{ ...put("CLIENT_RECORD", body.recordId as string, null), revision: 1 }] };
      }
      case "CLIENT_RECORD_PUT":
        return { resource: put("CLIENT_RECORD", id, { id, slot: "", ...body }) };
      case "CLIENT_RECORD_DELETE":
        return { resource: put("CLIENT_RECORD", id, null) };
      case "CAPTURE_CREATE":
        return { resource: put("CAPTURE", id, { text: body.text, origin: body.origin, state: "INBOX", type: body.type, createdAt: AT }) };
      case "CAPTURE_PATCH":
        return { resource: put("CAPTURE", id, { ...data("CAPTURE", id), ...(body.archive ? { state: "ARCHIVED" } : {}) }) };
      case "CAPTURE_TRIAGE":
        return { resource: put("CAPTURE", id, { ...data("CAPTURE", id), state: "TRIAGED", [body.to === "BRAIN_DUMP" ? "targetBrainDumpDay" : "targetJournalId"]: body.targetId }) };
      case "JOURNAL_CREATE":
        return { resource: put("JOURNAL", id, { ...body, createdAt: AT, recordedAt: AT }) };
      case "BRAIN_DUMP_CREATE":
        return { resource: put("BRAIN_DUMP", id, { day: body.day, savedAt: AT, lines: (body.lines as Data[]).map((l) => ({ ...l, sortedTo: null, sortedDay: null, targetId: null, struck: false })) }) };
      default:
        throw new Error(`fake server: ${operation}`);
    }
  }

  const transport: SyncTransport = {
    status: async () => ({ epoch: "e", entities: [], operations: [] }),
    scopes: async () => [],
    async pull({ cursor }) {
      const from = cursor ? Number(cursor) : 0;
      return { status: "ACTIVE", scopeId: null, phase: cursor ? "INCREMENTAL" : "BOOTSTRAP", reset: !cursor, epoch: "e", cursor: String(log.length), hasMore: false, items: log.slice(from) } satisfies PullPage;
    },
    async push(raw) {
      return (JSON.parse(raw) as { operations: Op[] }).operations.map((op) => {
        sent.push(op);
        return { clientMutationId: op.clientMutationId, status: "APPLIED", originalStatus: null, resultExpired: false, error: null, resource: null, ...apply(op) } as PushResult;
      });
    },
  };
  /** The next push holding this operation is applied, its answer lost; the resend is answered from what was stored. */
  const answers = new Map<string, PushResult>();
  let lost: string | undefined;
  let between: ((results: PushResult[]) => void) | undefined;
  const push = transport.push;
  transport.push = async (raw) => {
    const operations = (JSON.parse(raw) as { operations: Op[] }).operations;
    const replay = operations.map((op) => answers.get(op.clientMutationId));
    if (replay.every(Boolean)) return replay.map((r) => ({ ...r!, status: "DUPLICATE", originalStatus: r!.status }) as PushResult);
    const results = await push(raw);
    if (!operations.some((op) => op.operation === lost)) return results;
    lost = undefined;
    for (const result of results) answers.set(result.clientMutationId, result);
    between?.(results);
    throw new SyncNetworkError();
  };
  const lose = (operation: string, then?: (results: PushResult[]) => void) => void ((lost = operation), (between = then));
  return { transport, sent, data, all, current: get, lose, operations: () => sent.map((op) => op.operation) };
}

async function device(server: ReturnType<typeof fakeServer>) {
  const db = await openLocalDb(`sync-review-${++seq}`);
  const engine = createSyncEngine({ db, registry: createSyncRegistry({ retentionPolicyVersion: async () => "v" }), transport: server.transport, sessionAccountId: async () => "u", storage: null });
  return {
    db,
    engine,
    repos: createLocalRepositories(db),
    async on() {
      const preview = await engine.preview("u");
      await engine.enable({ accountId: "u", confirm: preview.action });
    },
    async run(times = 4) {
      let report = await engine.runOnce();
      for (let i = 1; i < times; i++) report = await engine.runOnce();
      return report;
    },
  };
}
type Device = Awaited<ReturnType<typeof device>>;

/** Everything has arrived: nothing queued, waiting, refused, asked about or only different. */
async function expectSettled(d: Device) {
  const status = await d.engine.status();
  const { watermark } = (await d.db.table("syncState").get("link")) as { watermark: number };
  expect({ waiting: status.waiting, refused: status.refused, conflicts: status.conflicts, differs: status.differs, outbox: await d.db.outbox.where(":id").above(watermark).count(), ops: await d.db.table("syncOps").count() }).toEqual({
    waiting: [], refused: [], conflicts: 0, differs: [], outbox: 0, ops: 0,
  });
}

const day = makeRepoContext().today();
const TZ = "Asia/Tehran";
const timed = (date: string, start: string, end: string) => ({ kind: "TIMED" as const, timezone: TZ, localStart: `${date}T${start}`, localEnd: `${date}T${end}` });
const daily = (startDate: string, localTime = "09:00") => ({ version: 1 as const, startDate, endDate: null, localTime, timezone: TZ, rule: { kind: "DAILY" as const, interval: 1 }, exclusionDates: [] as string[] });
const match = (revision: number) => ({ "If-Match": `"${revision}"` });

async function standup(db: LocalDb) {
  const calendar = createLocalCalendarGap(db, makeRepoContext()).calendar;
  const series = await calendar.createEvents({ header: { "Idempotency-Key": "k" }, body: { title: "Standup", schedule: timed(day, "09:00", "10:00"), recurrence: daily(day) } });
  const call = async (body: object) => {
    const revision = ((await db.table("planBlocks").get(series.id)) as { rev: number }).rev;
    return calendar.createEventsByIdSeries({ path: { id: series.id }, header: match(revision), body: body as never });
  };
  const edit = (offset: number, title: string) => call({ scope: "THIS_OCCURRENCE", recurrenceKey: `${addDaysToDay(day, offset)}T09:00`, exceptionRevision: 0, patch: { title } });
  return { series, call, edit };
}
const titlesOn = async (d: Device, offset: number) => (await d.repos.blocks.listCalendarForDay!(addDaysToDay(day, offset))).map((b) => b.title);
const weekly = () => ({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed(day, "09:00", "10:00"), recurrence: { ...daily(day), rule: { kind: "WEEKLY", interval: 1 } } } });

describe("calendar", () => {
  it("an edit made off the rule by a later rule change travels like any other (same as with Sync off)", async () => {
    const server = fakeServer();
    const [a, b] = [await device(server), await device(server)];
    const { call, edit } = await standup(a.db);
    await a.on();
    await a.run();
    await edit(2, "One-off");
    await call(weekly());
    expect(await titlesOn(a, 2)).toEqual(["One-off"]);
    await a.run();
    await expectSettled(a);
    expect(server.operations().slice(-2)).toEqual(["CALENDAR_EVENT_SERIES_EDIT", "CALENDAR_EVENT_SERIES_EDIT"]);
    expect(server.sent.slice(-2).map((op) => op.body.scope)).toEqual(["THIS_OCCURRENCE", "ENTIRE_SERIES"]);
    await b.on();
    await b.run();
    expect(await titlesOn(b, 2)).toEqual(["One-off"]);
    expect(await titlesOn(b, 3)).toEqual([]);
  });

  it("an already sent edit, changed again before a rule change, also goes first", async () => {
    const server = fakeServer();
    const a = await device(server);
    const { call, edit } = await standup(a.db);
    await edit(2, "One-off");
    await a.on();
    await a.run();
    await call({ scope: "THIS_OCCURRENCE", recurrenceKey: `${addDaysToDay(day, 2)}T09:00`, exceptionRevision: 1, patch: { title: "Changed again" } });
    await call(weekly());
    await a.run();
    await expectSettled(a);
    expect(await titlesOn(a, 2)).toEqual(["Changed again"]);
    expect(server.sent.slice(-2).map((op) => op.body.scope)).toEqual(["THIS_OCCURRENCE", "ENTIRE_SERIES"]);
  });

  it("an edit the cloud holds off its changed rule is still sent", async () => {
    const server = fakeServer();
    const a = await device(server);
    const { call, edit } = await standup(a.db);
    await edit(2, "One-off");
    await a.on();
    await a.run();
    await call(weekly());
    await a.run();
    await call({ scope: "THIS_OCCURRENCE", recurrenceKey: `${addDaysToDay(day, 2)}T09:00`, exceptionRevision: 1, patch: { title: "Later edit" } });
    await a.run();
    await expectSettled(a);
    expect(server.all("CALENDAR_EVENT").map((i) => (i.data as Data).title)).toContain("Later edit");
  });

  it("a synced split series moved past its split ends on the same day here and in the cloud", async () => {
    const server = fakeServer();
    const [a, b] = [await device(server), await device(server)];
    const { call } = await standup(a.db);
    await call({ scope: "CANCEL_FUTURE", recurrenceKey: `${addDaysToDay(day, 4)}T09:00` });
    await a.on();
    await a.run();
    const start = addDaysToDay(day, 5);
    await call({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed(start, "09:00", "10:00"), recurrence: daily(start) } });
    await a.run();
    await expectSettled(a);
    expect(server.operations()).toEqual(expect.arrayContaining(["CALENDAR_EVENT_SERIES_REPLACE"]));
    await b.on();
    await b.run();
    for (const d of [a, b]) {
      expect(await titlesOn(d, 8)).toEqual(["Standup"]);
      expect(await titlesOn(d, 9)).toEqual([]);
    }
  });

  it("a split series whose old part is moved past the split shows no day twice", async () => {
    const server = fakeServer();
    const [a, b] = [await device(server), await device(server)];
    const { call } = await standup(a.db);
    const split = addDaysToDay(day, 3);
    await call({ scope: "THIS_AND_FUTURE", recurrenceKey: `${split}T09:00`, event: { title: "v2", schedule: timed(split, "09:00", "10:00"), recurrence: daily(split) } });
    await a.on();
    await a.run();
    const start = addDaysToDay(day, 4);
    await call({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed(start, "09:00", "10:00"), recurrence: daily(start) } });
    await a.run();
    await expectSettled(a);
    await b.on();
    await b.run();
    for (const d of [a, b]) for (const offset of [3, 4, 5, 6, 7]) expect(await titlesOn(d, offset)).toEqual(["v2"]);
  });

  // Start moved out and back: the split went out with it and stays. The server only sees the net move.
  for (const [name, moves] of [["back to the first day", [5, 0]], ["back part of the way", [5, 3]], ["out twice", [3, 5]]] as const) {
    it(`a canceled tail ends on the same day here and in the cloud (${name})`, async () => {
      const server = fakeServer();
      const [a, b] = [await device(server), await device(server)];
      const { call } = await standup(a.db);
      await call({ scope: "CANCEL_FUTURE", recurrenceKey: `${addDaysToDay(day, 4)}T09:00` });
      await a.on();
      await a.run();
      for (const offset of moves) {
        const start = addDaysToDay(day, offset);
        await call({ scope: "ENTIRE_SERIES", event: { title: "Standup", schedule: timed(start, "09:00", "10:00"), recurrence: daily(start) } });
      }
      const shown = async (d: Device) => Promise.all(Array.from({ length: 12 }, (_, i) => titlesOn(d, i)));
      const mine = await shown(a);
      await a.run(6);
      await expectSettled(a);
      expect(await shown(a)).toEqual(mine);
      await b.on();
      await b.run();
      expect(await shown(b)).toEqual(mine);
    });
  }

  it("this and following is refused from an edited day the series already ended before", async () => {
    const server = fakeServer();
    const a = await device(server);
    const { call, edit } = await standup(a.db);
    await edit(5, "One-off");
    const split = (offset: number, title: string) => {
      const at = addDaysToDay(day, offset);
      return call({ scope: "THIS_AND_FUTURE", recurrenceKey: `${at}T09:00`, event: { title, schedule: timed(at, "09:00", "10:00"), recurrence: daily(at) } });
    };
    await split(3, "v2");
    await expect(split(5, "v3")).rejects.toMatchObject({ status: 409 });
    expect(await titlesOn(a, 6)).toEqual(["v2"]);
  });

  for (const [name, weekday] of [["daily", false], ["weekly on another weekday", true]] as const) {
    it(`a canceled tail survives an earlier split made before Sync (${name})`, async () => {
      const server = fakeServer();
      const [a, b] = [await device(server), await device(server)];
      const { call } = await standup(a.db);
      await call({ scope: "CANCEL_FUTURE", recurrenceKey: `${addDaysToDay(day, 14)}T09:00` });
      const start = addDaysToDay(day, 2);
      const rule = { ...daily(start, "08:00"), ...(weekday ? { rule: { kind: "WEEKLY" as const, interval: 1 } } : {}) };
      await call({ scope: "THIS_AND_FUTURE", recurrenceKey: `${start}T09:00`, event: { title: "v2", schedule: timed(start, "08:00", "08:30"), recurrence: rule } });
      await a.on();
      await a.run(6);
      await expectSettled(a);
      await b.on();
      await b.run(6);
      for (const d of [a, b]) {
        expect(await titlesOn(d, 9)).toEqual(["v2"]);
        expect(await titlesOn(d, 16)).toEqual([]);
        expect(await titlesOn(d, 23)).toEqual([]);
      }
    });
  }

  it("series repaired by the upgrade upload and arrive elsewhere looking the same", async () => {
    const server = fakeServer();
    const [a, b] = [await device(server), await device(server)];
    const rows = splitBeforeUpgrade();
    hideSplitEdits(rows);
    await a.db.table("planBlocks").bulkPut(rows);
    const shown = async (d: Device) => {
      const out: string[] = [];
      for (let i = 13; i <= 23; i++) out.push(`${i}: ${(await d.repos.blocks.listCalendarForDay!(`2026-10-${i}`)).map((x) => x.title).sort().join(", ")}`);
      return out;
    };
    const before = await shown(a);
    await a.on();
    await a.run(6);
    await expectSettled(a);
    expect(await shown(a)).toEqual(before);
    expect(server.operations()).not.toContain("CALENDAR_EVENT_SERIES_REPLACE");
    await b.on();
    await b.run(6);
    expect(await shown(b)).toEqual(before);
  });

  it("cancel this and following sends the canceled edits before the cut", async () => {
    const server = fakeServer();
    const a = await device(server);
    const { call, edit } = await standup(a.db);
    await edit(3, "Sent");
    await a.on();
    await a.run();
    await edit(5, "Not sent yet");
    await call({ scope: "CANCEL_FUTURE", recurrenceKey: `${addDaysToDay(day, 2)}T09:00` });
    await a.run();
    await expectSettled(a);
    const exceptions = server.all("CALENDAR_EVENT").map((i) => i.data as Data).filter((d) => d.seriesId);
    expect(exceptions.map((d) => d.status)).toEqual(["CANCELED", "CANCELED"]);
    expect(await titlesOn(a, 3)).toEqual([]);
  });

  it("a split made before Sync, with an edit past it, uploads with that day left out", async () => {
    const server = fakeServer();
    const a = await device(server);
    const { call, edit } = await standup(a.db);
    await edit(3, "One-off");
    await call({ scope: "THIS_AND_FUTURE", recurrenceKey: `${addDaysToDay(day, 2)}T09:00`, event: { title: "v2", schedule: timed(addDaysToDay(day, 2), "09:00", "10:00"), recurrence: daily(addDaysToDay(day, 2)) } });
    await a.on();
    await a.run();
    await expectSettled(a);
    expect(await titlesOn(a, 3)).toEqual(["One-off"]);
    expect(server.operations()).not.toContain("CALENDAR_EVENT_SERIES_REPLACE");
  });

  it("recovering a series whose time had changed does not show the edited day twice", async () => {
    const server = fakeServer();
    const a = await device(server);
    const gone = uuid();
    const fields = (extra: Data) => ({ title: "Standup", description: null, status: "ACTIVE", previousSeriesId: null, seriesId: null, recurrenceKey: null, splitBefore: null, recurrence: null, ...extra });
    await a.db.table("syncRecovery").put({
      id: "r", recordKey: `CALENDAR_EVENT|${gone}`, kind: "deleted-elsewhere", type: "CALENDAR_EVENT", localId: gone, at: 1, remote: null, base: null,
      local: fields({ schedule: timed(day, "11:00", "12:00"), recurrence: daily(day, "11:00") }),
      children: [{ type: "CALENDAR_EVENT", localId: `${gone}/${addDaysToDay(day, 2)}T09:00`, fields: fields({ title: "One-off", schedule: timed(addDaysToDay(day, 2), "09:00", "10:00"), seriesId: gone, recurrenceKey: `${addDaysToDay(day, 2)}T09:00` }) }],
    });
    expect(await a.engine.recoverAsNew("r")).toMatchObject({ ok: true });
    expect(await titlesOn(a, 2)).toEqual(["One-off"]);
  });
});

describe("habits", () => {
  it("the same number logged again in a new unit is sent with its unit", async () => {
    const server = fakeServer();
    const a = await device(server);
    const habit = await a.repos.habits.create({ title: "Read", target: { amount: 8, unit: "glasses" } });
    await a.repos.habits.logAmount(habit.id, day, 8);
    await a.on();
    await a.run();
    await expectSettled(a);
    await a.repos.habits.update(habit.id, { target: { amount: 10, unit: "pages" } });
    await a.repos.habits.setDone(habit.id, day, false);
    await a.repos.habits.logAmount(habit.id, day, 8);
    await a.run();
    await expectSettled(a);
    expect(server.operations()).toContain("HABIT_ENTRY_CORRECT_MEASURED");
    expect(server.all("HABIT_ENTRY").map((i) => (i.data as { value: string; measure: { unit: string } }))).toEqual([expect.objectContaining({ value: "8", measure: expect.objectContaining({ unit: "PAGES" }) })]);
    const row = (await a.db.table("habits").get(habit.id)) as { amounts: Record<string, number>; pastTargets?: Record<string, unknown> };
    expect(row.amounts[day]).toBe(8);
    expect(row.pastTargets?.[day]).toBeUndefined();
    // Settled for good: nothing more is sent.
    const count = server.sent.length;
    await a.run();
    expect(server.sent.length).toBe(count);
  });
});

describe("reminders", () => {
  it("a reminder taken off a deleted task leaves no private copy that could overwrite a later change", async () => {
    const server = fakeServer();
    const a = await device(server);
    const b = await device(server);
    const task = uuid();
    const reminder = await a.repos.reminders.create({ title: "Old", body: null, taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "local", day: addDaysToDay(day, 3), time: "08:00", repeat: null } });
    await a.db.table("habitReminders").update(reminder.id, { taskId: task, schedule: { kind: "task", field: "due", offsetMinutes: 0, time: null } });
    await a.on();
    await a.run();
    const copy = () => server.all("CLIENT_RECORD").filter((i) => (i.data as Data).kind === "REMINDER_LOCAL");
    expect(copy()).toHaveLength(1);
    expect(server.all("REMINDER")).toHaveLength(0);

    await a.repos.reminders.update(reminder, { title: "Fixed time", body: null, taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "local", day: addDaysToDay(day, 4), time: "09:00", repeat: null } });
    await a.run();
    expect(server.all("REMINDER")).toHaveLength(1);
    expect(copy()).toHaveLength(0);
    expect(await a.db.table("habitReminders").get(reminder.id)).toMatchObject({ title: "Fixed time" });

    await b.on();
    await b.run();
    await b.repos.reminders.update((await b.repos.reminders.list())[0]!, { title: "Newer, from the other device", body: null, taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "local", day: addDaysToDay(day, 5), time: "09:00", repeat: null } });
    await b.run();
    await a.run();
    expect(await a.db.table("habitReminders").get(reminder.id)).toMatchObject({ title: "Newer, from the other device" });
    expect(await b.db.table("habitReminders").get(reminder.id)).toMatchObject({ title: "Newer, from the other device" });
  });

  const plain = { title: "Call", body: null, taskId: null, channels: ["inApp" as const], urgent: false, schedule: { kind: "local" as const, day: addDaysToDay(day, 3), time: "08:00", repeat: null } };
  /** Counted from a task the cloud cannot name: the next sync moves the cloud's reminder to a private record. */
  async function moveAway(d: Device, id: string) {
    await d.db.table("habitReminders").update(id, { taskId: uuid(), schedule: { kind: "task", field: "due", offsetMinutes: 0, time: null } });
    await d.db.table("outbox").add({ entityType: "reminder", entityId: id, op: "update", payload: { id }, createdAt: new Date().toISOString() } as never);
  }
  const copies = (server: ReturnType<typeof fakeServer>) => server.all("CLIENT_RECORD").filter((i) => (i.data as Data).kind === "REMINDER_LOCAL");

  it("the form's task change moves a task reminder to a Project task and back", async () => {
    const server = fakeServer();
    const a = await device(server);
    const personal = await a.repos.tasks.create({ title: "Mine", deadline: addDaysToDay(day, 6) });
    const counted = { kind: "task" as const, field: "due" as const, offsetMinutes: 0, time: null };
    const reminder = await a.repos.reminders.create({ ...plain, taskId: personal.id, schedule: counted });
    await a.on();
    await a.run();

    // A Project task's rows as the Project repository leaves them (its Project itself is not under test).
    const projectTask = uuid();
    await a.db.table("projectTasks").put({ id: projectTask, projectId: uuid() });
    const key = `PROJECT_TASK|${projectTask}`;
    await a.db.table("syncRecords").put({ key, localKey: key, type: "PROJECT_TASK", id: projectTask, localId: projectTask, scope: "", rev: 1, base: null, baseData: null, deleted: false, gen: 1, planned: 0, conflicts: 0 });
    await a.db.table("tasks").put({ ...(await a.db.table("tasks").get(personal.id)), id: projectTask, scope: "project", projectTaskId: projectTask });
    await a.repos.reminders.update((await a.repos.reminders.list())[0]!, { taskId: projectTask });
    await a.run();
    expect(server.operations()).toContain("REMINDER_MOVE");

    await a.repos.reminders.update((await a.repos.reminders.list())[0]!, { taskId: personal.id });
    await a.run();
    expect(server.operations()).toContain("REMINDER_RETURN");
    await expectSettled(a);
    expect((await a.db.table("habitReminders").get(reminder.id))!.taskId).toBe(personal.id);
    expect(copies(server).filter((i) => !i.deleted)).toHaveLength(0);
    expect(await a.engine.listRecovery()).toEqual([]);
  });

  it("the preview counts a moved reminder once: the cloud's shell and its private record are one reminder", async () => {
    const server = fakeServer();
    const a = await device(server);
    const reminder = await a.repos.reminders.create(plain);
    await a.on();
    await a.run();
    await moveAway(a, reminder.id);
    await a.run();
    expect(copies(server)).toHaveLength(1);
    const once = async (d: Device, side: "cloudOnly" | "matched") => {
      const preview = await d.engine.preview("u");
      const nothing = { localOnly: {}, cloudOnly: {}, matched: {}, differing: {} };
      expect({ localOnly: preview.localOnly, cloudOnly: preview.cloudOnly, matched: preview.matched, differing: preview.differing }).toEqual({ ...nothing, [side]: { REMINDER: 1 } });
    };
    await once(await device(server), "cloudOnly");
    await a.engine.disable();
    await once(a, "matched");
  });

  it("the preview says a moved reminder differs on a device that has not seen the move", async () => {
    const server = fakeServer();
    const [a, b] = [await device(server), await device(server)];
    const reminder = await a.repos.reminders.create(plain);
    await a.on();
    await a.run();
    await b.on();
    await b.run();
    await b.engine.disable();
    await moveAway(a, reminder.id);
    await a.run();
    const preview = await b.engine.preview("u");
    expect({ localOnly: preview.localOnly, cloudOnly: preview.cloudOnly, matched: preview.matched, differing: preview.differing }).toEqual({ localOnly: {}, cloudOnly: {}, matched: { REMINDER: 1 }, differing: { REMINDER: 1 } });
  });

  it("the preview counts a reminder only this device can name once, before it was ever uploaded", async () => {
    const d = await device(fakeServer());
    const reminder = await d.repos.reminders.create(plain);
    await moveAway(d, reminder.id);
    expect((await d.engine.preview("u")).localOnly).toEqual({ REMINDER: 1 });
  });

  // Its own server: the fake one replays its whole history to a device that starts its feed again (the real one does not).
  it("the preview counts nothing for a reminder that was moved and then deleted", async () => {
    const server = fakeServer();
    const a = await device(server);
    const reminder = await a.repos.reminders.create(plain);
    await a.on();
    await a.run();
    await moveAway(a, reminder.id);
    await a.run();
    await a.repos.reminders.remove((await a.repos.reminders.list())[0]!);
    await a.run();
    expect(copies(server)).toHaveLength(0);
    expect((await (await device(server)).engine.preview("u")).cloudOnly).toEqual({});
  });

  it("a reminder moved back leaves nothing to delete a second time", async () => {
    const server = fakeServer();
    const a = await device(server);
    const reminder = await a.repos.reminders.create(plain);
    await a.on();
    await a.run();
    await moveAway(a, reminder.id);
    await a.run();
    // Edited while moved: the record's revision passes the 1 that comes back with its deletion.
    await a.db.table("habitReminders").update(reminder.id, { title: "Call again" });
    await a.db.table("outbox").add({ entityType: "reminder", entityId: reminder.id, op: "update", payload: { id: reminder.id }, createdAt: new Date().toISOString() } as never);
    await a.run();
    expect(copies(server).map((i) => i.revision)).toEqual([2]);
    const moved = (await a.repos.reminders.list())[0]!;
    await a.repos.reminders.update(moved, plain);
    await a.run();
    await expectSettled(a);
    expect(server.operations()).toContain("REMINDER_RETURN");
    expect(server.operations()).not.toContain("CLIENT_RECORD_DELETE");
    expect(await a.engine.listRecovery()).toEqual([]);
  });

  /** A reminder moved, edited while moved and about to be moved back. */
  async function movedOnce(server: ReturnType<typeof fakeServer>, meanwhile?: (a: Device) => Promise<void>) {
    const a = await device(server);
    const reminder = await a.repos.reminders.create(plain);
    await a.on();
    await a.run();
    await moveAway(a, reminder.id);
    await a.run();
    await a.db.table("habitReminders").update(reminder.id, { title: "Call again" });
    await a.db.table("outbox").add({ entityType: "reminder", entityId: reminder.id, op: "update", payload: { id: reminder.id }, createdAt: new Date().toISOString() } as never);
    await a.run();
    await meanwhile?.(a);
    await a.repos.reminders.update((await a.repos.reminders.list()).find((r) => r.id === reminder.id)!, plain);
    return a;
  }

  it("a lost answer to moving back is replayed and still leaves nothing to delete", async () => {
    const server = fakeServer();
    const a = await movedOnce(server);
    server.lose("REMINDER_RETURN");
    await a.run();
    await expectSettled(a);
    expect(server.operations()).not.toContain("CLIENT_RECORD_DELETE");
    expect(await a.engine.listRecovery()).toEqual([]);
  });

  it("a replayed deletion does not remove what is live again since", async () => {
    const server = fakeServer();
    let other = "";
    const a = await movedOnce(server, async (d) => {
      const made = await d.repos.reminders.create({ ...plain, title: "Other" });
      await d.run();
      await d.repos.reminders.update(made, { ...plain, title: "Other, edited" });
      await d.run();
      other = made.id;
    });
    // The stored answer also names a row as deleted that exists (again) by the time it is replayed.
    server.lose("REMINDER_RETURN", (results) => {
      results[0]!.affected!.push({ ...server.current("REMINDER", other), revision: 1, deleted: true, data: null });
    });
    await a.run();
    expect((await a.db.table("habitReminders").toArray()).map((r) => r.title).sort()).toEqual(["Call", "Other, edited"]);
    await expectSettled(a);
  });

  it("an edit made while the other device moved the reminder is a question, and the private record stays", async () => {
    const server = fakeServer();
    const [a, b] = [await device(server), await device(server)];
    const reminder = await a.repos.reminders.create(plain);
    await a.on();
    await a.run();
    await b.on();
    await b.run();
    await moveAway(a, reminder.id);
    await a.run();
    await b.repos.reminders.update((await b.repos.reminders.list())[0]!, { ...plain, title: "Call from B" });
    await b.run();
    expect((await b.engine.status()).conflicts).toBe(1);
    expect((await b.db.table("habitReminders").get(reminder.id))!.title).toBe("Call from B");
    expect(copies(server)).toHaveLength(1);
    expect(server.operations()).not.toContain("CLIENT_RECORD_DELETE");
  });

  it("a stale private copy already in the cloud does not overwrite the live reminder, and is removed", async () => {
    const server = fakeServer();
    const a = await device(server);
    const reminder = await a.repos.reminders.create({ title: "Current", body: null, taskId: null, channels: ["inApp"], urgent: false, schedule: { kind: "local", day: addDaysToDay(day, 3), time: "08:00", repeat: null } });
    await a.on();
    await a.run();
    const rule = { version: 1, kind: "LOCAL", startDate: addDaysToDay(day, 9), time: "10:00", recurrence: null };
    await server.transport.push(JSON.stringify({ operations: [{ clientMutationId: uuid(), operation: "CLIENT_RECORD_PUT", resourceId: uuid(), baseRevision: 0, body: { kind: "REMINDER_LOCAL", key: reminder.id, value: { title: "Stale", rule, channels: ["IN_APP"], urgent: false, state: "active" } } }] }));
    await a.run();
    expect(await a.db.table("habitReminders").get(reminder.id)).toMatchObject({ title: "Current" });
    expect(server.all("CLIENT_RECORD").filter((i) => (i.data as Data).kind === "REMINDER_LOCAL")).toHaveLength(0);
    await expectSettled(a);
  });

  it("a new device that gets the stale copy before the reminder keeps the live one", async () => {
    const server = fakeServer();
    const id = uuid();
    const rule = (offset: number) => ({ version: 1, kind: "LOCAL", startDate: addDaysToDay(day, offset), time: "10:00", recurrence: null });
    const send = (operation: string, resourceId: string, body: Data) => server.transport.push(JSON.stringify({ operations: [{ clientMutationId: uuid(), operation, resourceId, baseRevision: 0, body }] }));
    await send("CLIENT_RECORD_PUT", uuid(), { kind: "REMINDER_LOCAL", key: id, value: { title: "Stale", rule: rule(9), channels: ["IN_APP"], urgent: false, state: "active" } });
    await send("REMINDER_CREATE", id, { title: "Current", body: null, rule: rule(3), channels: ["IN_APP"], urgent: false });
    const b = await device(server);
    await b.on();
    await b.run();
    expect((await b.db.table("habitReminders").toArray()).map((r) => r.title)).toEqual(["Current"]);
    expect(server.all("CLIENT_RECORD").filter((i) => (i.data as Data).kind === "REMINDER_LOCAL")).toHaveLength(0);
    await expectSettled(b);
  });
});

describe("inbox", () => {
  for (const to of ["journal", "brain-dump"] as const) {
    it(`a capture marked as sent to the ${to} is not uploaded as archived`, async () => {
      const server = fakeServer();
      const a = await device(server);
      const ctx = makeRepoContext();
      const inbox = createLocalInboxRepository(a.db, ctx);
      const item = await inbox.capture({ text: "line" });
      // As the Inbox screen does: write the destination, then mark the item.
      if (to === "journal") await a.repos.journal.saveEntry(day, { text: "line" });
      else await a.repos.brainDump.add(pageDayOf(ctx.now()), "line");
      await inbox.process(item.id, { to });
      await a.on();
      await a.run();
      expect(server.all("CAPTURE").map((i) => (i.data as Data).state)).toEqual(["TRIAGED"]);
    });
  }

  it("an item sorted before its day was recorded stays named, never archived", async () => {
    const server = fakeServer();
    const a = await device(server);
    const item = await createLocalInboxRepository(a.db, makeRepoContext()).capture({ text: "old" });
    await a.db.table("captureInbox").update(item.id, { state: "processed", processedTo: "journal" });
    await a.on();
    await a.run();
    expect(server.all("CAPTURE").map((i) => (i.data as Data).state)).toEqual(["INBOX"]);
    expect((await a.engine.status()).differs).toHaveLength(1);
  });
});
