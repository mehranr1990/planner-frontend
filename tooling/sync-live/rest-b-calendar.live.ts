/* Adding/removing a repeat rule, moving a series start and editing a split series, against the real server. */
// Keep first: it installs IndexedDB before any module loads Dexie.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { addDaysToDay, dayOfInstant as dayOf } from "@/lib/dates/clock-time";
import { expandSeries, occurrenceAt } from "@/local/repos/plan/calendar-expansion";
import { createLocalCalendarGap } from "@/local/repos/plan/calendar-gap";
import { makeRepoContext } from "@/local/repos/shared/context";
import { createAccount, createDevice, rest, type Account, type Device } from "./device";

const today = new Date().toISOString().slice(0, 10);
const at = (n: number) => addDaysToDay(today, n);
const timed = (d: string, time = "08:00") => ({ kind: "TIMED" as const, timezone: "Asia/Tehran", localStart: `${d}T${time}`, localEnd: `${d}T${time.slice(0, 3)}30` });
const rule = (d: string, kind: "DAILY" | "WEEKLY" = "DAILY", time = "08:00") => ({ version: 1 as const, startDate: d, endDate: null, localTime: time, timezone: "Asia/Tehran", rule: { kind, interval: 1 }, exclusionDates: [] });

const upload = async (device: Device) => {
  let report = await device.run();
  for (let extra = 0; extra < 6 && report.state === "pending"; extra++) report = await device.run();
  return report;
};
const synced = async (device: Device) => {
  const report = await upload(device);
  expect({ state: report.state, waiting: report.waiting ?? 0, recovery: await device.engine.listRecovery() }).toEqual({ state: "synced", waiting: 0, recovery: [] });
};
const settle = async (first: Device, second: Device) => {
  await synced(first);
  await synced(second);
  await synced(first);
};
const gap = (d: Device) => createLocalCalendarGap(d.db, makeRepoContext()).calendar;
type Wall = { localStart: string; localEnd: string };
const wall = (s: Wall) => `${s.localStart}-${s.localEnd.slice(11)}`;
type Exceptions = Record<string, { title?: string; status?: string }>;
type EventRow = { id: string; title: string; rev: number; calendar: { recurrence: { startDate: string; localTime: string } | null; exceptions: Exceptions; splitBefore?: string; previousSeriesId?: string; identityTime?: string; fromKey?: string } };
const row = async (d: Device, id: string) => (await d.db.table("planBlocks").get(id)) as EventRow;
/** What a person sees of an event on a device. */
const facts = async (d: Device, id: string) => {
  const r = await row(d, id);
  const c = r.calendar;
  return {
    schedule: wall((r as unknown as { calendarSchedule: Wall }).calendarSchedule),
    identity: c.identityTime ?? c.recurrence?.localTime ?? null,
    from: c.fromKey ?? null,
    occurrences: Object.keys(c.exceptions)
      .map((key) => {
        const found = occurrenceAt(r as never, key);
        return `${key} ${found ? `${found.title} ${found.description} ${wall(found.schedule as Wall)}` : "none"}`;
      })
      .sort(),
    title: r.title,
    rule: c.recurrence ? `${c.recurrence.startDate} ${c.recurrence.localTime}` : null,
    split: c.splitBefore ?? null,
    exceptions: Object.entries(c.exceptions).map(([key, v]) => `${key} ${v.title} ${v.status ?? "ACTIVE"}`).sort(),
  };
};
type Body = Record<string, unknown>;
const series = async (d: Device, id: string, body: Body) =>
  gap(d).createEventsByIdSeries({ path: { id }, header: { "If-Match": `"${(await row(d, id)).rev}"` }, body } as never);
const occurrence = async (d: Device, id: string, key: string, patch: Body) =>
  series(d, id, { scope: "THIS_OCCURRENCE", recurrenceKey: key, exceptionRevision: ((await row(d, id)).calendar.exceptions[key] as { rev?: number } | undefined)?.rev ?? 0, patch });
const entire = async (d: Device, id: string, title: string, start: string, recurrence: unknown, time = "08:00") =>
  series(d, id, { scope: "ENTIRE_SERIES", event: { title, description: null, schedule: timed(start, time), recurrence } });
type Server = { title: string; recurrence: { startDate: string; localTime: string } | null; splitBefore: string | null };
const server = async (account: Account, id: string) => (await rest(account, "GET", `calendar/events/${id}`)) as unknown as Server;
/** The server's own expansion: `key title status`. */
const shown = async (account: Account, from: string, to: string) =>
  ((await rest(account, "GET", `calendar/views?from=${from}&to=${to}&timezone=Asia%2FTehran&limit=100`)) as unknown as { items: { recurrenceKey: string | null; title: string; status: string; kind: string }[] }).items
    .filter((i) => i.kind === "EVENT")
    .map((i) => `${i.recurrenceKey} ${i.title} ${i.status}`)
    .sort();

async function pair() {
  const account = await createAccount();
  return { account, a: await createDevice(account), b: await createDevice(account) };
}
async function start(recurrence: unknown, startDay: string) {
  const all = await pair();
  const event = await gap(all.a).createEvents({ body: { title: "Standup", schedule: timed(startDay), ...(recurrence ? { recurrence } : {}) } } as never);
  await all.a.turnOn();
  await synced(all.a);
  await all.b.turnOn();
  await synced(all.b);
  return { ...all, id: (event as { id: string }).id };
}

describe("calendar recurrence", () => {
  it("adds and removes the repeat rule of a synced event, with occurrence edits and a lost response", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(null, day);
    const header = { "If-Match": `"${(await row(a, id)).rev}"` };
    await gap(a).updateEventsById({ path: { id }, header, body: { recurrence: rule(day) } } as never);
    await occurrence(a, id, `${at(4)}T08:00`, { title: "Special" });
    a.state.fault = "drop-push-response";
    await a.run();
    await settle(a, b);
    expect(await facts(b, id)).toEqual(await facts(a, id));
    expect((await server(account, id)).recurrence).toMatchObject({ startDate: day });
    expect(await shown(account, day, at(6))).toEqual([`${day}T08:00 Standup ACTIVE`, `${at(4)}T08:00 Special ACTIVE`, `${at(5)}T08:00 Standup ACTIVE`]);

    await entire(b, id, "Once", day, null);
    b.state.fault = "drop-push-response";
    await b.run();
    await settle(b, a);
    expect((await server(account, id)).recurrence).toBeNull();
    expect(await facts(a, id)).toMatchObject({ title: "Once", rule: null, split: null, exceptions: [] });
    expect(await facts(b, id)).toEqual(await facts(a, id));
    expect(await shown(account, day, at(6))).toEqual(["null Once ACTIVE"]);

    // And repeating again.
    await gap(a).updateEventsById({ path: { id }, header: { "If-Match": `"${(await row(a, id)).rev}"` }, body: { recurrence: rule(day, "WEEKLY") } } as never);
    await settle(a, b);
    expect(await facts(b, id)).toEqual(await facts(a, id));
    expect((await server(account, id)).recurrence).toMatchObject({ startDate: day });
  });

  it("moves the start of a series and keeps the edited and cancelled occurrences", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day, "WEEKLY"), day);
    await occurrence(a, id, `${at(10)}T08:00`, { title: "Moved with it" });
    await occurrence(a, id, `${at(17)}T08:00`, { status: "CANCELED" });
    await settle(a, b);
    // One day later: every occurrence, edited ones included, follows.
    await entire(b, id, "Standup", at(4), rule(day, "WEEKLY"));
    await settle(b, a);
    expect((await server(account, id)).recurrence).toMatchObject({ startDate: at(4) });
    expect(await facts(a, id)).toEqual(await facts(b, id));
    expect(Object.keys((await row(a, id)).calendar.exceptions).sort()).toEqual([`${at(11)}T08:00`, `${at(18)}T08:00`]);
    expect(await shown(account, day, at(26))).toEqual([`${at(11)}T08:00 Moved with it ACTIVE`, `${at(18)}T08:00 Standup CANCELED`, `${at(25)}T08:00 Standup ACTIVE`, `${at(4)}T08:00 Standup ACTIVE`].sort());
    // The edited occurrences can be changed again.
    await occurrence(a, id, `${at(11)}T08:00`, { title: "Again" });
    await settle(a, b);
    expect(await facts(b, id)).toEqual(await facts(a, id));
  });

  it("changes the time of a series and then one of its occurrences", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await occurrence(a, id, `${at(4)}T08:00`, { title: "Kept" });
    await settle(a, b);
    await entire(a, id, "Standup", day, rule(day), "09:00");
    await settle(a, b);
    expect(await facts(b, id)).toEqual(await facts(a, id));
    // The key keeps the series' first time of day, on both devices and on the server.
    await occurrence(b, id, `${at(5)}T08:00`, { title: "After the change" });
    await settle(b, a);
    expect(await facts(a, id)).toEqual(await facts(b, id));
    expect(await shown(account, day, at(6))).toEqual([`${at(3)}T08:00 Standup ACTIVE`, `${at(4)}T08:00 Kept ACTIVE`, `${at(5)}T08:00 After the change ACTIVE`]);
    // A device that only now downloads it sees the same.
    const c = await createDevice(account);
    await c.turnOn();
    await synced(c);
    expect(await facts(c, id)).toEqual(await facts(a, id));
  });

  it("edits both halves of a split series and splits the first again", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(8)}T08:00`, event: { title: "Second", description: null, schedule: timed(at(8)), recurrence: rule(at(8)) } });
    await settle(a, b);
    const next = async (d: Device, from: string) => ((await d.db.table("planBlocks").toArray()) as EventRow[]).find((r) => r.calendar.previousSeriesId === from)!;
    const second = (await next(b, id)).id;
    await entire(b, id, "First, renamed", day, rule(day), "07:00");
    await entire(b, second, "Second, renamed", at(8), rule(at(8)));
    b.state.fault = "drop-push-response";
    await b.run();
    await settle(b, a);
    expect(await server(account, id)).toMatchObject({ title: "First, renamed", splitBefore: `${at(8)}T08:00` });
    expect(await server(account, second)).toMatchObject({ title: "Second, renamed" });
    expect(await facts(a, id)).toEqual(await facts(b, id));
    expect(await facts(a, second)).toEqual(await facts(b, second));

    await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(5)}T08:00`, event: { title: "Between", description: null, schedule: timed(at(5)), recurrence: rule(at(5)) } });
    await settle(a, b);
    const between = (await next(a, id)).id;
    expect(between).not.toBe(second);
    for (const event of [id, between, second]) expect(await facts(b, event)).toEqual(await facts(a, event));
    expect((await row(b, second)).calendar.previousSeriesId).toBe(between);
    const keys = await shown(account, day, at(10));
    expect(keys).toEqual([...new Set(keys)]);
    expect(keys.map((k) => k.replace(/T\d\d:\d\d/, ""))).toEqual([`${at(3)} First, renamed ACTIVE`, `${at(4)} First, renamed ACTIVE`, `${at(5)} Between ACTIVE`, `${at(6)} Between ACTIVE`, `${at(7)} Between ACTIVE`, `${at(8)} Second, renamed ACTIVE`, `${at(9)} Second, renamed ACTIVE`].sort());
  });

  it("names an occurrence edit made while the other device removed the rule, and keeps a moved one", async () => {
    const day = at(3);
    const { a, b, id } = await start(rule(day), day);
    await entire(a, id, "Once", day, null);
    await synced(a);
    await occurrence(b, id, `${at(5)}T08:00`, { title: "Never sent" });
    const report = await upload(b);
    // Not reported as synced: the change is named (it waits for the person) and stays on the device.
    expect(report.state === "synced" && !report.waiting && !(await b.engine.listRecovery()).length).toBe(false);
    expect((await row(b, id)).calendar.exceptions[`${at(5)}T08:00`]?.title).toBe("Never sent");
  });

  it("moves a never-sent occurrence edit along with a start moved on the other device", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day, "WEEKLY"), day);
    await entire(a, id, "Standup", at(4), rule(day, "WEEKLY"));
    await synced(a);
    await occurrence(b, id, `${at(10)}T08:00`, { title: "Made offline" });
    await settle(b, a);
    expect(await facts(a, id)).toEqual(await facts(b, id));
    expect(await shown(account, at(4), at(12))).toEqual([`${at(11)}T08:00 Made offline ACTIVE`, `${at(4)}T08:00 Standup ACTIVE`].sort());
  });

  it("sets aside an edit of a sent occurrence when the other device removed the rule", async () => {
    const day = at(3);
    const { a, b, id } = await start(rule(day), day);
    await occurrence(a, id, `${at(5)}T08:00`, { title: "Sent" });
    await settle(a, b);
    await entire(a, id, "Once", day, null);
    await synced(a);
    await occurrence(b, id, `${at(5)}T08:00`, { title: "Changed offline" });
    await upload(b);
    const kept = await b.engine.listRecovery();
    expect(JSON.stringify(kept)).toContain("Changed offline");
  });

  /** What the server's expansion and a second device both show for an edited occurrence. */
  const agree = async (account: Account, a: Device, id: string) => {
    const c = await createDevice(account);
    await c.turnOn();
    await synced(c);
    expect(await facts(c, id)).toEqual(await facts(a, id));
    return c;
  };

  it("uploads a series whose time was changed while Sync was off", async () => {
    const day = at(3);
    const { account, a } = await pair();
    const id = ((await gap(a).createEvents({ body: { title: "Standup", schedule: timed(day), recurrence: rule(day) } } as never)) as { id: string }).id;
    await occurrence(a, id, `${at(4)}T08:00`, { title: "Before" });
    await entire(a, id, "Standup", day, rule(day), "09:00");
    await occurrence(a, id, `${at(5)}T08:00`, { title: "After" });
    await a.turnOn();
    await synced(a);
    await agree(account, a, id);
    await occurrence(a, id, `${at(6)}T09:00`, { title: "Once synced" });
    await synced(a);
    expect(await shown(account, day, at(7))).toEqual([`${at(3)}T09:00 Standup ACTIVE`, `${at(4)}T09:00 Before ACTIVE`, `${at(5)}T09:00 After ACTIVE`, `${at(6)}T09:00 Once synced ACTIVE`]);
  });

  it("splits a series and changes the new half's time before anything is sent", async () => {
    const day = at(3);
    const { account, a, id } = await start(rule(day), day);
    await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(6)}T08:00`, event: { title: "Second", description: null, schedule: timed(at(6)), recurrence: rule(at(6)) } });
    const second = ((await a.db.table("planBlocks").toArray()) as EventRow[]).find((r) => r.calendar.previousSeriesId === id)!.id;
    await occurrence(a, second, `${at(7)}T08:00`, { title: "Edited" });
    await entire(a, second, "Second", at(6), rule(at(6)), "10:00");
    await synced(a);
    const c = await agree(account, a, second);
    await occurrence(c, second, `${at(8)}T10:00`, { title: "From C" });
    await settle(c, a);
    expect(await facts(a, second)).toEqual(await facts(c, second));
    expect((await shown(account, at(6), at(9))).map((k) => k.slice(11))).toEqual(["10:00 Second ACTIVE", "10:00 Edited ACTIVE", "10:00 From C ACTIVE"]);
  });

  it("removes the rule and adds it again at another time before syncing", async () => {
    const day = at(3);
    const { account, a, id } = await start(rule(day), day);
    await entire(a, id, "Standup", day, null);
    await gap(a).updateEventsById({ path: { id }, header: { "If-Match": `"${(await row(a, id)).rev}"` }, body: { schedule: timed(day, "11:00"), recurrence: rule(day, "DAILY", "11:00") } } as never);
    await occurrence(a, id, `${at(4)}T11:00`, { title: "New time" });
    await synced(a);
    await agree(account, a, id);
    expect((await shown(account, day, at(5))).map((k) => k.slice(16))).toEqual([" Standup ACTIVE", " New time ACTIVE"]);
  });

  it("splits earlier after the later half was deleted", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(8)}T08:00`, event: { title: "Second", description: null, schedule: timed(at(8)), recurrence: rule(at(8)) } });
    await settle(a, b);
    const second = ((await a.db.table("planBlocks").toArray()) as EventRow[]).find((r) => r.calendar.previousSeriesId === id)!;
    await gap(a).removeEventsById({ path: { id: second.id }, header: { "If-Match": `"${second.rev}"` } } as never);
    await settle(a, b);
    await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(5)}T08:00`, event: { title: "Between", description: null, schedule: timed(at(5)), recurrence: rule(at(5)) } });
    await settle(a, b);
    const between = ((await a.db.table("planBlocks").toArray()) as EventRow[]).find((r) => r.calendar.previousSeriesId === id)!.id;
    // The deleted later half stays deleted: the new series ends where the first one did.
    expect((await server(account, between)).splitBefore).toBe(`${at(8)}T08:00`);
    expect((await shown(account, day, at(12))).map((k) => k.replace(/T\d\d:\d\d/, ""))).toEqual([...[3, 4].map((n) => `${at(n)} Standup ACTIVE`), ...[5, 6, 7].map((n) => `${at(n)} Between ACTIVE`)]);
    for (const event of [id, between]) expect(await facts(b, event)).toEqual(await facts(a, event));
  });

  /** What a device shows on each day, in the form of the server's view. */
  const local = async (d: Device, from: string, days: number) => {
    const rows = (await d.db.table("planBlocks").toArray()) as never[];
    const seen = new Set<string>();
    for (let n = 0; n < days; n++) for (const r of rows) for (const block of expandSeries(r, addDaysToDay(from, n))) seen.add(`${block.recurrenceKey} ${block.title} ACTIVE`);
    return [...seen].sort();
  };
  const same = async (account: Account, a: Device, b: Device, ids: string[], from: string, days: number) => {
    const c = await createDevice(account);
    await c.turnOn();
    await synced(c);
    for (const id of ids) {
      expect(await facts(b, id)).toEqual(await facts(a, id));
      expect(await facts(c, id)).toEqual(await facts(a, id));
    }
    const view = await shown(account, from, addDaysToDay(from, days));
    for (const d of [a, b, c]) expect(await local(d, from, days)).toEqual(view);
    return view.map((k) => k.replace("T08:00", ""));
  };

  const split = (d: Device, id: string, on: string, title: string, time: string, kind: "DAILY" | "WEEKLY" = "DAILY") =>
    series(d, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${on}T08:00`, event: { title, description: null, schedule: timed(on, time), recurrence: rule(on, kind, time) } });
  const successor = async (d: Device, from: string) => ((await d.db.table("planBlocks").toArray()) as EventRow[]).find((r) => r.calendar.previousSeriesId === from)!.id;
  /** `n title` per day, the time kept when it is not the first series' 08:00. */
  const each = (from: number, to: number, title: string, time = "") => Array.from({ length: to - from + 1 }, (_, i) => `${at(from + i)}${time} ${title} ACTIVE`);

  it("splits again earlier, at an earlier time, and keeps the later half", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await split(a, id, at(8), "Second", "08:00");
    await settle(a, b);
    const second = await successor(a, id);
    await split(a, id, at(5), "Between", "07:00");
    await settle(a, b);
    const between = await successor(a, id);
    expect(between).not.toBe(second);
    expect((await row(a, second)).calendar.previousSeriesId).toBe(between);
    expect(await same(account, a, b, [id, between, second], day, 8)).toEqual([...each(3, 4, "Standup"), ...each(5, 7, "Between", "T07:00"), ...each(8, 10, "Second")]);
  });

  it("splits a sent series with a cancelled tail at an earlier time: the tail stays cancelled", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await series(a, id, { scope: "CANCEL_FUTURE", recurrenceKey: `${at(8)}T08:00` });
    await settle(a, b);
    await split(a, id, at(5), "Early", "07:00");
    await settle(a, b);
    const early = await successor(a, id);
    expect((await server(account, early)).splitBefore).toBe(`${at(8)}T07:00`);
    expect(await same(account, a, b, [id, early], day, 12)).toEqual([...each(3, 4, "Standup"), ...each(5, 7, "Early", "T07:00")]);
  });

  for (const kind of ["DAILY", "WEEKLY"] as const)
    it(`cancels a tail and splits earlier before Sync is on (${kind} successor)`, async () => {
      const day = at(3);
      const { account, a, b } = await pair();
      const id = ((await gap(a).createEvents({ body: { title: "Standup", schedule: timed(day), recurrence: rule(day) } } as never)) as { id: string }).id;
      await series(a, id, { scope: "CANCEL_FUTURE", recurrenceKey: `${at(17)}T08:00` });
      await split(a, id, at(5), "Early", "07:00", kind);
      await a.turnOn();
      await synced(a);
      await b.turnOn();
      await synced(b);
      await synced(a);
      const early = await successor(a, id);
      const tail = kind === "DAILY" ? each(5, 16, "Early", "T07:00") : [...each(5, 5, "Early", "T07:00"), ...each(12, 12, "Early", "T07:00")];
      expect(await same(account, a, b, [id, early], day, 25)).toEqual([...each(3, 4, "Standup"), ...tail].sort());
    });

  it("keeps a sent occurrence edit when the rule is removed and re-added before syncing", async () => {
    for (const changedRule of [false, true]) {
      const day = at(3);
      const { account, a, b, id } = await start(rule(day), day);
      await occurrence(a, id, `${at(5)}T08:00`, { title: "Sent" });
      await settle(a, b);
      await entire(a, id, "Standup", day, null);
      await gap(a).updateEventsById({ path: { id }, header: { "If-Match": `"${(await row(a, id)).rev}"` }, body: { ...(changedRule ? { title: "Changed" } : {}), recurrence: rule(day) } } as never);
      await settle(a, b);
      expect(await same(account, a, b, [id], day, 4)).toContain(`${at(5)} Sent ACTIVE`);
    }
  });

  it("keeps a sent occurrence edit when the rule no longer has its day", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await occurrence(a, id, `${at(5)}T08:00`, { title: "Sent" });
    await settle(a, b);
    await entire(a, id, "Standup", day, rule(day, "WEEKLY"));
    await settle(a, b);
    expect(await same(account, a, b, [id], day, 9)).toEqual([`${day} Standup ACTIVE`, `${at(10)} Standup ACTIVE`, `${at(5)} Sent ACTIVE`].sort());
  });

  for (const sent of [true, false])
    it(`splits after an ${sent ? "already sent" : "unsent"} occurrence edit past the split point`, async () => {
      const day = at(3);
      const { account, a, b, id } = await start(rule(day), day);
      await occurrence(a, id, `${at(7)}T08:00`, { title: "Edited" });
      if (sent) await settle(a, b);
      await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(6)}T08:00`, event: { title: "Second", description: null, schedule: timed(at(6)), recurrence: rule(at(6)) } });
      await settle(a, b);
      const second = ((await a.db.table("planBlocks").toArray()) as EventRow[]).find((r) => r.calendar.previousSeriesId === id)!.id;
      expect(await same(account, a, b, [id, second], at(5), 4)).toEqual([`${at(5)} Standup ACTIVE`, `${at(6)} Second ACTIVE`, `${at(7)} Edited ACTIVE`, `${at(8)} Second ACTIVE`]);
    });

  /** Every event both devices and the server show per day: `day title`. */
  const agreed = async (account: Account, devices: Device[], first: string, days: number) => {
    const list = (await shown(account, first, addDaysToDay(first, days))).map((line) => `${line.slice(0, 10)} ${line.split(" ")[1]}`);
    for (const device of devices) {
      const masters = (await device.db.table("planBlocks").toArray()) as Parameters<typeof expandSeries>[0][];
      const own = Array.from({ length: days }, (_, n) => addDaysToDay(first, n)).flatMap((d) =>
        masters.flatMap((master) => expandSeries(master, d).filter((o) => dayOf(o.start) === d).map((o) => `${d} ${o.title}`)),
      );
      expect(own.sort()).toEqual(list);
    }
    return list;
  };

  it("moves the old part of a split series past the split without showing a day twice", async () => {
    const day = at(3);
    const { account, a, b, id } = await start(rule(day), day);
    await series(a, id, { scope: "THIS_AND_FUTURE", recurrenceKey: `${at(6)}T08:00`, event: { title: "Second", description: null, schedule: timed(at(6)), recurrence: rule(at(6)) } });
    await settle(a, b);
    await entire(a, id, "Standup", at(7), rule(at(7)));
    await settle(a, b);
    expect(await agreed(account, [a, b], day, 7)).toEqual([at(6), at(7), at(8), at(9)].map((d) => `${d} Second`));
  });

  for (const moves of [[8, 3], [8, 6], [6, 8]])
    it(`keeps device and cloud on the same days after a canceled series is moved twice offline (${moves.join(", ")})`, async () => {
      const day = at(3);
      const { account, a, b, id } = await start(rule(day), day);
      await series(a, id, { scope: "CANCEL_FUTURE", recurrenceKey: `${at(7)}T08:00` });
      await settle(a, b);
      for (const n of moves) await entire(a, id, "Standup", at(n), rule(at(n)));
      const split = (await row(a, id)).calendar.splitBefore;
      await settle(a, b);
      expect((await server(account, id)).splitBefore).toBe(split);
      expect((await row(a, id)).calendar.splitBefore).toBe(split);
      expect((await agreed(account, [a, b], day, 14)).length).toBeGreaterThan(0);
    });
});
